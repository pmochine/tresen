<?php
/**
 * Plugin Name: Tresen
 * Description: Backend part of the Tresen headless checkout for WooCommerce.
 * Version: 0.1.0-alpha.1
 * Requires PHP: 8.2
 * License: MIT
 *
 * Copy this file and the "tresen" directory to wp-content/mu-plugins.
 */

declare(strict_types=1);

defined('ABSPATH') || exit;

// WordPress ignores the "Requires PHP" header of must-use plugins, so an old version would break the whole site.
if (PHP_VERSION_ID < 80200) {
    add_action('admin_notices', static function (): void {
        echo '<div class="notice notice-error"><p>Tresen needs PHP 8.2 or newer.</p></div>';
    });
    return;
}

require_once __DIR__ . '/tresen/config.php';
require_once __DIR__ . '/tresen/cors.php';
require_once __DIR__ . '/tresen/returns.php';
require_once __DIR__ . '/tresen/status.php';
require_once __DIR__ . '/tresen/attempts.php';
require_once __DIR__ . '/tresen/stripe.php';
require_once __DIR__ . '/tresen/paypal.php';
require_once __DIR__ . '/tresen/payments.php';

(static function (): void {
    $config = Tresen\read_config();
    Tresen\register_diagnostics($config['problems']);
    Tresen\register_cors($config['origins']);
    Tresen\register_returns($config['origins'], $config['return_url']);
    Tresen\register_status();
    Tresen\register_attempts();
    Tresen\register_stripe();
    Tresen\register_paypal($config['return_url']);
    Tresen\register_payments();
})();
