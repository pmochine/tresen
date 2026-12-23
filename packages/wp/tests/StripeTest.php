<?php

declare(strict_types=1);

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;
use PHPUnit\Framework\TestCase;

use function Tresen\attach_order;
use function Tresen\claim_attempt;
use function Tresen\register_stripe;

#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class StripeTest extends TestCase
{
    private const string ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

    protected function setUp(): void
    {
        define('WC_VERSION', '11.4.1');
        Fake::reset();
        $GLOBALS['wpdb'] = new FakeDatabase();
        WC_Stripe_API::$requests = WC_Stripe_API::$answers = [];
        WC_Stripe_Order_Helper::$locked = WC_Stripe_Order_Helper::$settled = false;
        WC_Stripe_Order_Helper::$intent = 'pi_1';
        WC_Stripe_Order_Helper::$webhook = null;
        WC_Stripe_Order_Helper::$deleted = false;
        WC_Stripe_Order_Helper::$unlocked = 0;
        Fake::$orders[7] = new WC_Order(status: 'pending', gateway: 'stripe');
        register_stripe();
        do_action('rest_api_init');
    }

    private function call(string $action, string $key = 'wc_order_secret'): WP_REST_Response
    {
        return Fake::$routes["tresen/v1/order/{$action}"]['callback'](new WP_REST_Request(['id' => 7, 'key' => $key]));
    }

    private function stripe(string $status, string $request = 'GET payment_intents/pi_1'): void
    {
        WC_Stripe_API::$answers[$request] = (object) ['id' => 'pi_1', 'status' => $status];
    }

    #[DataProvider('confirmations')]
    public function test_confirms_only_received_money(string $intent, string $expected): void
    {
        $this->stripe($intent);
        self::assertSame($expected, $this->call('confirm')->data['status']);
        self::assertSame(1, WC_Stripe_Order_Helper::$unlocked);
    }

    public static function confirmations(): iterable
    {
        yield ['succeeded', 'processing'];
        yield ['requires_capture', 'on-hold'];
        yield ['processing', 'pending'];
        yield ['requires_action', 'pending'];
        yield ['canceled', 'pending'];
    }

    public function test_cancels_the_payment_before_the_order(): void
    {
        $this->stripe('requires_action');
        $this->stripe('canceled', 'POST payment_intents/pi_1/cancel');
        self::assertSame('cancelled', $this->call('cancel')->data['status']);
    }

    #[DataProvider('refusals')]
    public function test_asks_again_if_stripe_refuses(string $intent, string $expected): void
    {
        WC_Stripe_API::$answers['POST payment_intents/pi_1/cancel'] = (object) ['error' => (object) []];
        $this->stripe($intent);
        self::assertSame($expected, $this->call('cancel')->data['status']);
    }

    public static function refusals(): iterable
    {
        yield 'paid meanwhile' => ['succeeded', 'processing'];
        yield 'canceled before' => ['canceled', 'cancelled'];
        yield 'still running' => ['processing', 'pending'];
    }

    public function test_changes_nothing_if_stripe_does_not_answer(): void
    {
        foreach (['cancel', 'confirm'] as $action) {
            $response = $this->call($action);
            self::assertSame([503, 'tresen_payment_unclear'], [$response->status, $response->data['code']]);
        }
        WC_Stripe_API::$answers['GET payment_intents/pi_1'] = (object) ['error' => (object) []];
        self::assertSame(503, $this->call('confirm')->status);
        self::assertSame('pending', Fake::$orders[7]->get_status());
        self::assertSame(3, WC_Stripe_Order_Helper::$unlocked);
    }

    public function test_does_not_cancel_while_the_checkout_runs(): void
    {
        claim_attempt(self::ID, 'started');
        attach_order(self::ID, 7);
        Fake::$orders[7]->update_meta_data('_tresen_attempt', self::ID);
        self::assertSame(503, $this->call('cancel')->status);
        self::assertSame(503, $this->call('confirm')->status);
        self::assertSame([], WC_Stripe_API::$requests);
    }

    public function test_keeps_a_payment_that_succeeded(): void
    {
        $this->stripe('requires_capture');
        self::assertSame('on-hold', $this->call('cancel')->data['status']);
        self::assertSame(['GET payment_intents/pi_1'], WC_Stripe_API::$requests);
    }

    #[DataProvider('failedOrders')]
    public function test_does_not_trust_a_failed_order(string $intent, int $code, string $status): void
    {
        $this->stripe($intent);
        Fake::$orders[7]->update_status('failed');
        self::assertSame($code, $this->call('confirm')->status);
        self::assertSame($status, Fake::$orders[7]->get_status());
    }

    public static function failedOrders(): iterable
    {
        yield 'declined' => ['requires_payment_method', 200, 'failed'];
        yield 'canceled' => ['canceled', 200, 'failed'];
        yield 'paid' => ['succeeded', 200, 'processing'];
        yield 'dialog still open' => ['requires_action', 503, 'failed'];
        yield 'still running' => ['processing', 503, 'failed'];
    }

    public function test_ends_the_open_payment_of_a_failed_order(): void
    {
        Fake::$orders[7]->update_status('failed');
        $this->stripe('requires_action');
        $this->stripe('canceled', 'POST payment_intents/pi_1/cancel');
        self::assertSame('cancelled', $this->call('cancel')->data['status']);
    }

    public function test_does_not_hide_a_payment_that_stripe_cannot_cancel(): void
    {
        Fake::$orders[7]->update_status('failed');
        $this->stripe('processing');
        WC_Stripe_API::$answers['POST payment_intents/pi_1/cancel'] = (object) ['error' => (object) []];
        self::assertSame(503, $this->call('cancel')->status);
    }

    public function test_answers_404_if_the_order_disappears_meanwhile(): void
    {
        WC_Stripe_Order_Helper::$deleted = true;
        self::assertSame(404, $this->call('confirm')->status);
    }

    public function test_never_cancels_an_order_without_a_saved_payment(): void
    {
        WC_Stripe_Order_Helper::$intent = null;
        self::assertSame('pending', $this->call('cancel')->data['status']);
        self::assertSame([], WC_Stripe_API::$requests);
    }

    public function test_looks_again_after_it_has_the_lock(): void
    {
        WC_Stripe_Order_Helper::$webhook = 'cancelled';
        $this->stripe('succeeded');
        self::assertSame('cancelled', $this->call('confirm')->data['status']);
        self::assertSame([], WC_Stripe_API::$requests);
    }

    public function test_needs_a_free_open_order_with_a_payment(): void
    {
        $this->stripe('succeeded');
        WC_Stripe_Order_Helper::$locked = true;
        self::assertSame(503, $this->call('confirm')->status);
        self::assertSame(0, WC_Stripe_Order_Helper::$unlocked);
        WC_Stripe_Order_Helper::$locked = false;
        WC_Stripe_Order_Helper::$settled = true;
        $this->call('confirm');
        WC_Stripe_Order_Helper::$settled = false;
        WC_Stripe_Order_Helper::$intent = '../customers';
        $this->call('confirm');
        $this->call('cancel');
        WC_Stripe_Order_Helper::$intent = 'pi_1';
        Fake::$orders[7] = new WC_Order(status: 'pending', gateway: 'bacs');
        $this->call('confirm');
        Fake::$orders[7] = new WC_Order(status: 'cancelled', gateway: 'stripe');
        $this->call('confirm');
        self::assertSame([], WC_Stripe_API::$requests);
    }

    public function test_needs_the_order_key(): void
    {
        self::assertSame(404, $this->call('cancel', 'wrong')->status);
        self::assertSame([], WC_Stripe_API::$requests);
    }
}
