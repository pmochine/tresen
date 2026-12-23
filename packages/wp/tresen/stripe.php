<?php

declare(strict_types=1);

namespace Tresen;

use RuntimeException;
use Throwable;
use WC_Order;
use WC_Stripe;
use WC_Stripe_API;
use WC_Stripe_Order_Helper;
use WP_REST_Request;
use WP_REST_Response;

const INTENT_MARK = 'tresen_order';
/** The clocks of Stripe and of this server can differ, in seconds. */
const CLOCK_TOLERANCE = 600;
/** A busy shop can have more payments than this. Then nobody can say that a payment is missing. */
const INTENT_PAGES = 10;

/**
 * The Stripe gateway finishes a card payment with 3D Secure in a request that needs a
 * WordPress cookie. A shop on another domain has none, so the order waits at least two
 * minutes for a delayed webhook. These routes ask Stripe directly instead.
 */
function register_stripe(): void
{
    // Finds the payments of an order at Stripe, even if the gateway could not save them.
    add_filter('wc_stripe_intent_metadata', static fn(array $metadata, WC_Order $order): array => [...$metadata, INTENT_MARK => intent_mark($order)], 10, 2);
    // WooCommerce cancels unpaid orders after a while. The gateway refunds only a payment that it knows.
    add_filter('woocommerce_cancel_unpaid_order', static function (mixed $cancel, WC_Order $order): bool {
        return $cancel && confirm_payment($order) && (wc_get_order($order->get_id()) ?: $order)->has_status('pending');
    }, PHP_INT_MAX, 2);
    add_action('rest_api_init', static function (): void {
        foreach (['confirm' => confirm_payment(...), 'cancel' => cancel_payment(...)] as $name => $action) {
            register_rest_route('tresen/v1', "/order/{$name}", [
                'methods' => 'POST',
                'callback' => static fn(WP_REST_Request $request): WP_REST_Response => order_response($request, $action),
                'permission_callback' => '__return_true',
            ]);
        }
    });
}

/** Marks the order as paid if Stripe has the money. Otherwise it changes nothing. */
function confirm_payment(WC_Order $order): bool
{
    return with_payment_lock($order, static function (WC_Order $order, ?object $intent): void {
        if ($intent !== null) {
            settle_intent($order, $intent);
            require_clear_result($order, $intent);
        }
    });
}

/**
 * Ends an unfinished payment, so the customer can start again. The order changes only
 * after Stripe confirms that nobody can complete a payment for it anymore.
 */
function cancel_payment(WC_Order $order): bool
{
    return with_payment_lock($order, static function (WC_Order $order, ?object $intent): void {
        if ($intent !== null && settle_intent($order, $intent)) {
            return;
        }
        if ($intent !== null) {
            $id = $intent->id;
            $intent = WC_Stripe_API::request([], "payment_intents/{$id}/cancel");
            if (($intent->status ?? null) !== 'canceled') {
                // Stripe refuses if the payment succeeded or if it was canceled before.
                $intent = stripe_intent($id);
            }
        }
        if ($intent === null || $intent->status === 'canceled') {
            $order->update_status('cancelled', 'The customer stopped the payment.');
            return;
        }
        settle_intent($order, $intent);
        require_clear_result($order, $intent);
    });
}

/** A failed order opens the cart again, so it must not hide a payment that can still succeed. */
function require_clear_result(WC_Order $order, object $intent): void
{
    if ($order->has_status('failed') && !is_dead($intent)) {
        throw new RuntimeException('The order failed, but Stripe can still have the money.');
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
    $statuses = ['pending', 'failed'];
    if ($order->get_payment_method() !== 'stripe' || !$order->has_status($statuses)) {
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
        if ($current === null || !$current->has_status($statuses) || $helper->is_order_payment_settled($current)) {
            return true;
        }
        $task($current, find_intent($current, $helper));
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
    $open = array_values(array_filter(list_intents($order), static fn(object $other): bool => !is_dead($other)));
    $settled = array_values(array_filter($open, is_settled(...)));
    $found = $settled[0] ?? $open[0] ?? null;
    if ($found === null) {
        return $intent;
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

/** Remembers during a checkout if Stripe still owes an answer about a payment. */
function watch_stripe(string $attempt): void
{
    $pays = static fn(array $arguments, string $url): bool =>
        ($arguments['method'] ?? '') === 'POST' && str_starts_with($url, 'https://api.stripe.com/v1/payment_intents');
    // The note comes before the request, because the server can stop while it waits.
    add_filter('http_request_args', static function (array $arguments, string $url) use ($attempt, $pays): array {
        if ($pays($arguments, $url)) {
            move_attempt($attempt, 'started', 'asking');
        }
        return $arguments;
    }, 10, 2);
    add_action('http_api_debug', static function (mixed $response, string $context, string $class, array $arguments, string $url) use ($attempt, $pays): void {
        if ($pays($arguments, $url)) {
            $clear = !is_wp_error($response) && (int) wp_remote_retrieve_response_code($response) < 500 && wp_remote_retrieve_body($response) !== '';
            $clear ? move_attempt($attempt, 'asking', 'started') : move_attempt($attempt, 'started', 'asking');
        }
    }, 10, 5);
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
