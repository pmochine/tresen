<?php

declare(strict_types=1);

namespace Tresen;

const MINIMUM_WOOCOMMERCE = '11.3.1';

/**
 * Reads TRESEN_ORIGINS and TRESEN_RETURN_URL from wp-config.php.
 * An invalid value turns off its feature and adds its name to the problems.
 * The texts for them come later, because WordPress cannot translate before the hook "init".
 *
 * @return array{origins: list<string>, return_url: ?string, problems: list<string>}
 */
function read_config(): array
{
    $origins = defined('TRESEN_ORIGINS') ? constant('TRESEN_ORIGINS') : null;
    $return_url = defined('TRESEN_RETURN_URL') ? constant('TRESEN_RETURN_URL') : null;
    $problems = [];

    if (!is_array($origins) || $origins === [] || array_filter($origins, is_origin(...)) !== $origins) {
        $problems[] = 'TRESEN_ORIGINS';
        $origins = [];
    }
    if (!is_return_url($return_url)) {
        $problems[] = 'TRESEN_RETURN_URL';
        $return_url = null;
    }

    return ['origins' => array_values($origins), 'return_url' => $return_url, 'problems' => $problems];
}

/** Accepts an origin only in the form that browsers send, because WordPress compares the exact text. */
function is_origin(mixed $value): bool
{
    if (!is_string($value)) {
        return false;
    }
    $parts = secure_url_parts($value);
    if ($parts === null) {
        return false;
    }
    $default_port = $parts['scheme'] === 'https' ? 443 : 80;
    if (str_ends_with($parts['host'], '.') || in_array($parts['port'] ?? null, [0, $default_port], true)) {
        return false;
    }
    $port = isset($parts['port']) ? ':' . $parts['port'] : '';
    return $value === strtolower($parts['scheme'] . '://' . $parts['host'] . $port);
}

function is_return_url(mixed $value): bool
{
    if (!is_string($value)) {
        return false;
    }
    $parts = secure_url_parts($value);
    return $parts !== null && !str_contains($value, '#');
}

/**
 * Allows HTTP for local development only.
 *
 * @return array<string, int|string>|null
 */
function secure_url_parts(string $url): ?array
{
    $parts = filter_var($url, FILTER_VALIDATE_URL) === false ? false : parse_url($url);
    if ($parts === false || !isset($parts['scheme'], $parts['host']) || isset($parts['user']) || isset($parts['pass'])) {
        return null;
    }
    $local = in_array($parts['host'], ['localhost', '127.0.0.1', '[::1]'], true);
    return $parts['scheme'] === 'https' || ($parts['scheme'] === 'http' && $local) ? $parts : null;
}

/** @param list<string> $problems */
function register_diagnostics(array $problems): void
{
    add_action('admin_notices', static function () use ($problems): void {
        if (!current_user_can('manage_options')) {
            return;
        }
        $version = woocommerce_version();
        if ($version === null || version_compare($version, MINIMUM_WOOCOMMERCE, '<')) {
            /* translators: %s: version number */
            $problems[] = sprintf(__('Tresen needs WooCommerce %s or newer. The checkout stays closed until you install it.', 'tresen'), MINIMUM_WOOCOMMERCE);
        }
        foreach ($problems as $problem) {
            printf('<div class="notice notice-error"><p>Tresen: %s</p></div>', esc_html(problem_text($problem)));
        }
    });
}

function problem_text(string $problem): string
{
    return match ($problem) {
        'TRESEN_ORIGINS' => __('TRESEN_ORIGINS must be an array of exact origins, for example [\'https://shop.example\']. Your shop cannot start a cart and customers stay on the WordPress page after a payment until you correct it.', 'tresen'),
        'TRESEN_RETURN_URL' => __('TRESEN_RETURN_URL must be a full HTTPS address without a fragment, for example \'https://shop.example/checkout/complete\'. Customers stay on the WordPress page after a payment until you correct it.', 'tresen'),
        default => $problem,
    };
}

/** WooCommerce loads after this file, so call this only inside a hook. */
function woocommerce_version(): ?string
{
    return defined('WC_VERSION') ? (string) constant('WC_VERSION') : null;
}
