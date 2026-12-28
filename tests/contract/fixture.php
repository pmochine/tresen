<?php

declare(strict_types=1);

// Test controls for the disposable shop. Never install this file on a real site.

add_action('rest_api_init', static function (): void {
    register_rest_route('tresen-fixture/v1', '/control', [
        'methods' => 'POST',
        'permission_callback' => '__return_true',
        'callback' => static function (WP_REST_Request $request): array {
            $body = $request->get_json_params();
            if (isset($body['price'])) {
                $product = wc_get_product($body['price']['id']);
                $product->set_regular_price($body['price']['value']);
                $product->save();
            }
            if (isset($body['status'])) {
                $order = wc_get_order($body['status']['id']);
                $order->set_status($body['status']['value']);
                $order->save();
            }
            if (isset($body['trash'])) {
                wc_get_order($body['trash'])->delete(false);
            }
            if (isset($body['stock'])) {
                wc_update_product_stock($body['stock']['id'], $body['stock']['value']);
            }
            if (isset($body['coupon'])) {
                $coupon = new WC_Coupon();
                $coupon->set_code($body['coupon']);
                $coupon->set_discount_type('percent');
                $coupon->set_amount('10');
                $coupon->set_usage_limit(1);
                $coupon->save();
            }
            if (array_key_exists('fault', $body)) {
                update_option('tresen_fixture_fault', $body['fault']);
            }
            if (array_key_exists('misreport', $body)) {
                update_option('tresen_fixture_misreport', $body['misreport']);
            }
            if (isset($body['authenticated'])) {
                // The customer passes 3D Secure in the fake.
                $intents = get_option('tresen_fixture_intents', []);
                $id = $body['authenticated'];
                $intents[$id] = [...$intents[$id], 'status' => 'succeeded', 'next_action' => null, 'latest_charge' => "ch_{$id}"];
                update_option('tresen_fixture_intents', $intents, false);
            }
            if (isset($body['capture'])) {
                update_option('woocommerce_stripe_settings', [...get_option('woocommerce_stripe_settings'), 'capture' => $body['capture'] ? 'yes' : 'no']);
            }
            if (isset($body['webhook'])) {
                // The gateway handles an event of Stripe, after the check of the signature.
                $order = wc_get_order($body['webhook']['id']);
                $charge = $order->get_transaction_id();
                [, $object] = tresen_fake_stripe('GET', "charges/{$charge}", []);
                $handler = new WC_Stripe_Webhook_Handler();
                $event = static fn(array $object): object => json_decode(wp_json_encode(['id' => 'evt_fake', 'data' => ['object' => $object]]));
                match ($body['webhook']['type']) {
                    'charge.captured' => $handler->process_webhook_capture($event([...$object, 'captured' => true])),
                    'review.opened' => $handler->process_review_opened($event(['charge' => $charge, 'reason' => 'rule'])),
                    'review.closed' => $handler->process_review_closed($event(['charge' => $charge, 'reason' => 'approved', 'closed_reason' => 'approved'])),
                };
            }
            if (isset($body['succeeded'])) {
                // Stripe reports a payment. The gateway does this work two minutes later.
                [, $object] = tresen_fake_stripe('GET', "payment_intents/{$body['succeeded']}", []);
                (new WC_Stripe_Webhook_Handler())->process_webhook(wp_json_encode(['id' => 'evt_fake', 'type' => 'payment_intent.succeeded', 'data' => ['object' => $object]]));
                foreach (as_get_scheduled_actions(['hook' => 'wc_stripe_deferred_webhook', 'status' => 'pending', 'per_page' => -1], 'ids') as $action) {
                    ActionScheduler::runner()->process_action($action);
                }
            }
            if (isset($body['lock'])) {
                // Another request, for example a webhook, holds the payment lock of the gateway.
                $order = wc_get_order($body['lock']);
                $helper = WC_Stripe_Order_Helper::get_instance();
                $body['locked'] ? $helper->lock_order_payment($order) : $helper->unlock_order_payment($order);
            }
            if (isset($body['running'])) {
                // The request of this attempt runs, or the server killed it long ago.
                global $wpdb;
                $time = time() - ($body['dead'] ? 3600 : 0);
                $wpdb->query("UPDATE {$wpdb->options} SET option_value = CONCAT('{$time}|started|', SUBSTRING_INDEX(option_value, '|', -1)) WHERE option_name = 'tresen_attempt_{$body['running']}'");
            }
            if (isset($body['quiet'])) {
                // The request of this attempt ended an hour ago.
                global $wpdb;
                $time = time() - 3600;
                $wpdb->query("UPDATE {$wpdb->options} SET option_value = CONCAT('{$time}|', SUBSTRING_INDEX(option_value, '|', -2)) WHERE option_name = 'tresen_attempt_{$body['quiet']}'");
            }
            if (isset($body['expire'])) {
                // The time in "Hold stock" ended for this order.
                $body['expired'] = apply_filters('woocommerce_cancel_unpaid_order', true, wc_get_order($body['expire']));
            }
            if (isset($body['forget'])) {
                // The server stopped before the gateway saved the payment.
                $order = wc_get_order($body['forget']);
                $order->delete_meta_data('_stripe_intent_id');
                $order->save();
            }
            if (isset($body['cleanup'])) {
                global $wpdb;
                $wpdb->query("UPDATE {$wpdb->options} SET option_value = CONCAT('1|', SUBSTRING_INDEX(option_value, '|', -2)) WHERE option_name = 'tresen_attempt_{$body['cleanup']}'");
                do_action('woocommerce_cleanup_sessions');
            }
            $ids = wc_get_orders(['limit' => -1, 'return' => 'ids', 'status' => 'any', 'type' => 'shop_order']);
            return [
                'orders' => array_map('intval', $ids),
                'fault' => get_option('tresen_fixture_fault'),
                'attempts' => (int) $GLOBALS['wpdb']->get_var("SELECT COUNT(*) FROM {$GLOBALS['wpdb']->options} WHERE option_name LIKE 'tresen_attempt_%'"),
                'stripe' => get_option('tresen_fixture_stripe'),
                'expired' => $body['expired'] ?? null,
                'intent' => isset($body['intentOf']) ? wc_get_order($body['intentOf'])->get_meta('_stripe_intent_id') : '',
                'orderStatus' => isset($body['statusOf']) ? wc_get_order($body['statusOf'])->get_status() : null,
                'paid' => isset($body['statusOf']) && wc_get_order($body['statusOf'])->get_date_paid() !== null,
                // Only the merchant can see a private note.
                'notes' => isset($body['statusOf']) ? array_column(wc_get_order_notes(['order_id' => $body['statusOf'], 'type' => 'internal']), 'content') : [],
                'shipsTo' => isset($body['statusOf']) ? wc_get_order($body['statusOf'])->get_shipping_postcode() . ' ' . wc_get_order($body['statusOf'])->get_shipping_city() : null,
                'items' => isset($body['statusOf']) ? array_map(static fn(WC_Order_Item $item): string => $item->get_name(), array_values(wc_get_order($body['statusOf'])->get_items())) : [],
                'stock' => isset($body['stockOf']) ? (int) wc_get_product($body['stockOf'])->get_stock_quantity() : null,
                'payments' => count(get_option('tresen_fixture_intents', [])),
                'refunds' => isset($body['intentStatusOf'])
                    ? (get_option('tresen_fixture_intents', [])[$body['intentStatusOf']]['refunds'] ?? 0) : 0,
                'refundAttempts' => isset($body['intentStatusOf'])
                    ? (get_option('tresen_fixture_intents', [])[$body['intentStatusOf']]['refund_attempts'] ?? 0) : 0,
                'intentStatus' => isset($body['intentStatusOf'])
                    ? (get_option('tresen_fixture_intents', [])[$body['intentStatusOf']]['status'] ?? null) : null,
            ];
        },
    ]);
});

// Stops a checkout after WooCommerce saved the order and before the payment starts.
add_action('woocommerce_store_api_checkout_order_processed', static function (): void {
    if (get_option('tresen_fixture_fault') === 'before-payment') {
        throw new Exception('Fixture fault');
    }
});

// The database refuses the order when WooCommerce saves it for the payment.
add_action('woocommerce_before_order_object_save', static function (WC_Order $order): void {
    if (get_option('tresen_fixture_fault') === 'save-fails' && $order->has_status('pending')) {
        throw new Exception('Fixture fault');
    }
});

// A hook of another plugin breaks after WooCommerce saved the new status of the order.
add_action('woocommerce_order_status_on-hold', static function (): void {
    $fault = get_option('tresen_fixture_fault');
    if ($fault !== 'hook-error' && $fault !== 'hook-death') {
        return;
    }
    // The test must see that the request came this far.
    update_option('tresen_fixture_fault', "{$fault}-reached");
    // Nobody can catch the exit, as after a lack of memory.
    $fault === 'hook-error' ? throw new Error('Fixture fault') : exit;
});

// One slow request: a hook of another plugin takes long before the payment starts. It goes on
// when the test changes the fault.
add_action('woocommerce_store_api_checkout_order_processed', static function (): void {
    if (get_option('tresen_fixture_fault') !== 'slow-payment') {
        return;
    }
    update_option('tresen_fixture_fault', 'holding');
    for ($i = 0; $i < 600 && get_option('tresen_fixture_fault') === 'holding'; $i++) {
        usleep(100_000);
        wp_cache_delete('alloptions', 'options');
        wp_cache_delete('tresen_fixture_fault', 'options');
    }
}, 100);

// Closes the attempt while the request still runs, as after a long silence of the server.
add_action('woocommerce_store_api_checkout_update_order_from_request', static function (): void {
    if (get_option('tresen_fixture_fault') === 'closed-meanwhile') {
        global $wpdb;
        $wpdb->query("UPDATE {$wpdb->options} SET option_value = REPLACE(option_value, '|started|0', '|closed|0') WHERE option_name LIKE 'tresen_attempt_%'");
    }
});

// Another order uses the last coupon between the cart check and the coupon reservation.
add_action('woocommerce_store_api_checkout_update_order_from_request', static function (WC_Order $order): void {
    if (get_option('tresen_fixture_fault') === 'coupon-meanwhile') {
        foreach ($order->get_coupon_codes() as $code) {
            (new WC_Coupon($code))->increase_usage_count();
        }
    }
});

// Sells the last piece to somebody else between the cart check and the stock reservation.
add_filter('woocommerce_order_hold_stock_minutes', static function (int $minutes, WC_Order $order): int {
    if (get_option('tresen_fixture_fault') === 'sold-meanwhile') {
        foreach ($order->get_items() as $item) {
            wc_update_product_stock($item->get_product(), 0);
        }
    }
    return $minutes;
}, 10, 2);

// Stripe does its work, but the answer never reaches WordPress.
function tresen_fixture_lose_reply(mixed $response, array $arguments, string $url): mixed
{
    if (get_option('tresen_fixture_fault') !== 'stripe-reply-lost' || $arguments['method'] !== 'POST' || $url !== 'https://api.stripe.com/v1/payment_intents') {
        return $response;
    }
    if ($response === false) {
        // The sandbox. This request passes no hook of WordPress, so nobody sees its answer.
        WpOrg\Requests\Requests::post($url, $arguments['headers'], $arguments['body']);
    }
    $lost = new WP_Error('http_request_failed', 'Operation timed out');
    do_action('http_api_debug', $lost, 'response', 'Fixture', $arguments, $url);
    return $lost;
}
add_filter('pre_http_request', 'tresen_fixture_lose_reply', 20, 3);

add_filter('pre_wp_mail', '__return_true');
