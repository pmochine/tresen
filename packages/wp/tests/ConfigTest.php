<?php

declare(strict_types=1);

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunInSeparateProcess;
use PHPUnit\Framework\TestCase;

use function Tresen\is_origin;
use function Tresen\is_return_url;
use function Tresen\read_config;
use function Tresen\register_cors;
use function Tresen\register_diagnostics;

final class ConfigTest extends TestCase
{
    protected function setUp(): void
    {
        Fake::reset();
    }

    /** @return iterable<array{mixed, bool}> */
    public static function origins(): iterable
    {
        yield ['https://shop.example', true];
        yield ['https://shop.example:8443', true];
        yield ['http://localhost:3000', true];
        yield ['https://Shop.example', false];
        yield ['HTTPS://shop.example', false];
        yield ['https://shop.example:443', false];
        yield ['http://localhost:80', false];
        yield ['https://shop.example:0', false];
        yield ['https://shop.example.', false];
        yield ['http://shop.example', false];
        yield ['https://shop.example/', false];
        yield ['https://shop.example/path', false];
        yield ['https://shop.example?x=1', false];
        yield ['https://user@shop.example', false];
        yield ['https://*.shop.example', false];
        yield ['*', false];
        yield ['null', false];
        yield ['', false];
        yield [null, false];
    }

    #[DataProvider('origins')]
    public function test_accepts_exact_origins_only(mixed $value, bool $expected): void
    {
        self::assertSame($expected, is_origin($value));
    }

    /** @return iterable<array{mixed, bool}> */
    public static function returnUrls(): iterable
    {
        yield ['https://shop.example/checkout/complete', true];
        yield ['https://shop.example/complete?lang=de', true];
        yield ['http://localhost:3000/complete', true];
        yield ['http://shop.example/complete', false];
        yield ['https://shop.example/complete#top', false];
        yield ['https://user:pass@shop.example/', false];
        yield ['javascript:alert(1)', false];
        yield ['/checkout/complete', false];
        yield [null, false];
    }

    #[DataProvider('returnUrls')]
    public function test_accepts_secure_return_urls_only(mixed $value, bool $expected): void
    {
        self::assertSame($expected, is_return_url($value));
    }

    #[RunInSeparateProcess]
    #[PreserveGlobalState(false)]
    public function test_one_wrong_value_turns_off_only_its_own_feature(): void
    {
        define('TRESEN_ORIGINS', ['https://shop.example', 'shop.example']);
        define('TRESEN_RETURN_URL', 'https://shop.example/done');
        $config = read_config();
        self::assertSame([], $config['origins']);
        self::assertSame('https://shop.example/done', $config['return_url']);
        self::assertCount(1, $config['problems']);
        self::assertStringContainsString('TRESEN_ORIGINS', $config['problems'][0]);
    }

    #[RunInSeparateProcess]
    #[PreserveGlobalState(false)]
    public function test_reports_an_empty_list(): void
    {
        define('TRESEN_ORIGINS', []);
        self::assertStringContainsString('TRESEN_ORIGINS', read_config()['problems'][0]);
    }

    /** @return iterable<array{string, bool}> */
    public static function versions(): iterable
    {
        yield ['11.3.0', true];
        yield ['11.3.1', false];
        yield ['11.4.1', false];
    }

    #[DataProvider('versions')]
    #[RunInSeparateProcess]
    #[PreserveGlobalState(false)]
    public function test_warns_only_about_an_old_woocommerce(string $version, bool $warns): void
    {
        define('WC_VERSION', $version);
        register_diagnostics([]);
        ob_start();
        do_action('admin_notices');
        self::assertSame($warns, ob_get_clean() !== '');
    }

    public function test_reports_missing_values(): void
    {
        $config = read_config();
        self::assertSame([], $config['origins']);
        self::assertNull($config['return_url']);
        self::assertCount(2, $config['problems']);
    }

    public function test_adds_origins_and_keeps_existing_ones(): void
    {
        register_cors(['https://shop.example']);
        self::assertSame(
            ['https://wp.example', 'https://shop.example'],
            apply_filters('allowed_http_origins', ['https://wp.example']),
        );
    }

    public function test_shows_problems_to_administrators_only(): void
    {
        register_diagnostics(['Wrong <value>']);
        ob_start();
        do_action('admin_notices');
        $notice = (string) ob_get_clean();
        self::assertStringContainsString('Wrong &lt;value&gt;', $notice);
        self::assertStringContainsString('WooCommerce 11.3.1', $notice);

        Fake::$admin = false;
        ob_start();
        do_action('admin_notices');
        self::assertSame('', ob_get_clean());
    }
}
