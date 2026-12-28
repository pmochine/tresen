<?php

declare(strict_types=1);

namespace Tresen;

use RuntimeException;
use Throwable;
use WC_Order;
use WC_Stripe;
use WC_Stripe_API;
use WC_Stripe_Helper;
use WC_Stripe_Order_Helper;

const INTENT_MARK = 'tresen_order';
const HELD_META = '_tresen_other_money';
/** The clocks of Stripe and of this server can differ, in seconds. */
const CLOCK_TOLERANCE = 600;
/** A busy shop can have more payments than this. Then nobody can say that a payment is missing. */
const INTENT_PAGES = 10;
const STRIPE_UNSETTLED = ['pending', 'failed', 'cancelled', 'trash'];

/**
 * The Stripe gateway finishes a card payment with 3D Secure in a request that needs a
 * WordPress cookie. A shop on another domain has none, so the order waits at least two
 * minutes for a delayed webhook. These functions ask Stripe directly instead.
 */
function register_stripe(): void
{
    // Finds the payments of an order at Stripe, even if the gateway could not save them.
    add_filter('wc_stripe_intent_metadata', static fn(array $metadata, WC_Order $order): array => [...$metadata, INTENT_MARK => intent_mark($order)], 10, 2);
    // A later webhook of the gateway must not accept other money. Only the merchant can do that.
    add_filter('woocommerce_valid_order_statuses_for_payment_complete', static fn(mixed $statuses, ?WC_Order $order = null): mixed => is_held($order) ? [] : $statuses, PHP_INT_MAX, 2);
    add_filter('wc_stripe_webhook_review_change_order_status', static fn(mixed $change, ?WC_Order $order = null): mixed => is_held($order) ? false : $change, PHP_INT_MAX, 2);
}

/** Marks the order as paid if Stripe has the money. Otherwise it changes nothing. */
function confirm_stripe(WC_Order $order): bool
{
    return with_payment_lock($order, static function (WC_Order $order, ?object $intent): void {
        if ($order->has_status(['cancelled', 'trash'])) {
            // The gateway leaves the payment of a cancelled order open, so the customer could still finish it.
            end_intent($order, $intent);
        } elseif ($intent !== null) {
            settle_intent($order, $intent);
            require_clear_result($order, $intent);
        }
    });
}

/**
 * Ends an unfinished payment, so the customer can start again. The order changes only
 * after Stripe confirms that nobody can complete a payment for it anymore.
 */
function cancel_stripe(WC_Order $order): bool
{
    return with_payment_lock($order, end_intent(...));
}

function end_intent(WC_Order $order, ?object $intent): void
{
    if ($intent !== null && $intent->status !== 'canceled' && !is_settled($intent)) {
        $id = $intent->id;
        $intent = WC_Stripe_API::request([], "payment_intents/{$id}/cancel");
        if (($intent->status ?? null) !== 'canceled') {
            // Stripe refuses if the payment succeeded or if it was canceled before.
            $intent = stripe_intent($id);
        }
        $helper = WC_Stripe_Order_Helper::get_instance();
        if ($intent->status === 'canceled') {
            // The order names only one payment, but another request can have started a second one.
            $intent = find_listed_intent($order, $helper, $id);
            if ($intent !== null && !is_settled($intent)) {
                throw new RuntimeException('Stripe has another open payment for this order.');
            }
        }
        // The merchant can trash the order while Stripe answers.
        $order = $helper->get_uncached_order($order);
        if ($order === null || !$order->has_status(STRIPE_UNSETTLED) || $order->get_date_paid() !== null) {
            return;
        }
    }
    if ($intent !== null && $intent->status !== 'canceled') {
        if (!$order->has_status('trash')) {
            settle_intent($order, $intent);
        }
        require_clear_result($order, $intent);
    } elseif (!$order->has_status(['cancelled', 'trash'])) {
        $order->update_status('cancelled', 'The customer stopped the payment.');
    }
}

/** A failed or cancelled order opens the cart again, so it must not hide a payment that can still succeed. */
function require_clear_result(WC_Order $order, object $intent): void
{
    if ($order->has_status(['failed', 'cancelled', 'trash']) && !is_dead($intent)) {
        throw new RuntimeException('The order is closed, but Stripe can still have the money.');
    }
}

/**
 * Runs the task for an unpaid order. The task gets the payment that Stripe has for this
 * order, or null if Stripe has none.
 *
 * @param callable(WC_Order, ?object): void $task
 * @return bool False if Stripe gave no clear answer.
 */
function with_payment_lock(WC_Order $order, callable $task): bool
{
    // If the merchant cancels a paid order, a refund is the task of the merchant.
    if ($order->get_payment_method() !== 'stripe' || !$order->has_status(STRIPE_UNSETTLED) || $order->get_date_paid() !== null) {
        return true;
    }
    if (!method_exists(WC_Stripe_Order_Helper::class, 'get_uncached_order')) {
        return false;
    }
    // While the checkout request runs, it can still create a payment, and it needs the lock itself.
    $attempt = $order->get_meta(ATTEMPT_META);
    if (is_attempt_id($attempt) && is_attempt_running($attempt)) {
        return false;
    }
    $helper = WC_Stripe_Order_Helper::get_instance();
    // The method returns true if another request holds the lock.
    if ($helper->lock_order_payment($order)) {
        return false;
    }
    try {
        // A webhook can finish the order between the first look and the lock.
        $current = $helper->get_uncached_order($order);
        if ($current === null || !$current->has_status(STRIPE_UNSETTLED) || $current->get_date_paid() !== null) {
            return true;
        }
        $intent = find_intent($current, $helper);
        // The provider lookup can take long enough for the merchant to trash the order.
        $current = $helper->get_uncached_order($current);
        if ($current !== null && $current->has_status(STRIPE_UNSETTLED) && $current->get_date_paid() === null) {
            $task($current, $intent);
        }
        return true;
    } catch (Throwable $error) {
        // The order stays as it is. The webhook of the gateway can still finish it.
        // The message can contain the whole answer of Stripe, so it stays out of the log.
        wc_get_logger()->error('Stripe payment: ' . $error::class, ['source' => 'tresen', 'order' => $order->get_id()]);
        return false;
    } finally {
        $helper->unlock_order_payment($helper->get_uncached_order($order) ?? $order);
    }
}

/**
 * The server can stop, or the connection can break, between the payment and the note about
 * it. So a missing or failed payment in the order proves nothing, and Stripe must answer.
 */
function find_intent(WC_Order $order, WC_Stripe_Order_Helper $helper): ?object
{
    $saved = $helper->get_stripe_intent_id($order) ?: null;
    $intent = $saved === null ? null : stripe_intent($saved);
    if ($intent !== null && !is_dead($intent)) {
        return $intent;
    }
    return find_listed_intent($order, $helper) ?? $intent;
}

/** Returns the payment that has the money, or else the only open one. The order then names it. */
function find_listed_intent(WC_Order $order, WC_Stripe_Order_Helper $helper, ?string $ended = null): ?object
{
    $open = array_values(array_filter(list_intents($order), static fn(object $other): bool => !is_dead($other) && $other->id !== $ended));
    $settled = array_values(array_filter($open, is_settled(...)));
    $found = $settled[0] ?? $open[0] ?? null;
    if ($found === null) {
        return null;
    }
    if ($settled === [] && count($open) > 1) {
        throw new RuntimeException('Stripe has more than one open payment for this order.');
    }
    // The gateway accepts and refunds only the payment that the order names.
    $helper->add_payment_intent_to_order($found->id, $order);
    return $found;
}

/**
 * The search of Stripe can be a minute late, but this list is not.
 *
 * @return list<object>
 */
function list_intents(WC_Order $order): array
{
    $created = $order->get_date_created() ?? throw new RuntimeException('The order has no date.');
    $query = ['limit' => 100, 'created' => ['gte' => $created->getTimestamp() - CLOCK_TOLERANCE]];
    $mark = intent_mark($order);
    $found = [];
    for ($page = 0; $page < INTENT_PAGES; $page++) {
        $list = WC_Stripe_API::request([], 'payment_intents?' . http_build_query($query), 'GET');
        if (!is_array($list->data ?? null) || !is_bool($list->has_more ?? null)) {
            throw new RuntimeException('Stripe sent no list.');
        }
        array_push($found, ...array_filter($list->data, static fn(object $intent): bool => ($intent->metadata->{INTENT_MARK} ?? null) === $mark));
        if (!$list->has_more) {
            return array_values($found);
        }
        $query['starting_after'] = end($list->data)->id;
    }
    throw new RuntimeException('Stripe has too many payments to look through.');
}

/** Two shops can share one Stripe account and use the same order numbers. The key itself stays a secret. */
function intent_mark(WC_Order $order): string
{
    return hash('sha256', $order->get_order_key());
}

/**
 * Puts the order on hold if Stripe has other money than the order asks for. The customer
 * cannot pay again, and the merchant must look at the payment.
 */
function hold_other_money(WC_Order $order, object $charge): void
{
    $currency = $order->get_currency();
    $expected = WC_Stripe_Helper::get_stripe_amount($order->get_total(), $currency);
    // Stripe can take less than the bank reserved.
    $amount = ($charge->captured ?? false) ? $charge->amount_captured ?? $charge->amount ?? null : $charge->amount ?? null;
    $reported = strtoupper((string) ($charge->currency ?? ''));
    if ($amount === $expected && $reported === strtoupper($currency)) {
        return;
    }
    $money = is_int($amount) && $reported !== '' ? WC_Stripe_Helper::get_woocommerce_amount_from_stripe_amount($amount, $reported) . " {$reported}" : 'an unknown amount';
    $total = WC_Stripe_Helper::get_woocommerce_amount_from_stripe_amount($expected, $currency) . " {$currency}";
    $reserved = ($charge->captured ?? false) ? '' : ' The money is only reserved, and this step captures the order total.';
    $order->add_order_note("Tresen: Stripe reports {$money}, but this order asks for {$total}. Check the payment at Stripe. To accept the order, change its status to \"Processing\".{$reserved}");
    $order->update_meta_data(HELD_META, 'yes');
    $order->update_status('on-hold');
}

function is_held(?WC_Order $order): bool
{
    return $order !== null && $order->has_status('on-hold') && $order->get_meta(HELD_META) === 'yes';
}

/** Watches the payment during a checkout: does Stripe still owe an answer, and does it have the right money? */
function watch_stripe(string $attempt): void
{
    $pays = static fn(array $arguments, string $url): bool =>
        ($arguments['method'] ?? '') === 'POST' && str_starts_with($url, 'https://api.stripe.com/v1/payment_intents');
    $unanswered = 0;
    // The note comes before the request, because the server can stop while it waits.
    add_filter('http_request_args', static function (array $arguments, string $url) use ($attempt, $pays, &$unanswered): array {
        if ($pays($arguments, $url)) {
            $unanswered++;
            move_attempt($attempt, 'started', 'asking');
        }
        return $arguments;
    }, 10, 2);
    add_action('http_api_debug', static function (mixed $response, string $context, string $class, array $arguments, string $url) use ($attempt, $pays, &$unanswered): void {
        // A later answer says nothing about an earlier request that got none.
        if ($pays($arguments, $url) && is_clear_answer($response) && --$unanswered === 0) {
            move_attempt($attempt, 'asking', 'started');
        }
    }, 10, 5);
    // The gateway compares the money after 3D Secure and in webhooks, but not here. It calls this
    // hook before it changes the order, so nobody sees the order as paid.
    add_action('wc_gateway_stripe_process_payment_charge', static function (object $charge, WC_Order $order) use ($attempt): void {
        if ($order->get_meta(ATTEMPT_META) === $attempt) {
            hold_other_money($order, $charge);
        }
    }, 10, 2);
}

/** A proxy can replace the answer after Stripe took the money, so a success must contain a payment. */
function is_clear_answer(mixed $response): bool
{
    $status = is_wp_error($response) ? 0 : (int) wp_remote_retrieve_response_code($response);
    $body = $status === 0 ? null : json_decode(wp_remote_retrieve_body($response));
    if (!is_object($body)) {
        return false;
    }
    return ($status >= 400 && $status < 500)
        || ($status >= 200 && $status < 300 && is_string($body->status ?? null) && is_string($body->id ?? null) && str_starts_with($body->id, 'pi_'));
}

function stripe_intent(string $id): object
{
    if (preg_match('/^pi_[A-Za-z0-9_]+$/D', $id) !== 1) {
        throw new RuntimeException('The order names no valid payment.');
    }
    $intent = WC_Stripe_API::request([], "payment_intents/{$id}", 'GET');
    return is_string($intent->status ?? null) ? $intent : throw new RuntimeException('Stripe sent no payment.');
}

/** Nobody can complete this payment without a new card. */
function is_dead(object $intent): bool
{
    return in_array($intent->status, ['requires_payment_method', 'canceled'], true);
}

/** Stripe has the money, or the bank reserved it. */
function is_settled(object $intent): bool
{
    return in_array($intent->status, ['succeeded', 'requires_capture'], true);
}

/** Returns false if Stripe does not have the money. */
function settle_intent(WC_Order $order, object $intent): bool
{
    $settled = is_settled($intent);
    if ($settled) {
        // The gateway compares the amount, the currency and the order before it accepts the payment.
        WC_Stripe::get_instance()->get_main_stripe_gateway()->process_order_for_confirmed_intent($order, $intent->id, false);
    }
    return $settled;
}
