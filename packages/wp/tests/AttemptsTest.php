<?php

declare(strict_types=1);

use Automattic\WooCommerce\StoreApi\Exceptions\RouteException;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;
use PHPUnit\Framework\TestCase;

use function Tresen\attempt_response;
use function Tresen\claim_attempt;
use function Tresen\delete_old_attempts;
use function Tresen\finish_attempt;
use function Tresen\is_attempt_running;
use function Tresen\read_attempt;
use function Tresen\register_attempts;

#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class AttemptsTest extends TestCase
{
    private const string ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

    protected function setUp(): void
    {
        define('WC_VERSION', '11.4.1');
        Fake::reset();
        $GLOBALS['wpdb'] = new FakeDatabase();
        register_attempts();
    }

    private function checkout(): WP_REST_Request
    {
        return new WP_REST_Request(['tresen_attempt' => self::ID]);
    }

    private function before(WP_REST_Request $request): mixed
    {
        return apply_filters('rest_request_before_callbacks', null, [], $request);
    }

    private function ask(): array
    {
        return attempt_response(new WP_REST_Request(['id' => self::ID]))->data;
    }

    private function age(int $seconds, int $order = 0): void
    {
        $value = (time() - $seconds) . "|started|{$order}";
        $GLOBALS['wpdb']->query("UPDATE wp_options SET option_value = '{$value}'");
    }

    public function test_reports_the_life_of_a_request(): void
    {
        $order = new WC_Order();
        Fake::$orders[7] = $order;
        self::assertNull($this->before($this->checkout()));
        self::assertSame(['state' => 'started', 'order' => null], $this->ask());

        do_action('woocommerce_store_api_checkout_update_order_from_request', $order, $this->checkout());
        do_action('woocommerce_store_api_checkout_order_processed', $order);
        self::assertSame(['state' => 'started', 'order' => ['id' => 7, 'key' => 'wc_order_secret']], $this->ask());

        finish_attempt(self::ID);
        self::assertSame('finished', $this->ask()['state']);
    }

    public function test_refuses_a_repetition(): void
    {
        $this->before($this->checkout());
        $refused = $this->before($this->checkout());
        self::assertSame('tresen_attempt_closed', $refused->get_error_code());
        self::assertSame(409, $refused->data['status']);
        self::assertSame('started', $this->ask()['state']);
    }

    public function test_refuses_a_request_that_arrives_after_the_question(): void
    {
        self::assertSame(['state' => 'closed', 'order' => null], $this->ask());
        self::assertSame('tresen_attempt_closed', $this->before($this->checkout())->get_error_code());
    }

    public function test_closes_a_silent_request_and_then_stops_it_before_the_payment(): void
    {
        $this->before($this->checkout());
        $this->age(60);
        self::assertSame('started', $this->ask()['state']);
        $this->age(121);
        self::assertSame('closed', $this->ask()['state']);

        $this->expectException(RouteException::class);
        do_action('woocommerce_store_api_checkout_order_processed', new WC_Order(meta: ['_tresen_attempt' => self::ID]));
    }

    public function test_never_closes_a_request_with_an_order(): void
    {
        Fake::$orders[7] = new WC_Order();
        $this->before($this->checkout());
        $this->age(9999, 7);
        self::assertSame('started', $this->ask()['state']);
        self::assertSame(7, $this->ask()['order']['id']);
    }

    public function test_never_reports_a_lost_order_as_no_order(): void
    {
        $this->before($this->checkout());
        $this->age(0, 7);
        finish_attempt(self::ID);
        self::assertSame(['state' => 'missing', 'order' => null], $this->ask());
    }

    public function test_knows_when_a_payment_request_is_dead(): void
    {
        self::assertFalse(is_attempt_running(self::ID));
        $this->before($this->checkout());
        $this->age(590, 7);
        self::assertTrue(is_attempt_running(self::ID));
        $this->age(610, 7);
        self::assertFalse(is_attempt_running(self::ID));
    }

    public function test_refuses_an_invalid_id_instead_of_an_unregistered_order(): void
    {
        foreach (['short', ['x'], str_repeat('a', 31), str_repeat('a', 40) . '_'] as $id) {
            self::assertSame('tresen_attempt_invalid', $this->before(new WP_REST_Request(['tresen_attempt' => $id]))->get_error_code());
        }
    }

    public function test_forgets_the_attempt_of_a_reused_draft(): void
    {
        $order = new WC_Order(meta: ['_tresen_attempt' => self::ID]);
        do_action('woocommerce_store_api_checkout_update_order_from_request', $order, new WP_REST_Request([]));
        self::assertSame('', $order->get_meta('_tresen_attempt'));
    }

    #[DataProvider('otherRequests')]
    public function test_ignores_other_requests(WP_REST_Request $request): void
    {
        self::assertNull($this->before($request));
        self::assertNull(read_attempt(self::ID));
    }

    public static function otherRequests(): iterable
    {
        $body = ['tresen_attempt' => self::ID];
        yield 'no ID' => [new WP_REST_Request([])];
        yield 'reading' => [new WP_REST_Request($body, method: 'GET')];
        yield 'another route' => [new WP_REST_Request($body, route: '/wc/store/v1/cart')];
    }

    #[DataProvider('checkoutRoutes')]
    public function test_knows_every_address_of_the_checkout(string $route): void
    {
        $this->before(new WP_REST_Request(['tresen_attempt' => self::ID], route: $route));
        self::assertSame('started', read_attempt(self::ID)['state']);
    }

    public static function checkoutRoutes(): iterable
    {
        yield ['/wc/store/checkout'];
        yield ['/wc/store/v1/checkout'];
        yield ['/wc/store/v1/checkout/'];
        yield ['/WC/store/v1/Checkout'];
    }

    public function test_rejects_an_invalid_question(): void
    {
        foreach ([null, [], ['id' => 'short'], ['id' => [self::ID]], ['id' => self::ID . "\n"]] as $body) {
            self::assertSame(400, attempt_response(new WP_REST_Request($body))->status);
        }
    }

    public function test_never_forgets_an_order(): void
    {
        Fake::$orders[7] = new WC_Order();
        $this->before($this->checkout());
        $this->age(400 * 86400, 7);
        delete_old_attempts();
        self::assertSame(7, $this->ask()['order']['id'] ?? null);
        // Without the entry, the shop would hear that nobody placed the deleted order.
        Fake::$orders = [];
        delete_old_attempts();
        self::assertSame('missing', $this->ask()['state']);
    }

    public function test_deletes_only_old_attempts_without_an_order(): void
    {
        foreach ([[31, 7, true], [2, 7, true], [2, 0, false], [0, 0, true]] as [$days, $order, $kept]) {
            claim_attempt(self::ID, 'started');
            $this->age($days * 86400, $order);
            delete_old_attempts();
            self::assertSame($kept, read_attempt(self::ID) !== null);
            $GLOBALS['wpdb']->query('DELETE FROM wp_options');
        }
    }
}
