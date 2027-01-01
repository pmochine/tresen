<?php

declare(strict_types=1);

namespace Tresen;

const REPOSITORY = 'pmochine/tresen';

/**
 * Shows new releases on the plugin page of WordPress.
 * WordPress calls the first filter only when it looks for updates, about twice a day.
 * The name of the filter contains the host of the "Update URI" header.
 */
function register_updates(): void
{
    add_filter('update_plugins_github.com', static function (mixed $update, array $plugin): mixed {
        return ($plugin['UpdateURI'] ?? '') === 'https://github.com/' . REPOSITORY ? latest_release() ?? $update : $update;
    }, 10, 2);
    // Without this, "View details" searches wordpress.org and shows an error.
    add_filter('plugins_api', static function (mixed $result, string $action, object $request): mixed {
        if ($action !== 'plugin_information' || ($request->slug ?? '') !== 'tresen') {
            return $result;
        }
        $release = latest_release();
        return $release === null ? $result : (object) [
            'name' => 'Tresen',
            'slug' => 'tresen',
            'version' => $release['version'],
            'homepage' => 'https://github.com/' . REPOSITORY,
            'download_link' => $release['package'],
            'requires_php' => $release['requires_php'],
            'sections' => ['changelog' => '<pre style="white-space: pre-wrap">' . esc_html($release['notes']) . '</pre>'],
        ];
    }, 10, 3);
}

/**
 * Reads update.json, which the release workflow adds to every release.
 * The API of GitHub allows only 60 requests per hour and IP address, and shops on shared hosting share that address.
 * Returns null if GitHub does not answer or the file is not usable, so WordPress shows no update.
 *
 * @return array{slug: string, version: string, url: string, package: string, requires_php: string, notes: string}|null
 */
function latest_release(): ?array
{
    $page = 'https://github.com/' . REPOSITORY . '/releases';
    $response = wp_remote_get("{$page}/latest/download/update.json", [
        'timeout' => 5,
        // By default, WordPress sends the address of the site.
        'user-agent' => 'Tresen/' . PLUGIN_VERSION,
    ]);
    if (is_wp_error($response) || wp_remote_retrieve_response_code($response) !== 200) {
        return null;
    }
    $release = json_decode(wp_remote_retrieve_body($response), true);
    $version = is_array($release) ? $release['version'] ?? null : null;
    $php = is_array($release) ? $release['requires_php'] ?? null : null;
    if (!is_string($version) || preg_match('/^\d+\.\d+\.\d+$/D', $version) !== 1
        || !is_string($php) || preg_match('/^\d+\.\d+$/D', $php) !== 1) {
        return null;
    }
    return [
        'slug' => 'tresen',
        'version' => $version,
        'url' => "{$page}/tag/v{$version}",
        'package' => "{$page}/download/v{$version}/tresen-{$version}.zip",
        'requires_php' => $php,
        'notes' => is_string($release['notes'] ?? null) ? $release['notes'] : '',
    ];
}
