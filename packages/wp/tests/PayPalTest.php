<?php

declare(strict_types=1);

use Automattic\WooCommerce\StoreApi\Exceptions\RouteException;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;
use PHPUnit\Framework\TestCase;
use WooCommerce\PayPalCommerce\PPCP;

use function Tresen\issue_ticket;
use function Tresen\register_payments;
use function Tresen\register_paypal;
use function Tresen\ticket_state;

#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class PayPalTest extends TestCase
{
    private const string ID = '5AB12345CD678901E';
    private const string CAPTURE = 'https://api-m.sandbox.paypal.com/v2/checkout/orders/' . self::ID . '/capture';

    protected function setUp(): void
    {
        define('WC_VERSION', '11.4.1');
        Fake::reset();
        $GLOBALS['wpdb'] = new FakeDatabase();
        Fake::$orders[7] = new WC_Order(status: 'pending', meta: ['_tresen_attempt' => '0f8fad5b-d9cb-469f-a165-70867728950e'], gateway: 'ppcp-gateway');
        register_paypal('https://shop.example/checkout/complete');
        register_payments();
        Tresen\register_status();
        do_action('rest_api_init');
        $this->setUpTicket();
    }

    private function setUpTicket(): void
    {
        $GLOBALS['wpdb']->query('DELETE FROM wp_options');
        Fake::$orders[7]->update_status('pending');
        issue_ticket(7, self::ID, Fake::$orders[7]->get_meta('_tresen_attempt'));
    }

    private function call(string $action): WP_REST_Response
    {
        $route = $action === 'read' ? 'order' : "order/{$action}";
        return Fake::$routes["tresen/v1/{$route}"]['callback'](new WP_REST_Request(['id' => 7, 'key' => 'wc_order_secret']));
    }

    private function capture(string $url = self::CAPTURE): mixed
    {
        return apply_filters('pre_http_request', false, ['method' => 'POST'], $url);
    }

    private function answer(array|WP_Error $response, string $url = self::CAPTURE): void
    {
        do_action('http_api_debug', $response, 'response', 'Requests', ['method' => 'POST'], $url);
    }

    private function age(int $seconds): void
    {
        $GLOBALS['wpdb']->query('UPDATE wp_options SET option_value = ' . (time() - $seconds) . " || '|' || SUBSTR(option_value, INSTR(option_value, '|') + 1)");
    }

    #[DataProvider('trashRoutes')]
    public function test_closes_an_unused_approval_without_restoring_the_trashed_order(string $route): void
    {
        Fake::$orders[7]->update_status('trash');
        self::assertSame('cancelled', $this->call($route)->data['status']);
        self::assertSame('closed', ticket_state(self::ID));
        self::assertInstanceOf(WP_Error::class, $this->capture());
        self::assertSame('trash', Fake::$orders[7]->get_status());
    }

    public function test_does_not_cancel_a_payment_of_the_wordpress_checkout(): void
    {
        Fake::$orders[7] = new WC_Order(status: 'pending', gateway: 'ppcp-gateway');
        self::assertSame(503, $this->call('cancel')->status);
        self::assertSame('pending', Fake::$orders[7]->get_status());
        self::assertSame(200, $this->call('read')->status);
    }

    public function test_stops_an_old_paypal_tab_as_soon_as_the_order_is_in_the_trash(): void
    {
        Fake::$orders[7]->update_status('trash');
        do_action('woocommerce_trash_order', 7);
        self::assertSame('closed', ticket_state(self::ID));
        self::assertInstanceOf(WP_Error::class, $this->capture());
    }

    #[DataProvider('trashRoutes')]
    public function test_keeps_a_trashed_order_unclear_while_paypal_captures_or_has_money(string $route): void
    {
        self::assertFalse($this->capture());
        Fake::$orders[7]->update_status('trash');
        self::assertSame(503, $this->call($route)->status);
        $this->answer(new WP_Error('offline'));
        $this->age(61);
        PPCP::$status = PPCP::$capture = 'COMPLETED';
        self::assertSame(503, $this->call($route)->status);
        self::assertSame(['read ' . self::ID], PPCP::$calls);
        self::assertSame('trash', Fake::$orders[7]->get_status());
    }

    public static function trashRoutes(): iterable
    {
        yield ['read'];
        yield ['confirm'];
        yield ['cancel'];
    }

    public function test_keeps_the_ticket_of_a_trashed_order_for_verification(): void
    {
        Fake::$orders[7]->update_status('trash');
        $this->age(61);
        Tresen\delete_old_ticket(self::ID, time());
        self::assertSame('started', ticket_state(self::ID));
        self::assertSame('cancelled', $this->call('read')->data['status']);
        self::assertSame('closed', ticket_state(self::ID));
    }

    public function test_merchant_cancellation_waits_for_every_capture(): void
    {
        Tresen\move_attempt('paypal_' . self::ID, 'started', 'closed');
        issue_ticket(7, 'NEXT', Fake::$orders[7]->get_meta('_tresen_attempt'));
        $url = str_replace(self::ID, 'NEXT', self::CAPTURE);
        self::assertFalse($this->capture($url));
        Fake::$orders[7]->update_status('cancelled');
        do_action('woocommerce_order_status_cancelled', 7, Fake::$orders[7]);
        foreach (['asking', 'doubtful'] as $state) {
            self::assertSame($state, ticket_state('NEXT'));
            self::assertSame(503, $this->call('confirm')->status);
            self::assertSame(503, $this->call('cancel')->status);
            do_action('http_api_debug', new WP_Error('offline'), 'response', 'Requests', ['method' => 'POST'], $url);
        }
        $this->age(61);
        PPCP::$status = PPCP::$capture = 'COMPLETED';
        self::assertSame('processing', $this->call('cancel')->data['status']);
        self::assertSame(['read NEXT', 'settle'], PPCP::$calls);
    }

    #[DataProvider('lateOrders')]
    public function test_closes_a_late_ticket(string $change): void
    {
        apply_filters('ppcp_create_order_request_body_data', [], 'ppcp-gateway', ['order_id' => 7]);
        $order = Fake::$orders[7];
        if ($change === 'attempt') {
            $order->update_meta_data('_tresen_attempt', str_repeat('b', 32));
        } else {
            $order->update_status($change);
        }
        try {
            do_action('woocommerce_paypal_payments_paypal_order_created', new class { public function id(): string { return 'LATE'; } });
            self::fail('A late creation must stop.');
        } catch (RuntimeException) {
            self::assertSame('closed', ticket_state('LATE'));
            self::assertNotSame('LATE', Fake::$orders[7]->get_meta('_ppcp_paypal_order_id'));
            self::assertInstanceOf(WP_Error::class, $this->capture(str_replace(self::ID, 'LATE', self::CAPTURE)));
        }
    }

    public static function lateOrders(): iterable
    {
        yield ['cancelled'];
        yield ['processing'];
        yield ['attempt'];
    }

    public function test_rechecks_after_writing_the_ticket_list(): void
    {
        $attempt = Fake::$orders[7]->get_meta('_tresen_attempt');
        Fake::$orders[7] = new class(status: 'pending', meta: ['_tresen_attempt' => $attempt], gateway: 'ppcp-gateway') extends WC_Order {
            public function save_meta_data(): void
            {
                Fake::$orders[7] = clone $this;
                Fake::$orders[7]->update_status('cancelled');
            }
        };
        try {
            issue_ticket(7, 'LATE', $attempt);
            self::fail('A cancellation during registration must stop the payment.');
        } catch (RuntimeException) {
            self::assertSame(['LATE'], Tresen\paypal_tickets(Fake::$orders[7]));
            self::assertSame('closed', ticket_state('LATE'));
        }
    }

    public function test_cancellation_reads_fresh_tickets(): void
    {
        $stale = new WC_Order(status: 'pending', gateway: 'ppcp-gateway');
        Fake::$cachedOrder = Fake::$cachedRow = $stale;
        do_action('woocommerce_order_status_cancelled', 7, $stale);
        self::assertSame('closed', ticket_state(self::ID));
    }

    public function test_cancellation_clears_meta_even_when_the_row_is_not_cached(): void
    {
        Fake::$cachedMeta = new WC_Order(status: 'pending', gateway: 'ppcp-gateway');
        do_action('woocommerce_order_status_cancelled', 7, Fake::$cachedMeta);
        self::assertSame('closed', ticket_state(self::ID));
    }

    public function test_registers_the_gateway_id_for_the_webhook(): void
    {
        self::assertSame(self::ID, Fake::$orders[7]->get_meta('_ppcp_paypal_order_id'));
        self::assertTrue(apply_filters('woocommerce_paypal_payments_before_order_process', true, null, Fake::$orders[7]));
    }

    #[DataProvider('competingCaptures')]
    public function test_a_losing_return_cannot_report_payment_failure(bool $paid): void
    {
        $_GET = ['wc-ajax' => 'ppc-return-url', 'token' => self::ID];
        $order = Fake::$orders[7];
        PPCP::$process = function () use ($paid, $order): void {
            // The webhook wins after the return passed the first check.
            self::assertFalse($this->capture());
            if ($paid) {
                $this->answer(['status' => 201, 'body' => '']);
                $order->update_status('processing');
            }
            if (is_wp_error($this->capture())) {
                throw new RuntimeException('Capture refused.');
            }
        };
        $notice = null;
        try {
            if (apply_filters('woocommerce_paypal_payments_before_order_process', true, new stdClass(), $order)) {
                PPCP::container()->process($order);
            }
        } catch (RuntimeException $error) {
            $order->update_status('failed');
            $notice = $error->getMessage();
        }
        self::assertNull($notice);
        self::assertSame($paid ? 'processing' : 'pending', $order->get_status());
        self::assertSame($paid ? 'finished' : 'asking', ticket_state(self::ID));
    }

    public function test_return_propagates_a_real_gateway_failure(): void
    {
        $_GET = ['wc-ajax' => 'ppc-return-url', 'token' => self::ID];
        PPCP::$process = static fn() => throw new RuntimeException('offline');
        $this->expectExceptionMessage('offline');
        apply_filters('woocommerce_paypal_payments_before_order_process', true, new stdClass(), Fake::$orders[7]);
    }

    public static function competingCaptures(): iterable
    {
        yield 'running' => [false];
        yield 'paid' => [true];
    }

    public function test_failure_closes_only_unused_tickets(): void
    {
        $this->capture();
        foreach (['DOUBT', 'OPEN'] as $id) {
            issue_ticket(7, $id, Fake::$orders[7]->get_meta('_tresen_attempt'));
        }
        Tresen\move_attempt('paypal_DOUBT', 'started', 'doubtful');
        Fake::$orders[7]->update_status('failed');
        do_action('woocommerce_order_status_failed', 7, Fake::$orders[7]);
        self::assertSame('closed', ticket_state('OPEN'));
        self::assertSame('asking', ticket_state(self::ID));
        self::assertSame('doubtful', ticket_state('DOUBT'));
    }

    public function test_partial_refund_stays_locked_until_booked(): void
    {
        $this->capture();
        $this->answer(new WP_Error('offline'));
        Fake::$orders[7]->update_status('failed');
        $this->age(61);
        PPCP::$status = 'COMPLETED';
        PPCP::$capture = 'PARTIALLY_REFUNDED';
        self::assertSame(503, $this->call('confirm')->status);
        self::assertSame(['read ' . self::ID, 'settle'], PPCP::$calls);
        self::assertSame(503, $this->call('cancel')->status);
        $this->age(61);
        PPCP::$capture = 'REFUNDED';
        self::assertSame('failed', $this->call('confirm')->data['status']);
        self::assertSame('closed', ticket_state(self::ID));
    }

    public function test_return_requires_the_token_of_this_order(): void
    {
        $order = Fake::$orders[7];
        do_action('woocommerce_store_api_checkout_update_order_from_request', $order);
        issue_ticket(7, 'NEXT', $order->get_meta('_tresen_attempt'));
        Fake::$orders[8] = new WC_Order(id: 8, status: 'pending', meta: ['_tresen_attempt' => str_repeat('b', 32)], gateway: 'ppcp-gateway');
        issue_ticket(8, 'OTHER', str_repeat('b', 32));
        foreach ([self::ID, 'OTHER', 'UNKNOWN', ['NEXT']] as $token) {
            $_GET = ['wc-ajax' => 'ppc-return-url', 'token' => $token];
            self::assertFalse(apply_filters('woocommerce_paypal_payments_before_order_process', true, new stdClass(), $order));
        }
        self::assertSame('started', ticket_state('NEXT'));
        self::assertSame([], PPCP::$calls);
        $_GET['token'] = 'OTHER';
        self::assertSame('unchanged', apply_filters('woocommerce_get_return_url', 'unchanged', $order));
    }

    public function test_cleanup_keeps_unresolved_tickets(): void
    {
        $this->age(31 * 86400);
        Tresen\delete_old_attempts();
        self::assertSame('started', ticket_state(self::ID));
        self::assertSame(200, $this->call('confirm')->status);
        $this->capture();
        Fake::$orders[7]->update_status('cancelled');
        foreach (['asking', 'checking', 'doubtful'] as $state) {
            $this->age(31 * 86400);
            Tresen\delete_old_attempts();
            self::assertSame($state, ticket_state(self::ID));
            Tresen\move_attempt('paypal_' . self::ID, 'checking', 'doubtful');
            Tresen\move_attempt('paypal_' . self::ID, 'asking', 'checking');
        }
        PPCP::$status = PPCP::$capture = 'COMPLETED';
        self::assertSame('processing', $this->call('confirm')->data['status']);
        $this->age(31 * 86400);
        Tresen\delete_old_attempts();
        self::assertNull(ticket_state(self::ID));
        self::assertSame([], Tresen\paypal_tickets(Fake::$orders[7]));
    }

    public function test_leaves_a_paid_order_that_the_merchant_cancelled(): void
    {
        $this->capture();
        $this->answer(['status' => 201, 'body' => '']);
        Fake::$orders[7] = new WC_Order(status: 'cancelled', gateway: 'ppcp-gateway', date_paid: new DateTimeImmutable(), meta: ['_tresen_paypal' => [self::ID]]);
        $this->age(61);
        PPCP::$status = PPCP::$capture = 'COMPLETED';
        self::assertSame('cancelled', $this->call('confirm')->data['status']);
        self::assertSame([], PPCP::$calls);
    }

    public function test_cleanup_deletes_orphaned_tickets(): void
    {
        unset(Fake::$orders[7]);
        $this->age(31 * 86400);
        Tresen\delete_old_attempts();
        self::assertNull(ticket_state(self::ID));
    }

    public function test_refuses_every_capture_of_a_cancelled_order(): void
    {
        self::assertSame('cancelled', $this->call('cancel')->data['status']);
        self::assertInstanceOf(WP_Error::class, $this->capture());
        self::assertInstanceOf(WP_Error::class, $this->capture(str_replace('/capture', '/authorize', self::CAPTURE)));
        self::assertFalse(apply_filters('woocommerce_paypal_payments_before_order_process', true, null, Fake::$orders[7]));
    }

    public function test_closes_the_approval_if_the_shop_cancels_the_order(): void
    {
        do_action('woocommerce_order_status_cancelled', 7, Fake::$orders[7]);
        self::assertSame('closed', ticket_state(self::ID));
    }

    public function test_closes_the_approval_before_woocommerce_cancels_an_unpaid_order(): void
    {
        self::assertTrue(apply_filters('woocommerce_cancel_unpaid_order', true, Fake::$orders[7]));
        self::assertSame('closed', ticket_state(self::ID));
    }

    public function test_keeps_an_unpaid_order_while_a_capture_runs(): void
    {
        $this->capture();
        self::assertFalse(apply_filters('woocommerce_cancel_unpaid_order', true, Fake::$orders[7]));
    }

    public function test_captures_once_and_never_beside_a_cancellation(): void
    {
        self::assertTrue(apply_filters('woocommerce_paypal_payments_before_order_process', true, null, Fake::$orders[7]));
        self::assertFalse($this->capture());
        self::assertInstanceOf(WP_Error::class, $this->capture());
        self::assertSame(503, $this->call('cancel')->status);
        self::assertSame('pending', Fake::$orders[7]->get_status());
    }

    public function test_leaves_other_requests_alone(): void
    {
        self::assertFalse($this->capture(str_replace(self::ID, '9ZZ', self::CAPTURE)));
        self::assertFalse($this->capture('https://api-m.paypal.com/v2/checkout/orders'));
        self::assertSame('started', ticket_state(self::ID));
    }

    #[DataProvider('answers')]
    public function test_reads_the_answer_to_a_capture(int $status, string $body, string $expected): void
    {
        $this->capture();
        $this->answer($status === 0 ? new WP_Error('http_request_failed') : ['status' => $status, 'body' => $body]);
        self::assertSame($expected, ticket_state(self::ID));
    }

    public static function answers(): iterable
    {
        $captured = static fn(string $status): string => json_encode(['purchase_units' => [['payments' => ['captures' => [['status' => $status]]]]]]);
        yield [201, $captured('COMPLETED'), 'finished'];
        yield [201, $captured('PENDING'), 'finished'];
        yield [201, $captured('DECLINED'), 'closed'];
        yield [201, '', 'finished'];
        yield [422, '{"details":[{"issue":"INSTRUMENT_DECLINED"}]}', 'started'];
        yield [422, '{"details":[{"issue":"ORDER_ALREADY_CAPTURED"}]}', 'finished'];
        yield [429, '', 'doubtful'];
        yield [500, '', 'doubtful'];
        yield [0, '', 'doubtful'];
    }

    /**
     * What the gateway does after the approval: it captures the money, reads the first capture in
     * the answer and completes the order. If PayPal has the money already, it reads the order.
     */
    private function pay(?array $amount, bool $before = false, string $total = '19.99', string $currency = 'EUR'): WC_Order
    {
        $order = Fake::$orders[7] = new WC_Order(status: 'pending', total: $total, meta: ['_tresen_attempt' => Fake::$orders[7]->get_meta('_tresen_attempt'), '_tresen_paypal' => [self::ID]], gateway: 'ppcp-gateway', currency: $currency);
        $answer = ['status' => $before ? 200 : 201, 'body' => json_encode(['purchase_units' => [['payments' => ['captures' => [['status' => 'COMPLETED', 'amount' => $amount]]]]]])];
        self::assertFalse($this->capture());
        $this->answer($before ? ['status' => 422, 'body' => '{"details":[{"issue":"ORDER_ALREADY_CAPTURED"}]}'] : $answer);
        $before && do_action('http_api_debug', $answer, 'response', 'Requests', ['method' => 'GET'], str_replace('/capture', '', self::CAPTURE));
        $order->payment_complete();
        return $order;
    }

    #[DataProvider('rightMoney')]
    public function test_accepts_the_right_money(string $value, string $total, string $currency): void
    {
        foreach ([false, true] as $before) {
            $order = $this->pay(['value' => $value, 'currency_code' => $currency], $before, $total, $currency);
            self::assertSame(['processing', []], [$order->get_status(), $order->notes]);
            $this->setUpTicket();
        }
    }

    public static function rightMoney(): iterable
    {
        yield ['19.99', '19.99', 'EUR'];
        yield 'no decimals' => ['1999', '1999.00', 'JPY'];
        yield 'rounded by the gateway' => ['2000', '1999.60', 'HUF'];
        yield 'written with decimals' => ['2000.00', '1999.60', 'TWD'];
        yield 'more decimals in the shop' => ['20.00', '19.995', 'EUR'];
        yield 'more than a float can hold' => ['90071992547409.93', '90071992547409.93', 'EUR'];
    }

    #[DataProvider('otherMoney')]
    public function test_holds_an_order_with_other_money(?array $amount, bool $before, string $reported): void
    {
        $order = $this->pay($amount, $before);
        self::assertSame(['on-hold', null], [$order->get_status(), $order->get_date_paid()]);
        self::assertCount(1, $order->notes);
        self::assertStringContainsString("PayPal reports {$reported}, but this order asks for 19.99 EUR", $order->notes[0]);
        // A webhook reports the capture again. Only the merchant can accept the money.
        $order->payment_complete();
        self::assertSame(['on-hold', 1], [$order->get_status(), count($order->notes)]);
        self::assertSame('on-hold', $this->call('confirm')->data['status']);
        $order->update_status('processing');
        $order->payment_complete();
        self::assertSame(['processing', 1], [$order->get_status(), count($order->notes)]);
    }

    public static function otherMoney(): iterable
    {
        yield 'lower' => [['value' => '1.00', 'currency_code' => 'EUR'], false, '1.00 EUR'];
        yield 'higher' => [['value' => '20.00', 'currency_code' => 'EUR'], false, '20.00 EUR'];
        yield 'another currency' => [['value' => '19.99', 'currency_code' => 'USD'], false, '19.99 USD'];
        yield 'captured before' => [['value' => '1.00', 'currency_code' => 'EUR'], true, '1.00 EUR'];
        yield 'no amount' => [null, false, 'an unknown amount'];
        yield 'no number' => [['value' => '1e3', 'currency_code' => 'EUR'], false, 'an unknown amount'];
        yield 'negative' => [['value' => '-19.99', 'currency_code' => 'EUR'], false, 'an unknown amount'];
    }

    #[DataProvider('captureAddresses')]
    public function test_compares_the_money_for_every_form_of_the_address(string $suffix, string $body, string $reported): void
    {
        self::assertFalse($this->capture(self::CAPTURE . $suffix));
        $this->answer(['status' => 201, 'body' => $body], self::CAPTURE . $suffix);
        self::assertSame('finished', ticket_state(self::ID));
        Fake::$orders[7]->payment_complete();
        self::assertSame('on-hold', Fake::$orders[7]->get_status());
        self::assertStringContainsString("PayPal reports {$reported}", Fake::$orders[7]->notes[0]);
    }

    public static function captureAddresses(): iterable
    {
        $lower = '{"purchase_units":[{"payments":{"captures":[{"status":"COMPLETED","amount":{"value":"1.00","currency_code":"EUR"}}]}}]}';
        yield 'plain' => ['', $lower, '1.00 EUR'];
        yield 'slash' => ['/', $lower, '1.00 EUR'];
        yield 'query' => ['?x=1', $lower, '1.00 EUR'];
        yield 'both' => ['/?x=1', $lower, '1.00 EUR'];
        yield 'no capture in the answer' => ['', '{"status":"COMPLETED"}', 'an unknown amount'];
    }

    public function test_a_reservation_without_a_capture_is_no_other_money(): void
    {
        $url = str_replace('/capture', '/authorize', self::CAPTURE);
        self::assertFalse($this->capture($url));
        $this->answer(['status' => 201, 'body' => '{"status":"COMPLETED","purchase_units":[{"payments":{"authorizations":[{"status":"CREATED"}]}}]}'], $url);
        self::assertSame('finished', ticket_state(self::ID));
        // The gateway can capture the money of virtual products in the same request.
        Fake::$orders[7]->payment_complete();
        self::assertSame('processing', Fake::$orders[7]->get_status());
    }

    public function test_compares_only_the_money_of_this_order(): void
    {
        $this->pay(['value' => '1.00', 'currency_code' => 'EUR']);
        $other = new WC_Order(id: 8, status: 'pending', gateway: 'ppcp-gateway');
        $other->payment_complete();
        self::assertSame('processing', $other->get_status());
    }

    #[DataProvider('lostAnswers')]
    public function test_asks_paypal_after_a_lost_answer(string $status, ?string $capture, string $expected, string $ticket): void
    {
        $this->capture();
        $this->answer(new WP_Error('http_request_failed'));
        Fake::$orders[7]->update_status('failed');
        self::assertSame(503, $this->call('confirm')->status);
        self::assertSame([], PPCP::$calls);
        $this->age(61);
        PPCP::$status = $status;
        PPCP::$capture = $capture;
        self::assertSame($expected, $this->call('confirm')->data['status']);
        self::assertSame($ticket, ticket_state(self::ID));
    }

    public static function lostAnswers(): iterable
    {
        yield 'paid' => ['COMPLETED', 'COMPLETED', 'processing', 'finished'];
        yield 'under review' => ['COMPLETED', 'PENDING', 'on-hold', 'finished'];
        yield 'declined' => ['COMPLETED', 'DECLINED', 'failed', 'closed'];
        yield 'never arrived' => ['APPROVED', null, 'failed', 'closed'];
    }

    public function test_waits_if_a_completed_payment_has_no_capture(): void
    {
        $this->capture();
        $this->answer(new WP_Error('http_request_failed'));
        Fake::$orders[7]->update_status('failed');
        $this->age(61);
        PPCP::$status = 'COMPLETED';
        self::assertSame(503, $this->call('confirm')->status);
        self::assertSame('doubtful', ticket_state(self::ID));
        $this->age(61);
        PPCP::$capture = 'COMPLETED';
        self::assertSame('processing', $this->call('confirm')->data['status']);
    }

    #[DataProvider('contradictions')]
    public function test_waits_until_paypal_shows_the_money_that_it_reported(array $answer, string $status, ?array $failure): void
    {
        $this->capture();
        $this->answer($answer);
        foreach (['cancel', 'confirm', 'cancel'] as $action) {
            $this->age(61);
            PPCP::$status = $status;
            PPCP::$failure = $failure;
            self::assertSame(503, $this->call($action)->status);
            self::assertSame('pending', Fake::$orders[7]->get_status());
            self::assertInstanceOf(WP_Error::class, $this->capture());
        }
        self::assertCount(3, PPCP::$calls);
        $this->age(61);
        PPCP::$failure = null;
        PPCP::$status = PPCP::$capture = 'COMPLETED';
        self::assertSame('processing', $this->call('cancel')->data['status']);
    }

    public static function contradictions(): iterable
    {
        $before = ['status' => 422, 'body' => '{"details":[{"issue":"ORDER_ALREADY_CAPTURED"}]}'];
        yield 'captured before, but only approved' => [$before, 'APPROVED', null];
        yield 'accepted, but only approved' => [['status' => 201, 'body' => ''], 'APPROVED', null];
        yield 'captured before, but completed without a capture' => [$before, 'COMPLETED', null];
        yield 'captured before, but unknown' => [$before, '', ['status' => 404, 'body' => '{"name":"RESOURCE_NOT_FOUND"}']];
    }

    public function test_remembers_the_reported_money_if_the_server_stops_while_it_asks(): void
    {
        $this->capture();
        $this->answer(['status' => 422, 'body' => '{"details":[{"issue":"ORDER_ALREADY_CAPTURED"}]}']);
        $this->age(61);
        PPCP::$status = new RuntimeException('offline');
        $states = [];
        PPCP::$reading = function () use (&$states): void { $states[] = ticket_state(self::ID); };
        self::assertSame(503, $this->call('cancel')->status);
        self::assertSame('finished', ticket_state(self::ID));
        // The server stopped while it asked, so nobody wrote down the result.
        $GLOBALS['wpdb']->query("UPDATE wp_options SET option_value = REPLACE(option_value, '|finished|', '|{$states[0]}|')");
        $this->age(599);
        self::assertSame(503, $this->call('cancel')->status);
        self::assertCount(1, $states);
        $this->age(601);
        PPCP::$status = 'APPROVED';
        self::assertSame(503, $this->call('cancel')->status);
        self::assertCount(2, $states);
        self::assertSame('finished', ticket_state(self::ID));
    }

    #[DataProvider('unbooked')]
    public function test_remembers_the_money_that_paypal_showed_before_the_order_has_it(string $capture, bool $breaks): void
    {
        $this->capture();
        $this->answer(new WP_Error('http_request_failed'));
        $this->age(61);
        PPCP::$status = 'COMPLETED';
        PPCP::$capture = $capture;
        $state = null;
        PPCP::$settling = function () use (&$state, $breaks): void {
            $state = ticket_state(self::ID);
            $breaks && throw new RuntimeException('The gateway broke.');
        };
        self::assertSame(503, $this->call('confirm')->status);
        // The server can also stop at this moment, and then nobody writes the result.
        self::assertSame(['checking', 'finished'], [$state, ticket_state(self::ID)]);
        // An old answer without the capture must not open the cart.
        $this->age(61);
        PPCP::$status = 'APPROVED';
        PPCP::$capture = null;
        self::assertSame(503, $this->call('cancel')->status);
        self::assertSame('pending', Fake::$orders[7]->get_status());
        self::assertInstanceOf(WP_Error::class, $this->capture());
    }

    public function test_books_nothing_if_the_ticket_cannot_remember_the_money(): void
    {
        $this->capture();
        $this->answer(new WP_Error('http_request_failed'));
        $this->age(61);
        PPCP::$status = 'COMPLETED';
        PPCP::$capture = 'PARTIALLY_REFUNDED';
        PPCP::$calls = [];
        // The database loses only this one change.
        $GLOBALS['wpdb']->query("CREATE TRIGGER lost BEFORE UPDATE ON wp_options WHEN NEW.option_value LIKE '%|checking|%' BEGIN SELECT RAISE(IGNORE); END");
        self::assertSame(503, $this->call('confirm')->status);
        $GLOBALS['wpdb']->query('DROP TRIGGER lost');
        self::assertNotContains('settle', PPCP::$calls);
        self::assertSame('finished', ticket_state(self::ID));
        // An old answer without the capture must not open the cart.
        $this->age(601);
        PPCP::$status = 'APPROVED';
        PPCP::$capture = null;
        self::assertSame(503, $this->call('cancel')->status);
        self::assertSame('pending', Fake::$orders[7]->get_status());
    }

    public static function unbooked(): iterable
    {
        yield 'refunded in part' => ['PARTIALLY_REFUNDED', false];
        yield 'the gateway breaks' => ['COMPLETED', true];
    }

    public function test_a_declined_capture_opens_the_cart_again(): void
    {
        $this->capture();
        $this->answer(['status' => 422, 'body' => '{"details":[{"issue":"ORDER_ALREADY_CAPTURED"}]}']);
        $this->age(61);
        PPCP::$status = 'COMPLETED';
        PPCP::$capture = 'DECLINED';
        self::assertSame('cancelled', $this->call('cancel')->data['status']);
    }

    public function test_waits_if_paypal_does_not_answer(): void
    {
        $this->capture();
        $this->answer(new WP_Error('http_request_failed'));
        $this->age(61);
        PPCP::$status = new RuntimeException('offline');
        self::assertSame(503, $this->call('cancel')->status);
        self::assertSame('doubtful', ticket_state(self::ID));
        $this->age(61);
        PPCP::$failure = ['status' => 404, 'body' => '{"name":"RESOURCE_NOT_FOUND"}'];
        self::assertSame('cancelled', $this->call('cancel')->data['status']);
    }

    #[DataProvider('emptyAnswers')]
    public function test_an_empty_answer_never_means_that_nobody_paid(int $status): void
    {
        $this->capture();
        $this->answer(new WP_Error('http_request_failed'));
        Fake::$orders[7]->update_status('failed');
        $this->age(61);
        PPCP::$failure = ['status' => $status, 'body' => ''];
        self::assertSame(503, $this->call('confirm')->status);
        self::assertSame('doubtful', ticket_state(self::ID));
    }

    public static function emptyAnswers(): iterable
    {
        yield [404];
        yield [502];
        yield [200];
    }

    public function test_the_gateway_can_create_the_next_payment(): void
    {
        do_action('woocommerce_store_api_checkout_update_order_from_request', Fake::$orders[7]);
        $process = static fn(?object $gateway): bool => apply_filters('woocommerce_paypal_payments_before_order_process', true, $gateway, Fake::$orders[7]);
        self::assertTrue($process(new stdClass()));
        self::assertFalse($process(null));
        $_GET = ['wc-ajax' => 'ppc-return-url'];
        self::assertFalse($process(new stdClass()));
    }

    public function test_confirm_keeps_the_approval_of_a_pending_order(): void
    {
        self::assertSame('pending', $this->call('confirm')->data['status']);
        self::assertSame('started', ticket_state(self::ID));
    }

    public function test_a_new_request_ends_the_old_approval(): void
    {
        Fake::$orders[7]->update_meta_data('_ppcp_paypal_order_id', self::ID);
        do_action('woocommerce_store_api_checkout_update_order_from_request', Fake::$orders[7]);
        self::assertSame('closed', ticket_state(self::ID));
        self::assertSame('', Fake::$orders[7]->get_meta('_ppcp_paypal_order_id'));
    }

    public function test_refuses_a_new_request_while_a_capture_runs(): void
    {
        $this->capture();
        $this->expectException(RouteException::class);
        do_action('woocommerce_store_api_checkout_update_order_from_request', Fake::$orders[7]);
    }

    public function test_refuses_a_new_request_if_paypal_has_the_money(): void
    {
        $this->capture();
        $this->answer(new WP_Error('http_request_failed'));
        $this->age(61);
        PPCP::$status = PPCP::$capture = 'COMPLETED';
        try {
            do_action('woocommerce_store_api_checkout_update_order_from_request', Fake::$orders[7]);
            self::fail('The request must stop.');
        } catch (RouteException) {
            self::assertSame('processing', Fake::$orders[7]->get_status());
        }
    }

    public function test_changes_only_the_requests_of_the_shop(): void
    {
        $data = ['intent' => 'AUTHORIZE', 'payment_source' => ['paypal' => (object) ['experience_context' => ['cancel_url' => 'https://wp.example/checkout', 'locale' => 'de-DE']]]];
        $create = static fn(): array => apply_filters('ppcp_create_order_request_body_data', $data, 'ppcp-gateway', ['order_id' => 7]);
        $changed = $create();
        self::assertSame('CAPTURE', $changed['intent']);
        self::assertSame(['cancel_url' => 'https://shop.example/checkout/complete', 'locale' => 'de-DE'], $changed['payment_source']['paypal']['experience_context']);
        do_action('woocommerce_paypal_payments_paypal_order_created', new class { public function id(): string { return '1NEW'; } });
        self::assertSame('started', ticket_state('1NEW'));
        Fake::$orders[7]->delete_meta_data('_tresen_attempt');
        self::assertSame($data, $create());
        do_action('woocommerce_paypal_payments_paypal_order_created', new class { public function id(): string { return '2OTHER'; } });
        self::assertNull(ticket_state('2OTHER'));
    }

    public function test_sends_only_its_own_customers_to_the_shop_after_an_error(): void
    {
        $url = static fn(): string => apply_filters('woocommerce_get_checkout_url', 'https://wp.example/checkout');
        $_GET = ['wc-ajax' => 'ppc-return-url', 'token' => self::ID];
        self::assertSame('https://shop.example/checkout/complete', $url());
        self::assertSame(['wp.example', 'shop.example'], apply_filters('allowed_redirect_hosts', ['wp.example']));
        foreach ([['wc-ajax' => 'ppc-return-url', 'token' => 'FOREIGN'], ['wc-ajax' => 'ppc-return-url', 'token' => ['x']], ['token' => self::ID]] as $_GET) {
            self::assertSame('https://wp.example/checkout', $url());
        }
    }

    public function test_sends_only_its_own_customers_to_the_shop_after_the_payment(): void
    {
        $wp = 'https://wp.example/checkout/order-received/7/?key=wc_order_secret';
        $url = static fn(?WC_Order $order): string => apply_filters('woocommerce_get_return_url', $wp, $order);
        $_GET = ['wc-ajax' => 'ppc-return-url', 'token' => self::ID];
        self::assertSame('https://shop.example/checkout/complete#tresen_order=7&tresen_key=' . Fake::$orders[7]->get_order_key(), $url(Fake::$orders[7]));
        self::assertSame($wp, $url(null));
        $_GET['token'] = 'FOREIGN';
        self::assertSame($wp, $url(Fake::$orders[7]));
    }
}
