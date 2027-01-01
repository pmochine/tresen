<?php

declare(strict_types=1);

$manifest = json_decode(file_get_contents(__DIR__ . '/package.json'), true, flags: JSON_THROW_ON_ERROR);
$directory = dirname(__DIR__, 2) . '/dist';
if (!is_dir($directory) && !mkdir($directory)) {
    throw new RuntimeException('Cannot create dist.');
}
$name = "tresen-{$manifest['version']}.zip";
$pluginFiles = [
    'admin.php', 'attempts.php', 'config.php', 'cors.php', 'payments.php', 'paypal.php', 'returns.php', 'status.php', 'stripe.php', 'updates.php',
];
$actual = array_values(array_diff(scandir(__DIR__ . '/includes'), ['.', '..']));
if ($actual !== $pluginFiles) {
    throw new RuntimeException('Unexpected plugin contents: ' . implode(', ', $actual));
}
$languages = ['de_DE.l10n.php', 'de_DE_formal.l10n.php'];
$actual = array_values(array_diff(scandir(__DIR__ . '/languages'), ['.', '..']));
if ($actual !== array_map(static fn(string $file): string => "tresen-$file", $languages)) {
    throw new RuntimeException('Unexpected translations: ' . implode(', ', $actual));
}
// WordPress installs a ZIP only if everything is in one directory.
$expected = ['tresen/tresen.php', 'tresen/LICENSE'];
foreach ($pluginFiles as $file) {
    $expected[] = "tresen/includes/$file";
}
foreach ($languages as $file) {
    $expected[] = "tresen/languages/tresen-$file";
}

$temp = tempnam($directory, 'tresen-');
try {
    $zip = new ZipArchive();
    if ($zip->open($temp, ZipArchive::OVERWRITE) !== true) {
        throw new RuntimeException('Cannot create ZIP.');
    }
    foreach ($expected as $entry) {
        $source = substr($entry, strlen('tresen/'));
        $path = __DIR__ . '/' . $source;
        if (!is_file($path) || is_link($path) || !$zip->addFile($path, $entry)) {
            throw new RuntimeException("Unexpected or invalid file: $source");
        }
    }
    if (!$zip->close() || $zip->open($temp, ZipArchive::CHECKCONS) !== true) {
        throw new RuntimeException('Cannot read the finished ZIP.');
    }
    $entries = [];
    for ($i = 0; $i < $zip->numFiles; $i++) {
        $entries[] = $zip->getNameIndex($i);
    }
    $zip->close();
    if ($entries !== $expected) {
        throw new RuntimeException('Unexpected ZIP contents: ' . implode(', ', $entries));
    }
    if (!rename($temp, "$directory/$name")) {
        throw new RuntimeException('Cannot save ZIP.');
    }
    echo 'SHA-256: ' . hash_file('sha256', "$directory/$name") . "  dist/$name\n";
} finally {
    if (file_exists($temp)) {
        unlink($temp);
    }
}
