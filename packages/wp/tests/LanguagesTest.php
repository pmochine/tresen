<?php

declare(strict_types=1);

use PHPUnit\Framework\TestCase;

final class LanguagesTest extends TestCase
{
    public function test_german_has_every_text_and_no_old_one(): void
    {
        $root = dirname(__DIR__);
        $plugin = (string) file_get_contents("$root/tresen.php");
        self::assertSame(1, preg_match('/^ \* Description: (.+)$/m', $plugin, $description));
        $texts = [$description[1]];
        foreach (["$root/tresen.php", ...glob("$root/includes/*.php")] as $file) {
            preg_match_all("/\\b(?:esc_html)?__\\('((?:[^'\\\\]|\\\\.)*)', 'tresen'\\)/", (string) file_get_contents($file), $found);
            array_push($texts, ...array_map(stripslashes(...), $found[1]));
        }
        $german = (require "$root/languages/tresen-de_DE.l10n.php")['messages'];
        self::assertEqualsCanonicalizing(array_values(array_unique($texts)), array_keys($german));
        foreach ($german as $english => $translation) {
            self::assertSame(self::placeholders($english), self::placeholders($translation), $english);
        }
    }

    /** @return list<string> */
    private static function placeholders(string $text): array
    {
        preg_match_all('/%(?:\d\$)?s/', $text, $found);
        sort($found[0]);
        return $found[0];
    }
}
