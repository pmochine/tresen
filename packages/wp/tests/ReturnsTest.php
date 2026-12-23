<?php

declare(strict_types=1);

use PHPUnit\Framework\TestCase;

use function Tresen\register_returns;
use function Tresen\return_target;

final class ReturnsTest extends TestCase
{
    private const URL = 'https://shop.example/done?lang=de';

    protected function setUp(): void
    {
        Fake::reset();
        Fake::$orders[7] = new WC_Order(meta: ['_tresen_order' => 'yes']);
        Fake::$received_page = true;
        Fake::$order_received = 7;
        $_GET['key'] = 'wc_order_secret';
    }

    public function test_puts_the_reference_into_the_fragment(): void
    {
        self::assertSame(self::URL . '#tresen_order=7&tresen_key=wc_order_secret', return_target(self::URL));
    }

    public function test_stays_on_other_pages(): void
    {
        Fake::$received_page = false;
        self::assertNull(return_target(self::URL));
    }

    public function test_marks_only_orders_from_the_shop(): void
    {
        register_returns(['https://shop.example'], self::URL);
        $order = Fake::$orders[7] = new WC_Order();
        $hook = 'woocommerce_store_api_checkout_update_order_from_request';
        self::assertNull(return_target(self::URL));

        do_action($hook, $order, new WP_REST_Request(origin: 'https://shop.example'));
        self::assertNotNull(return_target(self::URL));

        // The customer finishes the same order in the checkout block on WordPress.
        foreach (['https://wp.example', null] as $origin) {
            $order->update_meta_data('_tresen_order', 'yes');
            do_action($hook, $order, new WP_REST_Request(origin: $origin));
            self::assertNull(return_target(self::URL));
        }
    }

    public function test_stays_if_the_reference_is_wrong(): void
    {
        foreach (['wrong', 'wc_order', 'wc_order_secret2', '', ['wc_order_secret'], null] as $key) {
            $_GET['key'] = $key;
            self::assertNull(return_target(self::URL));
        }
        $_GET['key'] = 'wc_order_secret';
        Fake::$order_received = 8;
        self::assertNull(return_target(self::URL));
    }

    public function test_runs_late_and_only_with_a_complete_configuration(): void
    {
        register_returns(['https://shop.example'], null);
        register_returns([], self::URL);
        self::assertSame([], Fake::$hooks);
        register_returns(['https://shop.example'], self::URL);
        self::assertSame(100, Fake::$hooks['template_redirect'][0][1]);
    }
}
