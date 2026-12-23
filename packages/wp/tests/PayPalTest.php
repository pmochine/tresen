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
        do_action('rest_api_init');
        issue_ticket(7, self::ID);
    }

    private function call(string $action): WP_REST_Response
    {
        return Fake::$routes["tresen/v1/order/{$action}"]['callback'](new WP_REST_Request(['id' => 7, 'key' => 'wc_order_secret']));
    }

    private function capture(string $url = self::CAPTURE): mixed
    {
        return apply_filters('pre_http_request', false, ['method' => 'POST'], $url);
    }

    private function answer(array|WP_Error $response): void
    {
        do_action('http_api_debug', $response, 'response', 'Requests', ['method' => 'POST'], self::CAPTURE);
    }

    private function age(int $seconds): void
    {
        $GLOBALS['wpdb']->query('UPDATE wp_options SET option_value = ' . (time() - $seconds) . " || '|' || SUBSTR(option_value, INSTR(option_value, '|') + 1)");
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
