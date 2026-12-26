<?php

declare(strict_types=1);

$manifest = json_decode(file_get_contents(__DIR__ . '/package.json'), true, flags: JSON_THROW_ON_ERROR);
$directory = dirname(__DIR__, 2) . '/dist';
if (!is_dir($directory) && !mkdir($directory)) {
    throw new RuntimeException('Cannot create dist.');
}
$name = "tresen-{$manifest['version']}.zip";
$pluginFiles = [
    'attempts.php', 'config.php', 'cors.php', 'payments.php', 'paypal.php', 'returns.php', 'status.php', 'stripe.php',
];
$actual = array_values(array_diff(scandir(__DIR__ . '/tresen'), ['.', '..']));
if ($actual !== $pluginFiles) {
    throw new RuntimeException('Unexpected plugin contents: ' . implode(', ', $actual));
}
$expected = ['tresen.php', 'tresen/LICENSE'];
foreach ($pluginFiles as $file) {
    $expected[] = "tresen/$file";
}

$temp = tempnam($directory, 'tresen-');
try {
    $zip = new ZipArchive();
    if ($zip->open($temp, ZipArchive::OVERWRITE) !== true) {
        throw new RuntimeException('Cannot create ZIP.');
    }
    foreach ($expected as $entry) {
        $source = $entry === 'tresen/LICENSE' ? 'LICENSE' : $entry;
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
