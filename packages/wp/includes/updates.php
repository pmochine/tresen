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
 * Returns null if GitHub does not answer or the release has no plugin, so WordPress shows no update.
 *
 * @return array{slug: string, version: string, url: string, package: string, requires_php: string, notes: string}|null
 */
function latest_release(): ?array
{
    $response = wp_remote_get('https://api.github.com/repos/' . REPOSITORY . '/releases/latest', [
        'timeout' => 5,
        'headers' => ['Accept' => 'application/vnd.github+json'],
        // By default, WordPress sends the address of the site.
        'user-agent' => 'Tresen/' . PLUGIN_VERSION,
    ]);
    if (is_wp_error($response) || wp_remote_retrieve_response_code($response) !== 200) {
        return null;
    }
    $release = json_decode(wp_remote_retrieve_body($response), true);
    $tag = is_array($release) ? $release['tag_name'] ?? null : null;
    if (!is_string($tag) || preg_match('/^v(\d+\.\d+\.\d+)$/D', $tag, $parts) !== 1) {
        return null;
    }
    $version = $parts[1];
    $page = 'https://github.com/' . REPOSITORY . '/releases';
    $package = "{$page}/download/{$tag}/tresen-{$version}.zip";
    if (!in_array($package, array_column($release['assets'] ?? [], 'browser_download_url'), true)) {
        return null;
    }
    return [
        'slug' => 'tresen',
        'version' => $version,
        'url' => "{$page}/tag/{$tag}",
        'package' => $package,
        'requires_php' => '8.2',
        'notes' => is_string($release['body'] ?? null) ? $release['body'] : '',
    ];
}
