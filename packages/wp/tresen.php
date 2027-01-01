<?php
/**
 * Plugin Name: Tresen
 * Plugin URI: https://github.com/pmochine/tresen
 * Description: Connects your own shop front end to the WooCommerce checkout. Brings customers back to your shop after they pay and prevents duplicate orders.
 * Version: 0.2.1
 * Requires PHP: 8.2
 * Requires Plugins: woocommerce
 * License: MIT
 * Text Domain: tresen
 * Domain Path: /languages
 * Update URI: https://github.com/pmochine/tresen
 */

declare(strict_types=1);

defined('ABSPATH') || exit;

add_action('init', static function (): void {
    load_plugin_textdomain('tresen', false, dirname(plugin_basename(__FILE__)) . '/languages');
});

// WordPress makes sure of this only when somebody activates the plugin. An older PHP after a move would break the whole site.
if (PHP_VERSION_ID < 80200) {
    add_action('admin_notices', static function (): void {
        echo '<div class="notice notice-error"><p>' . esc_html__('Tresen needs PHP 8.2 or newer.', 'tresen') . '</p></div>';
    });
    return;
}

// Version 0.1.0 was a must-use plugin. WordPress loads that copy first, and the same functions twice would break the site.
if (function_exists('Tresen\read_config')) {
    add_action('admin_notices', static function (): void {
        echo '<div class="notice notice-error"><p>' . esc_html__('Tresen: an old copy still runs from wp-content/mu-plugins. Delete tresen.php and the directory tresen there. Until then, this version does nothing.', 'tresen') . '</p></div>';
    });
    return;
}

require_once __DIR__ . '/includes/config.php';
require_once __DIR__ . '/includes/cors.php';
require_once __DIR__ . '/includes/returns.php';
require_once __DIR__ . '/includes/status.php';
require_once __DIR__ . '/includes/attempts.php';
require_once __DIR__ . '/includes/stripe.php';
require_once __DIR__ . '/includes/paypal.php';
require_once __DIR__ . '/includes/payments.php';
require_once __DIR__ . '/includes/updates.php';
require_once __DIR__ . '/includes/admin.php';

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
    Tresen\register_updates();
    Tresen\register_admin(plugin_basename(__FILE__), $config);
})();
