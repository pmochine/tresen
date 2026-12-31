<?php

declare(strict_types=1);

use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunInSeparateProcess;
use PHPUnit\Framework\TestCase;

use function Tresen\status_page;

final class AdminTest extends TestCase
{
    public function test_names_everything_that_is_missing(): void
    {
        Fake::reset();
        $page = status_page(['origins' => [], 'return_url' => null, 'problems' => []]);
        self::assertSame(3, substr_count($page, '✗ '));
        self::assertStringContainsString('WooCommerce</th><td>✗ not active', $page);
        self::assertStringNotContainsString('is ready', $page);
    }

    #[RunInSeparateProcess]
    #[PreserveGlobalState(false)]
    public function test_says_that_the_shop_is_ready(): void
    {
        define('WC_VERSION', '11.4.1');
        $page = status_page(['origins' => ['https://shop.example'], 'return_url' => 'https://shop.example/done', 'problems' => []]);
        self::assertStringContainsString('is ready', $page);
        self::assertStringNotContainsString('✗', $page);
        self::assertStringContainsString('none yet', $page);
    }
}
