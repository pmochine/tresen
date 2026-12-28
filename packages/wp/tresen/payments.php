<?php

declare(strict_types=1);

namespace Tresen;

use WC_Order;
use WP_REST_Request;
use WP_REST_Response;

const HELD_META = '_tresen_other_money';

/** The routes that finish or stop a payment. Every gateway has its own functions for that. */
function register_payments(): void
{
    // WooCommerce cancels unpaid orders after a while, but the payment provider can have the money.
    add_filter('woocommerce_cancel_unpaid_order', static function (mixed $cancel, WC_Order $order): bool {
        $clear = $cancel && ($order->get_payment_method() === PAYPAL_GATEWAY ? release_paypal($order) : confirm_payment($order));
        return $clear && (wc_get_order($order->get_id()) ?: $order)->has_status('pending');
    }, PHP_INT_MAX, 2);
    // A later webhook of the gateway must not accept other money. Only the merchant can do that.
    add_filter('woocommerce_valid_order_statuses_for_payment_complete', static fn(mixed $statuses, ?WC_Order $order = null): mixed => is_held($order) ? [] : $statuses, PHP_INT_MAX, 2);
    // After another decision, the note about other money must not block the next payment. A cancelled
    // order keeps it, because a merchant can restore the order without a look at the old payment.
    add_action('woocommerce_order_status_changed', static function (int $id, string $from, string $to, WC_Order $order): void {
        if (!in_array($to, ['on-hold', 'cancelled'], true) && $order->get_meta(HELD_META) !== '') {
            $order->delete_meta_data(HELD_META);
            $order->save_meta_data();
        }
    }, 10, 4);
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

/** @return bool False if the payment provider gave no clear answer. */
function confirm_payment(WC_Order $order): bool
{
    return match ($order->get_payment_method()) {
        'stripe' => confirm_stripe($order),
        PAYPAL_GATEWAY => confirm_paypal($order),
        default => true,
    };
}

/** @return bool False if the payment provider gave no clear answer. */
function cancel_payment(WC_Order $order): bool
{
    return match ($order->get_payment_method()) {
        'stripe' => cancel_stripe($order),
        PAYPAL_GATEWAY => cancel_paypal($order),
        default => true,
    };
}

/** The payment provider has other money than the order asks for, so the merchant must look at the payment. */
function hold_order(WC_Order $order, string $provider, string $money, string $total, string $reserved = ''): void
{
    $order->add_order_note("Tresen: {$provider} reports {$money}, but this order asks for {$total}. Check the payment at {$provider}. To accept the order, change its status to \"Processing\".{$reserved}");
    $order->update_meta_data(HELD_META, 'yes');
    $order->update_status('on-hold');
}

function is_held(?WC_Order $order): bool
{
    return $order !== null && $order->has_status('on-hold') && $order->get_meta(HELD_META) === 'yes';
}
