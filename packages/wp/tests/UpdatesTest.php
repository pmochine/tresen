<?php

declare(strict_types=1);

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

use function Tresen\register_updates;

final class UpdatesTest extends TestCase
{
    private const ZIP = 'https://github.com/pmochine/tresen/releases/download/v9.1.0/tresen-9.1.0.zip';

    protected function setUp(): void
    {
        Fake::reset();
        register_updates();
    }

    /** @param array<string, mixed> $changes */
    private static function release(array $changes = [], int $status = 200): void
    {
        Fake::$answer = ['status' => $status, 'body' => (string) json_encode([
            'tag_name' => 'v9.1.0',
            'body' => '- Fixed: <b>one</b>',
            'assets' => [['browser_download_url' => self::ZIP]],
            ...$changes,
        ])];
    }

    private static function update(string $uri = 'https://github.com/pmochine/tresen'): mixed
    {
        return apply_filters('update_plugins_github.com', false, ['UpdateURI' => $uri]);
    }

    public function test_offers_the_zip_of_the_release(): void
    {
        self::release();
        $update = self::update();
        self::assertSame('9.1.0', $update['version']);
        self::assertSame(self::ZIP, $update['package']);
        self::assertStringNotContainsString('http', Fake::$asked[0][1]['user-agent']);
    }

    public function test_leaves_other_plugins_on_github_alone(): void
    {
        self::release();
        self::assertFalse(self::update('https://github.com/other/plugin'));
        self::assertSame([], Fake::$asked);
    }

    /** @return iterable<string, array{array<string, mixed>, int}> */
    public static function unusable(): iterable
    {
        yield 'rate limit' => [[], 403];
        yield 'no ZIP' => [['assets' => []], 200];
        yield 'ZIP from another place' => [['assets' => [['browser_download_url' => 'https://evil.example/tresen-9.1.0.zip']]], 200];
        yield 'other tag' => [['tag_name' => 'latest'], 200];
        yield 'no tag' => [['tag_name' => null], 200];
    }

    /** @param array<string, mixed> $changes */
    #[DataProvider('unusable')]
    public function test_offers_nothing_without_a_usable_release(array $changes, int $status): void
    {
        self::release($changes, $status);
        self::assertFalse(self::update());
    }

    public function test_offers_nothing_if_github_does_not_answer(): void
    {
        Fake::$answer = new WP_Error('http_request_failed');
        self::assertFalse(self::update());
    }

    public function test_shows_the_release_notes_as_text(): void
    {
        self::release();
        $details = apply_filters('plugins_api', false, 'plugin_information', (object) ['slug' => 'tresen']);
        self::assertStringContainsString('&lt;b&gt;one', $details->sections['changelog']);
        self::assertFalse(apply_filters('plugins_api', false, 'plugin_information', (object) ['slug' => 'other']));
    }
}
