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

/**
 * The Stripe gateway finishes a card payment with 3D Secure in a request that needs a
 * WordPress cookie. A shop on another domain has none, so the order waits at least two
 * minutes for a delayed webhook. These routes ask Stripe directly instead.
 */
function register_stripe(): void
{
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
    return with_payment_lock($order, ['pending', 'failed'], static function (WC_Order $order, string $intent_id): void {
        $intent = stripe_intent($intent_id);
        settle_intent($order, $intent);
        require_clear_result($order, $intent);
    });
}

/**
 * Ends an unfinished payment, so the customer can start again. The order changes only
 * after Stripe confirms that nobody can complete this payment anymore.
 */
function cancel_payment(WC_Order $order): bool
{
    return with_payment_lock($order, ['pending', 'failed'], static function (WC_Order $order, string $intent_id): void {
        if (settle_intent($order, stripe_intent($intent_id))) {
            return;
        }
        $intent = WC_Stripe_API::request([], "payment_intents/{$intent_id}/cancel");
        if (($intent->status ?? null) !== 'canceled') {
            // Stripe refuses if the payment succeeded or if it was canceled before.
            $intent = stripe_intent($intent_id);
        }
        if (($intent->status ?? null) === 'canceled') {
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
    if ($order->has_status('failed') && !in_array($intent->status, ['requires_payment_method', 'canceled'], true)) {
        throw new RuntimeException('The order failed, but Stripe can still have the money.');
    }
}

/**
 * If the gateway saved no payment, the task does not run. Stripe may still have the money,
 * because the server can stop between the payment and the note about it.
 *
 * @param list<string> $statuses The task runs only for an order with one of these.
 * @param callable(WC_Order, string): void $task
 * @return bool False if Stripe gave no clear answer. An order without a saved payment returns true,
 *              because there is nothing to ask for.
 */
function with_payment_lock(WC_Order $order, array $statuses, callable $task): bool
{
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
        $intent_id = $helper->get_stripe_intent_id($current);
        if (is_string($intent_id) && preg_match('/^pi_[A-Za-z0-9_]+$/D', $intent_id) === 1) {
            $task($current, $intent_id);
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

function stripe_intent(string $id): object
{
    $intent = WC_Stripe_API::request([], "payment_intents/{$id}", 'GET');
    return is_string($intent->status ?? null) ? $intent : throw new RuntimeException('Stripe sent no payment.');
}

/** Returns false if Stripe does not have the money. */
function settle_intent(WC_Order $order, object $intent): bool
{
    $settled = in_array($intent->status ?? null, ['succeeded', 'requires_capture'], true);
    if ($settled) {
        // The gateway compares the amount, the currency and the order before it accepts the payment.
        WC_Stripe::get_instance()->get_main_stripe_gateway()->process_order_for_confirmed_intent($order, $intent->id, false);
    }
    return $settled;
}
