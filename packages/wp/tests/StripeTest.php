<?php

declare(strict_types=1);

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;
use PHPUnit\Framework\TestCase;

use function Tresen\attach_order;
use function Tresen\claim_attempt;
use function Tresen\finish_attempt;
use function Tresen\read_attempt;
use function Tresen\register_payments;
use function Tresen\register_stripe;
use function Tresen\watch_stripe;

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
        WC_Stripe_Order_Helper::$locked = false;
        WC_Stripe_Order_Helper::$intent = 'pi_1';
        WC_Stripe_Order_Helper::$webhook = null;
        WC_Stripe_Order_Helper::$deleted = false;
        WC_Stripe_Order_Helper::$unlocked = 0;
        Fake::$orders[7] = new WC_Order(status: 'pending', gateway: 'stripe');
        $this->listed();
        register_stripe();
        register_payments();
        Tresen\register_status();
        do_action('rest_api_init');
    }

    private function call(string $action, string $key = 'wc_order_secret'): WP_REST_Response
    {
        $route = $action === 'read' ? 'order' : "order/{$action}";
        return Fake::$routes["tresen/v1/{$route}"]['callback'](new WP_REST_Request(['id' => 7, 'key' => $key]));
    }

    private function stripe(string $status, string $request = 'GET payment_intents/pi_1'): void
    {
        WC_Stripe_API::$answers[$request] = (object) ['id' => 'pi_1', 'status' => $status];
    }

    /** The payments that Stripe lists for the order, by ID. */
    private function listed(array $payments = [], bool $more = false, ?string $mark = null): void
    {
        $data = [];
        foreach ($payments as $id => $status) {
            $data[] = $payment = (object) ['id' => $id, 'status' => $status, 'metadata' => (object) ['tresen_order' => $mark ?? hash('sha256', 'wc_order_secret')]];
            WC_Stripe_API::$answers["GET payment_intents/{$id}"] = $payment;
        }
        WC_Stripe_API::$answers['GET payment_intents'] = (object) ['data' => $data, 'has_more' => $more];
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

    #[DataProvider('trashRoutes')]
    public function test_ends_a_trashed_orders_payment_without_restoring_it(string $route): void
    {
        Fake::$orders[7]->update_status('trash');
        $this->stripe('requires_action');
        WC_Stripe_Order_Helper::$locked = true;
        self::assertSame(503, $this->call($route)->status);
        self::assertSame([], WC_Stripe_API::$requests);
        WC_Stripe_Order_Helper::$locked = false;
        self::assertSame(503, $this->call($route)->status);
        $this->stripe('canceled', 'POST payment_intents/pi_1/cancel');
        self::assertSame('cancelled', $this->call($route)->data['status']);
        self::assertSame(['POST payment_intents/pi_1/cancel', 'GET payment_intents?limit=100&created%5Bgte%5D=999400'], array_slice(WC_Stripe_API::$requests, -2));
        self::assertSame('trash', Fake::$orders[7]->get_status());
    }

    #[DataProvider('trashRoutes')]
    public function test_does_not_restore_or_report_cancellation_if_stripe_has_money(string $route): void
    {
        Fake::$orders[7]->update_status('trash');
        foreach (['succeeded', 'requires_capture'] as $intent) {
            $this->stripe($intent);
            self::assertSame(503, $this->call($route)->status);
            self::assertSame('trash', Fake::$orders[7]->get_status());
        }
        self::assertSame(['GET payment_intents/pi_1', 'GET payment_intents/pi_1'], WC_Stripe_API::$requests);
    }

    public static function trashRoutes(): iterable
    {
        yield ['read'];
        yield ['confirm'];
        yield ['cancel'];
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

    #[DataProvider('cancelledOrders')]
    public function test_ends_the_payment_of_an_order_that_the_merchant_cancelled(string $before, string $after, int $code, string $status): void
    {
        Fake::$orders[7]->update_status('cancelled');
        $this->stripe($before);
        $after === 'canceled'
            ? $this->stripe('canceled', 'POST payment_intents/pi_1/cancel')
            : WC_Stripe_API::$answers['POST payment_intents/pi_1/cancel'] = (object) ['error' => (object) []];
        self::assertSame($code, $this->call('confirm')->status);
        self::assertSame($status, Fake::$orders[7]->get_status());
    }

    public static function cancelledOrders(): iterable
    {
        yield 'dialog still open' => ['requires_action', 'canceled', 200, 'cancelled'];
        yield 'already canceled' => ['canceled', 'canceled', 200, 'cancelled'];
        yield 'paid' => ['succeeded', 'error', 200, 'processing'];
        yield 'still running' => ['processing', 'error', 503, 'cancelled'];
    }

    #[DataProvider('otherPayments')]
    public function test_looks_for_another_payment_if_the_first_one_ended_without_us(?string $other, int $code, string $status): void
    {
        Fake::$orders[7]->update_status('cancelled');
        $this->listed(['pi_1' => 'requires_action', ...($other === null ? [] : ['pi_2' => $other])]);
        // The bank refuses the customer at the same moment, so Stripe does not cancel this payment.
        WC_Stripe_API::$answers['POST payment_intents/pi_1/cancel'] = static function (): object {
            WC_Stripe_API::$answers['GET payment_intents/pi_1']->status = 'requires_payment_method';
            return (object) ['error' => (object) []];
        };
        self::assertSame($code, $this->call('confirm')->status);
        self::assertSame($status, Fake::$orders[7]->get_status());
    }

    public static function otherPayments(): iterable
    {
        yield 'paid' => ['succeeded', 200, 'processing'];
        yield 'open' => ['requires_action', 503, 'cancelled'];
        yield 'none' => [null, 200, 'cancelled'];
    }

    public function test_leaves_a_paid_order_that_the_merchant_cancelled(): void
    {
        Fake::$orders[7] = new WC_Order(status: 'cancelled', gateway: 'stripe', date_paid: new DateTimeImmutable());
        self::assertSame('cancelled', $this->call('confirm')->data['status']);
        self::assertSame([], WC_Stripe_API::$requests);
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

    public function test_cancels_an_order_without_any_payment(): void
    {
        WC_Stripe_Order_Helper::$intent = null;
        $this->listed(['pi_other' => 'succeeded'], mark: 'another order');
        self::assertSame('pending', $this->call('confirm')->data['status']);
        self::assertSame('cancelled', $this->call('cancel')->data['status']);
        self::assertSame('GET payment_intents?limit=100&created%5Bgte%5D=999400', WC_Stripe_API::$requests[0]);
    }

    #[DataProvider('lostPayments')]
    public function test_finds_a_payment_that_the_gateway_did_not_save(?string $saved, array $listed, string $order, int $code, string $status): void
    {
        WC_Stripe_Order_Helper::$intent = $saved;
        $this->stripe('requires_payment_method');
        $this->listed($listed);
        Fake::$orders[7]->update_status($order);
        self::assertSame($code, $this->call('confirm')->status);
        self::assertSame($status, Fake::$orders[7]->get_status());
    }

    public static function lostPayments(): iterable
    {
        yield 'paid after a timeout' => [null, ['pi_2' => 'succeeded'], 'failed', 200, 'processing'];
        yield 'paid after a crash' => [null, ['pi_2' => 'succeeded'], 'pending', 200, 'processing'];
        yield 'second card after a decline' => ['pi_1', ['pi_2' => 'succeeded', 'pi_1' => 'requires_payment_method'], 'failed', 200, 'processing'];
        yield 'still open' => [null, ['pi_2' => 'requires_action'], 'failed', 503, 'failed'];
        yield 'declined' => [null, ['pi_2' => 'requires_payment_method'], 'failed', 200, 'failed'];
        yield 'paid and open' => [null, ['pi_3' => 'requires_action', 'pi_2' => 'succeeded'], 'pending', 200, 'processing'];
        yield 'two open' => [null, ['pi_3' => 'requires_action', 'pi_2' => 'requires_action'], 'pending', 503, 'pending'];
    }

    public function test_ends_a_lost_payment(): void
    {
        WC_Stripe_Order_Helper::$intent = null;
        $this->listed(['pi_2' => 'requires_action']);
        WC_Stripe_API::$answers['POST payment_intents/pi_2/cancel'] = (object) ['id' => 'pi_2', 'status' => 'canceled'];
        self::assertSame('cancelled', $this->call('cancel')->data['status']);
        self::assertSame('pi_2', WC_Stripe_Order_Helper::$intent);
    }

    /** The order names pi_1, whose dialog is open. A second request with the payment link of the order started more payments. */
    #[DataProvider('secondPayments')]
    public function test_looks_for_another_payment_before_it_cancels(string $action, string $order, array $others, bool $more, int $code, string $status): void
    {
        $this->listed(['pi_1' => 'requires_action', ...$others], $more);
        $this->stripe('canceled', 'POST payment_intents/pi_1/cancel');
        Fake::$orders[7]->update_status($order);
        self::assertSame($code, $this->call($action)->status);
        self::assertSame($status, Fake::$orders[7]->get_status());
    }

    public static function secondPayments(): iterable
    {
        yield 'paid' => ['cancel', 'pending', ['pi_2' => 'succeeded'], false, 200, 'processing'];
        yield 'reserved' => ['cancel', 'pending', ['pi_2' => 'requires_capture'], false, 200, 'on-hold'];
        yield 'paid, and the merchant cancelled the order' => ['confirm', 'cancelled', ['pi_2' => 'succeeded'], false, 200, 'processing'];
        yield 'paid, and the order is in the trash' => ['confirm', 'trash', ['pi_2' => 'succeeded'], false, 503, 'trash'];
        yield 'still open' => ['cancel', 'pending', ['pi_2' => 'requires_action'], false, 503, 'pending'];
        yield 'two still open' => ['cancel', 'pending', ['pi_3' => 'processing', 'pi_2' => 'requires_action'], false, 503, 'pending'];
        yield 'incomplete list' => ['cancel', 'pending', [], true, 503, 'pending'];
        yield 'declined' => ['cancel', 'pending', ['pi_2' => 'requires_payment_method'], false, 200, 'cancelled'];
    }

    public function test_the_next_cancellation_ends_another_open_payment(): void
    {
        $this->listed(['pi_1' => 'requires_action', 'pi_2' => 'requires_action']);
        $this->stripe('canceled', 'POST payment_intents/pi_1/cancel');
        self::assertSame(503, $this->call('cancel')->status);
        $this->listed(['pi_1' => 'canceled', 'pi_2' => 'requires_action']);
        WC_Stripe_API::$answers['POST payment_intents/pi_2/cancel'] = (object) ['id' => 'pi_2', 'status' => 'canceled'];
        self::assertSame('cancelled', $this->call('cancel')->data['status']);
    }

    public function test_does_not_trust_an_incomplete_list(): void
    {
        WC_Stripe_Order_Helper::$intent = null;
        $this->listed(['pi_9' => 'succeeded'], more: true, mark: 'another order');
        self::assertSame(503, $this->call('cancel')->status);
        self::assertCount(10, WC_Stripe_API::$requests);
        self::assertStringEndsWith('&starting_after=pi_9', WC_Stripe_API::$requests[1]);
        WC_Stripe_API::$answers['GET payment_intents'] = (object) ['error' => (object) []];
        self::assertSame(503, $this->call('cancel')->status);
        self::assertSame('pending', Fake::$orders[7]->get_status());
    }

    #[DataProvider('brokenAnswers')]
    public function test_waits_if_the_answer_of_stripe_got_lost(mixed $answer, string $method, string $url, int $code): void
    {
        claim_attempt(self::ID, 'started');
        attach_order(self::ID, 7);
        Fake::$orders[7]->update_meta_data('_tresen_attempt', self::ID);
        watch_stripe(self::ID);
        apply_filters('http_request_args', ['method' => $method], $url);
        $answer === null || do_action('http_api_debug', $answer, 'response', '', ['method' => $method], $url);
        finish_attempt(self::ID);
        WC_Stripe_Order_Helper::$intent = null;
        self::assertSame($code, $this->call('cancel')->status);
        $GLOBALS['wpdb']->query("UPDATE wp_options SET option_value = '" . (time() - 61) . "|doubtful|7'");
        self::assertSame(200, $this->call('confirm')->status);
    }

    public static function brokenAnswers(): iterable
    {
        $url = 'https://api.stripe.com/v1/payment_intents';
        yield 'the server stopped' => [null, 'POST', $url, 503];
        yield 'timeout' => [new WP_Error('http_request_failed'), 'POST', $url, 503];
        yield 'server error' => [['status' => 500, 'body' => '{}'], 'POST', $url, 503];
        yield 'empty' => [['status' => 200, 'body' => ''], 'POST', "{$url}/pi_1/confirm", 503];
        yield 'cut off' => [['status' => 200, 'body' => '{"id":'], 'POST', $url, 503];
        yield 'no payment in it' => [['status' => 200, 'body' => '{}'], 'POST', $url, 503];
        yield 'no status' => [['status' => 200, 'body' => '{"id":"pi_1"}'], 'POST', $url, 503];
        yield 'another object' => [['status' => 200, 'body' => '{"id":"cus_1","status":"active"}'], 'POST', $url, 503];
        yield 'an ID without a payment' => [['status' => 200, 'body' => '{"id":"pi_","status":"succeeded"}'], 'POST', $url, 503];
        yield 'an empty status' => [['status' => 200, 'body' => '{"id":"pi_1","status":""}'], 'POST', $url, 503];
        yield 'an unknown status' => [['status' => 200, 'body' => '{"id":"pi_1","status":"ok"}'], 'POST', $url, 503];
        yield 'a payment' => [['status' => 200, 'body' => '{"id":"pi_1","status":"requires_action"}'], 'POST', $url, 200];
        yield 'timeout of a proxy' => [['status' => 408, 'body' => '{}'], 'POST', $url, 503];
        yield 'an earlier request still runs' => [['status' => 409, 'body' => '{"error":{"code":"idempotency_key_in_use"}}'], 'POST', $url, 503];
        yield 'too many requests' => [['status' => 429, 'body' => '{"error":{"code":"lock_timeout"}}'], 'POST', $url, 503];
        yield 'an unusual refusal' => [['status' => 499, 'body' => '{}'], 'POST', $url, 503];
        yield 'refused' => [['status' => 400, 'body' => '{"error":{"code":"parameter_missing"}}'], 'POST', $url, 200];
        yield 'declined' => [['status' => 402, 'body' => '{}'], 'POST', $url, 200];
        yield 'only a question' => [new WP_Error('http_request_failed'), 'GET', $url, 200];
        yield 'another service' => [new WP_Error('http_request_failed'), 'POST', 'https://example.com/', 200];
    }

    #[DataProvider('laterAnswers')]
    public function test_a_later_answer_does_not_explain_a_lost_one(?WP_Error $lost, array $later): void
    {
        $url = 'https://api.stripe.com/v1/payment_intents';
        $post = ['method' => 'POST'];
        claim_attempt(self::ID, 'started');
        attach_order(self::ID, 7);
        Fake::$orders[7]->update_meta_data('_tresen_attempt', self::ID);
        watch_stripe(self::ID);
        apply_filters('http_request_args', $post, $url);
        $lost === null || do_action('http_api_debug', $lost, 'response', '', $post, $url);
        foreach ([1, 2] as $_) {
            apply_filters('http_request_args', $post, $url);
            do_action('http_api_debug', $later, 'response', '', $post, $url);
        }
        finish_attempt(self::ID);
        WC_Stripe_Order_Helper::$intent = null;
        self::assertSame(503, $this->call('cancel')->status);
        self::assertSame([], WC_Stripe_API::$requests);
    }

    public static function laterAnswers(): iterable
    {
        $refused = ['status' => 400, 'body' => '{"error":{"code":"parameter_missing"}}'];
        yield 'timeout, then a refusal' => [new WP_Error('http_request_failed'), $refused];
        yield 'timeout, then a payment' => [new WP_Error('http_request_failed'), ['status' => 200, 'body' => '{"id":"pi_1","status":"requires_payment_method"}']];
        yield 'nothing, then a refusal' => [null, $refused];
    }

    public function test_clear_answers_leave_no_doubt(): void
    {
        $url = 'https://api.stripe.com/v1/payment_intents';
        claim_attempt(self::ID, 'started');
        watch_stripe(self::ID);
        foreach ([1, 2] as $_) {
            apply_filters('http_request_args', ['method' => 'POST'], $url);
            self::assertSame('asking', read_attempt(self::ID)['state']);
            do_action('http_api_debug', ['status' => 400, 'body' => '{"error":{}}'], 'response', '', ['method' => 'POST'], $url);
            self::assertSame('started', read_attempt(self::ID)['state']);
        }
    }

    /** The gateway reports a charge before it changes the order. */
    private function charge(array $charge, string $total = '19.99', string $currency = 'EUR', string $attempt = self::ID): WC_Order
    {
        $order = new WC_Order(status: 'pending', total: $total, meta: ['_tresen_attempt' => $attempt], gateway: 'stripe', currency: $currency);
        watch_stripe(self::ID);
        do_action('wc_gateway_stripe_process_payment_charge', (object) $charge, $order);
        return $order;
    }

    #[DataProvider('rightMoney')]
    public function test_leaves_an_order_with_the_right_money_alone(array $charge, string $total, string $currency): void
    {
        $order = $this->charge($charge, $total, $currency);
        self::assertSame(['pending', []], [$order->get_status(), $order->notes]);
        self::assertSame(['pending'], apply_filters('woocommerce_valid_order_statuses_for_payment_complete', ['pending'], $order));
    }

    public static function rightMoney(): iterable
    {
        yield 'captured' => [['captured' => true, 'amount' => 1999, 'amount_captured' => 1999, 'currency' => 'eur'], '19.99', 'EUR'];
        yield 'reserved' => [['captured' => false, 'amount' => 1999, 'amount_captured' => 0, 'currency' => 'eur'], '19.99', 'EUR'];
        yield 'without the captured amount' => [['captured' => true, 'amount' => 1999, 'currency' => 'EUR'], '19.99', 'EUR'];
        yield 'no decimals' => [['captured' => true, 'amount' => 1999, 'amount_captured' => 1999, 'currency' => 'jpy'], '1999', 'JPY'];
        yield 'three decimals' => [['captured' => true, 'amount' => 19990, 'amount_captured' => 19990, 'currency' => 'kwd'], '19.994', 'KWD'];
    }

    #[DataProvider('otherMoney')]
    public function test_holds_an_order_with_other_money(array $charge, string $reported): void
    {
        $order = $this->charge($charge);
        self::assertSame('on-hold', $order->get_status());
        self::assertCount(1, $order->notes);
        self::assertStringContainsString($reported, $order->notes[0]);
        self::assertStringContainsString('19.99 EUR', $order->notes[0]);
        self::assertSame(!$charge['captured'], str_contains($order->notes[0], 'only reserved'));
    }

    public static function otherMoney(): iterable
    {
        yield 'lower' => [['captured' => true, 'amount' => 100, 'amount_captured' => 100, 'currency' => 'eur'], '1.00 EUR'];
        yield 'higher' => [['captured' => true, 'amount' => 999999, 'amount_captured' => 999999, 'currency' => 'eur'], '9999.99 EUR'];
        yield 'another currency' => [['captured' => true, 'amount' => 1999, 'amount_captured' => 1999, 'currency' => 'usd'], '19.99 USD'];
        yield 'reserved' => [['captured' => false, 'amount' => 100, 'amount_captured' => 0, 'currency' => 'eur'], '1.00 EUR'];
        yield 'captured in part' => [['captured' => true, 'amount' => 1999, 'amount_captured' => 500, 'currency' => 'eur'], '5.00 EUR'];
        yield 'no amount' => [['captured' => true, 'currency' => 'eur'], 'an unknown amount'];
        yield 'no currency' => [['captured' => true, 'amount' => 1999], 'an unknown amount'];
    }

    public function test_compares_only_the_order_of_this_attempt(): void
    {
        foreach (['', 'another-attempt'] as $attempt) {
            self::assertSame('pending', $this->charge(['captured' => true, 'amount' => 100, 'currency' => 'eur'], attempt: $attempt)->get_status());
        }
    }

    /** What a webhook and an approved review may do with this order. */
    private function allowed(WC_Order $order, bool $change = true): array
    {
        return [
            apply_filters('woocommerce_valid_order_statuses_for_payment_complete', ['on-hold', 'pending'], $order),
            apply_filters('wc_stripe_webhook_review_change_order_status', $change, $order),
        ];
    }

    public function test_only_the_merchant_accepts_other_money(): void
    {
        $order = $this->charge(['captured' => true, 'amount' => 100, 'currency' => 'eur']);
        self::assertSame([[], false], $this->allowed($order));
        // Another order that is on hold for its own reason stays as it is.
        $other = new WC_Order(id: 8, status: 'on-hold', gateway: 'stripe');
        self::assertSame([['on-hold', 'pending'], true], $this->allowed($other));
        self::assertSame([['on-hold', 'pending'], false], $this->allowed($other, false));
    }

    #[DataProvider('laterStatuses')]
    public function test_forgets_other_money_after_the_merchant_decided(string $status, bool $held): void
    {
        $order = $this->charge(['captured' => true, 'amount' => 100, 'currency' => 'eur']);
        $order->update_status($status);
        self::assertSame([['on-hold', 'pending'], true], $this->allowed($order));
        // Later, the same order goes on hold for another reason.
        $order->update_status('on-hold');
        self::assertSame($held ? [[], false] : [['on-hold', 'pending'], true], $this->allowed($order));
    }

    public static function laterStatuses(): iterable
    {
        yield 'opened for another payment' => ['pending', false];
        yield 'accepted' => ['processing', false];
        yield 'failed later' => ['failed', false];
        yield 'cancelled, then restored' => ['cancelled', true];
    }

    public function test_keeps_unpaid_orders_that_stripe_could_have_charged(): void
    {
        $expires = static fn(bool $cancel = true): bool => apply_filters('woocommerce_cancel_unpaid_order', $cancel, Fake::$orders[7]);
        WC_Stripe_Order_Helper::$intent = null;
        self::assertTrue($expires());
        self::assertFalse($expires(false));
        WC_Stripe_Order_Helper::$locked = true;
        self::assertFalse($expires());
        WC_Stripe_Order_Helper::$locked = false;
        $this->listed(['pi_2' => 'succeeded']);
        self::assertFalse($expires());
        self::assertSame('processing', Fake::$orders[7]->get_status());
        Fake::$orders[7] = new WC_Order(status: 'pending', gateway: 'bacs');
        self::assertTrue($expires());
    }

    #[DataProvider('otherGateways')]
    public function test_never_answers_for_an_online_gateway_that_it_does_not_know(string $gateway, string $status, bool $paid, int $code): void
    {
        foreach (['confirm', 'cancel'] as $action) {
            Fake::$orders[7] = new WC_Order(status: $status, gateway: $gateway, date_paid: $paid ? new DateTimeImmutable() : null);
            self::assertSame($code, $this->call($action)->status);
            self::assertSame($status, Fake::$orders[7]->get_status());
        }
        self::assertSame([], WC_Stripe_API::$requests);
    }

    public static function otherGateways(): iterable
    {
        foreach (['pending', 'failed', 'cancelled'] as $status) {
            yield "another provider, {$status}" => ['other_online', $status, false, 503];
            yield "another method of Stripe, {$status}" => ['stripe_klarna', $status, false, 503];
            foreach (['', 'bacs', 'cheque', 'cod'] as $gateway) {
                yield "offline \"{$gateway}\", {$status}" => [$gateway, $status, false, 200];
            }
        }
        yield 'another provider, paid' => ['other_online', 'processing', true, 200];
        yield 'another provider, on hold' => ['other_online', 'on-hold', false, 200];
        yield 'another provider, cancelled after the payment' => ['other_online', 'cancelled', true, 200];
    }

    public function test_woocommerce_still_cancels_unpaid_orders_of_other_gateways(): void
    {
        foreach ([[], ['_tresen_attempt' => self::ID]] as $meta) {
            $order = Fake::$orders[7] = new WC_Order(status: 'pending', gateway: 'other_online', meta: $meta);
            self::assertTrue(apply_filters('woocommerce_cancel_unpaid_order', true, $order));
            self::assertFalse(apply_filters('woocommerce_cancel_unpaid_order', false, $order));
        }
    }

    public function test_marks_payments_without_the_order_key(): void
    {
        $metadata = apply_filters('wc_stripe_intent_metadata', ['order_id' => 7], Fake::$orders[7]);
        self::assertSame(['order_id' => 7, 'tresen_order' => hash('sha256', 'wc_order_secret')], $metadata);
    }

    public function test_looks_again_after_it_has_the_lock(): void
    {
        WC_Stripe_Order_Helper::$webhook = 'processing';
        $this->stripe('succeeded');
        self::assertSame('processing', $this->call('confirm')->data['status']);
        self::assertSame([], WC_Stripe_API::$requests);
    }

    public function test_needs_a_free_open_order_with_a_payment(): void
    {
        $this->stripe('succeeded');
        WC_Stripe_Order_Helper::$locked = true;
        self::assertSame(503, $this->call('confirm')->status);
        self::assertSame(0, WC_Stripe_Order_Helper::$unlocked);
        WC_Stripe_Order_Helper::$locked = false;
        WC_Stripe_Order_Helper::$intent = '../customers';
        $this->call('confirm');
        $this->call('cancel');
        WC_Stripe_Order_Helper::$intent = 'pi_1';
        Fake::$orders[7] = new WC_Order(status: 'pending', gateway: 'bacs');
        $this->call('confirm');
        Fake::$orders[7] = new WC_Order(status: 'refunded', gateway: 'stripe');
        $this->call('confirm');
        self::assertSame([], WC_Stripe_API::$requests);
    }

    public function test_needs_the_order_key(): void
    {
        self::assertSame(404, $this->call('cancel', 'wrong')->status);
        self::assertSame([], WC_Stripe_API::$requests);
    }
}
