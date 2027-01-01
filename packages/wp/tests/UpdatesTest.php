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
            'version' => '9.1.0',
            'requires_php' => '8.4',
            'notes' => '- Fixed: <b>one</b>',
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
        self::assertSame('8.4', $update['requires_php']);
        self::assertSame('https://github.com/pmochine/tresen/releases/latest/download/update.json', Fake::$asked[0][0]);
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
        yield 'no file' => [[], 404];
        yield 'other version' => [['version' => 'latest'], 200];
        yield 'address as version' => [['version' => '9.1.0/../../evil'], 200];
        yield 'no version' => [['version' => null], 200];
        yield 'no PHP version' => [['requires_php' => null], 200];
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
