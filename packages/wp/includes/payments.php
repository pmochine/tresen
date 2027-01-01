<?php

declare(strict_types=1);

namespace Tresen;

use WC_Order;
use WP_REST_Request;
use WP_REST_Response;

const HELD_META = '_tresen_other_money';
/** Nobody can charge the customer with these. An order without a gateway is free. */
const OFFLINE_GATEWAYS = ['', 'bacs', 'cheque', 'cod'];

/** The routes that finish or stop a payment. Every gateway has its own functions for that. */
function register_payments(): void
{
    // WooCommerce cancels unpaid orders after a while, but the payment provider can have the money.
    add_filter('woocommerce_cancel_unpaid_order', static function (mixed $cancel, WC_Order $order): bool {
        // Nobody can ask another provider, so its orders keep the normal behavior of WooCommerce.
        $clear = $cancel && match ($order->get_payment_method()) {
            'stripe' => confirm_stripe($order),
            PAYPAL_GATEWAY => release_paypal($order),
            default => true,
        };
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
        default => is_harmless($order),
    };
}

/** @return bool False if the payment provider gave no clear answer. */
function cancel_payment(WC_Order $order): bool
{
    return match ($order->get_payment_method()) {
        'stripe' => cancel_stripe($order),
        PAYPAL_GATEWAY => cancel_paypal($order),
        default => is_harmless($order),
    };
}

/** The plugin cannot ask any other online provider, and an unpaid order says nothing about a late payment. */
function is_harmless(WC_Order $order): bool
{
    return in_array($order->get_payment_method(), OFFLINE_GATEWAYS, true)
        || !$order->has_status([...UNPAID, 'cancelled', 'trash']) || $order->get_date_paid() !== null;
}

/** The payment provider has other money than the order asks for, so the merchant must look at the payment. */
function hold_order(WC_Order $order, string $provider, string $money, string $total, string $reserved = ''): void
{
    $order->add_order_note(sprintf(
        /* translators: 1: payment provider, 2: amount that the provider reports, 3: amount of the order */
        __('Tresen: %1$s reports %2$s, but this order asks for %3$s. Check the payment at %1$s. To accept the order, change its status to "Processing".', 'tresen'),
        $provider,
        $money,
        $total,
    ) . $reserved);
    $order->update_meta_data(HELD_META, 'yes');
    $order->update_status('on-hold');
}

function is_held(?WC_Order $order): bool
{
    return $order !== null && $order->has_status('on-hold') && $order->get_meta(HELD_META) === 'yes';
}
