<?php

declare(strict_types=1);

use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunInSeparateProcess;
use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;
use PHPUnit\Framework\Attributes\TestWith;
use PHPUnit\Framework\TestCase;

use const Tresen\PLUGIN_VERSION;
use function Tresen\claim_attempt;
use function Tresen\register_status;

#[RunTestsInSeparateProcesses]
#[PreserveGlobalState(false)]
final class StatusTest extends TestCase
{
    protected function setUp(): void
    {
        Fake::reset();
        register_status();
        do_action('rest_api_init');
    }

    private function order(mixed $body): WP_REST_Response
    {
        return Fake::$routes['tresen/v1/order']['callback'](new WP_REST_Request($body));
    }

    /** A free order has no gateway. */
    #[TestWith(['bacs'])]
    #[TestWith([''])]
    public function test_hides_an_unpaid_order_while_its_checkout_request_runs(string $gateway): void
    {
        define('WC_VERSION', '11.4.1');
        $GLOBALS['wpdb'] = new FakeDatabase();
        $id = '0f8fad5b-d9cb-469f-a165-70867728950e';
        Fake::$orders[7] = new WC_Order(status: 'pending', gateway: $gateway, meta: ['_tresen_attempt' => $id]);
        claim_attempt($id, 'started');
        $body = ['id' => 7, 'key' => 'wc_order_secret'];
        self::assertSame(503, $this->order($body)->status);
        // The server killed the request long ago.
        $GLOBALS['wpdb']->query("UPDATE wp_options SET option_value = '1|started|7'");
        self::assertSame(200, $this->order($body)->status);
    }

    public function test_reports_a_missing_woocommerce(): void
    {
        self::assertSame(503, Fake::$routes['tresen/v1/version']['callback']()->status);
        self::assertSame(503, $this->order(['id' => 7, 'key' => 'x'])->status);
    }

    public function test_reports_the_installed_version(): void
    {
        define('WC_VERSION', '11.4.1');
        $response = Fake::$routes['tresen/v1/version']['callback']();
        self::assertSame(['woocommerce' => '11.4.1', 'protocol' => 1, 'plugin' => PLUGIN_VERSION], $response->data);
        self::assertSame('no-store', $response->headers['Cache-Control']);
    }

    public function test_plugin_header_and_packages_share_one_version(): void
    {
        $packages = dirname(__DIR__, 2);
        $plugin = file_get_contents("$packages/wp/tresen.php");
        self::assertSame(1, preg_match('/^ \* Version: (\S+)$/m', $plugin, $header));
        self::assertSame(PLUGIN_VERSION, $header[1]);
        foreach (['core', 'nuxt', 'wp'] as $name) {
            $manifest = json_decode(file_get_contents("$packages/$name/package.json"), true, flags: JSON_THROW_ON_ERROR);
            self::assertSame(PLUGIN_VERSION, $manifest['version'], $name);
        }
    }

    public function test_describes_an_order_without_personal_data(): void
    {
        define('WC_VERSION', '11.4.1');
        Fake::$orders[7] = new WC_Order(date_paid: new DateTimeImmutable());
        $response = $this->order(['id' => 7, 'key' => 'wc_order_secret']);
        self::assertSame(200, $response->status);
        self::assertSame('no-store', $response->headers['Cache-Control']);
        self::assertEquals([
            'id' => 7,
            'status' => 'processing',
            'gateway' => 'bacs',
            'needs_payment' => false,
            'has_payment_date' => true,
            'totals' => ['total_price' => '1999', 'currency_code' => 'EUR', 'currency_minor_unit' => 2],
            'extra' => (object) [],
        ], $response->data);
    }

    public function test_reports_cancellation_only_for_an_unpaid_order_in_the_trash(): void
    {
        define('WC_VERSION', '11.4.1');
        $order = Fake::$orders[7] = new WC_Order(status: 'trash');
        $ref = ['id' => $order->get_id(), 'key' => $order->get_order_key()];
        self::assertSame('cancelled', $this->order($ref)->data['status']);
        self::assertSame('trash', $order->get_status());
        Fake::$orders[7] = new WC_Order(status: 'trash', date_paid: new DateTimeImmutable());
        self::assertSame(503, $this->order($ref)->status);
        Fake::$orders[7] = new WC_Order(status: 'trash', gateway: 'other');
        self::assertSame(503, $this->order($ref)->status);
    }

    public function test_answers_every_wrong_reference_alike(): void
    {
        define('WC_VERSION', '11.4.1');
        Fake::$orders[7] = new WC_Order();
        Fake::$orders[8] = new WC_Order(id: 8, key: '');
        Fake::$orders[9] = new WC_Order_Refund();
        $expected = $this->order(['id' => 999, 'key' => 'wc_order_secret']);
        self::assertSame(404, $expected->status);
        self::assertSame('no-store', $expected->headers['Cache-Control']);
        self::assertSame('POST', Fake::$routes['tresen/v1/order']['methods']);
        foreach ([
            ['id' => 7, 'key' => 'wrong'], ['id' => 7, 'key' => ''], ['id' => 7], ['id' => 7, 'key' => ['wc_order_secret']],
            ['id' => '7', 'key' => 'wc_order_secret'], ['id' => 8, 'key' => ''], ['id' => 9, 'key' => 'x'], ['id' => -7, 'key' => 'x'], [], null,
        ] as $body) {
            self::assertEquals($expected, $this->order($body));
        }
    }

    public function test_keeps_currency_precision(): void
    {
        define('WC_VERSION', '11.4.1');
        foreach ([[0, '1999', '1999'], [2, '10', '1000'], [2, '0.29', '29'], [3, '19.995', '19995'], [2, '19.995', '2000'], [2, '0', '0'], [2, '45035996273704.97', '4503599627370497']] as [$decimals, $total, $expected]) {
            Fake::$decimals = $decimals;
            Fake::$orders[7] = new WC_Order(total: $total);
            $totals = $this->order(['id' => 7, 'key' => 'wc_order_secret'])->data['totals'];
            self::assertSame([$expected, $decimals], [$totals['total_price'], $totals['currency_minor_unit']]);
        }
    }

    public function test_a_shop_can_add_fields_but_not_replace_any(): void
    {
        define('WC_VERSION', '11.4.1');
        Fake::$orders[7] = new WC_Order();
        add_filter('tresen_order_status', static fn(array $extra, WC_Order $order): array => [...$extra, 'status' => 'fake', 'number' => $order->get_id()]);
        $data = $this->order(['id' => 7, 'key' => 'wc_order_secret'])->data;
        self::assertSame('processing', $data['status']);
        self::assertEquals((object) ['status' => 'fake', 'number' => 7], $data['extra']);
    }

    public function test_ignores_a_filter_without_an_array(): void
    {
        define('WC_VERSION', '11.4.1');
        Fake::$orders[7] = new WC_Order();
        add_filter('tresen_order_status', static fn(): ?array => null);
        self::assertEquals((object) [], $this->order(['id' => 7, 'key' => 'wc_order_secret'])->data['extra']);
    }
}
