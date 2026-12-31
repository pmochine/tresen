<?php

declare(strict_types=1);

namespace Tresen;

use WC_Order;
use WP_REST_Request;

const ORDER_MARK = '_tresen_order';

/**
 * Sends customers from the WordPress confirmation page to the shop.
 *
 * Gateways keep their own return addresses, and webhooks do not use this page.
 * The Stripe gateway finishes a return on the earlier "wp" hook. Other gateways can
 * work inside the page itself, for example with "woocommerce_thankyou". That code no
 * longer runs, so test every gateway before you use it.
 *
 * @param list<string> $origins
 */
function register_returns(array $origins, ?string $return_url): void
{
    if ($origins === [] || $return_url === null) {
        return;
    }
    // WooCommerce saves the order after this hook and before the payment starts.
    add_action('woocommerce_store_api_checkout_update_order_from_request', static function (WC_Order $order, WP_REST_Request $request) use ($origins): void {
        mark_order($order, $request->get_header('origin'), $origins);
    }, 10, 2);
    add_action('template_redirect', static function () use ($return_url): void {
        $target = return_target($return_url);
        if ($target === null) {
            return;
        }
        nocache_headers();
        header('Referrer-Policy: no-referrer');
        // The administrator set this address, so wp_safe_redirect and its host list are not needed.
        if (wp_redirect($target, 303, 'Tresen')) {
            exit;
        }
    }, 100);
}

/**
 * The checkout block on the WordPress site also uses the Store API. Only orders that
 * come from the shop go back to the shop.
 *
 * @param list<string> $origins
 */
function mark_order(WC_Order $order, ?string $origin, array $origins): void
{
    if (in_array($origin, $origins, true)) {
        $order->update_meta_data(ORDER_MARK, 'yes');
    } else {
        $order->delete_meta_data(ORDER_MARK);
    }
}

/** Returns null if this is not a valid confirmation page of an order from the shop. */
function return_target(string $return_url): ?string
{
    if (!function_exists('is_order_received_page') || !is_order_received_page()) {
        return null;
    }
    $order = find_order((int) get_query_var('order-received'), $_GET['key'] ?? null);
    if ($order === null || $order->get_meta(ORDER_MARK) !== 'yes') {
        return null;
    }
    return shop_link($return_url, $order);
}

/** Browsers do not send a fragment to servers, so the key stays out of access logs. */
function shop_link(string $return_url, WC_Order $order): string
{
    return $return_url . '#' . http_build_query([
        'tresen_order' => $order->get_id(),
        'tresen_key' => $order->get_order_key(),
    ]);
}

/** Returns the order only if the key matches. */
function find_order(int $id, mixed $key): ?WC_Order
{
    if ($id <= 0 || !is_string($key) || $key === '') {
        return null;
    }
    $order = wc_get_order($id);
    if (!$order instanceof WC_Order || $order->get_order_key() === '') {
        return null;
    }
    return hash_equals($order->get_order_key(), $key) ? $order : null;
}
