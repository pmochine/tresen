<?php

declare(strict_types=1);

namespace Tresen;

use WC_Order;

const ADMIN_PAGE = 'tresen';

/** @param array{origins: list<string>, return_url: ?string, problems: list<string>} $config */
function register_admin(string $plugin, array $config): void
{
    // WooCommerce adds its own menu with the priority 9.
    add_action('admin_menu', static function () use ($config): void {
        add_submenu_page('woocommerce', 'Tresen', 'Tresen', 'manage_woocommerce', ADMIN_PAGE, static fn() => print(status_page($config)));
    }, 60);
    add_filter("plugin_action_links_{$plugin}", static fn(array $links): array => [
        'status' => '<a href="' . esc_url(admin_url('admin.php?page=' . ADMIN_PAGE)) . '">' . esc_html__('Status', 'tresen') . '</a>',
        ...$links,
    ]);
}

/** @param array{origins: list<string>, return_url: ?string, problems: list<string>} $config */
function status_page(array $config): string
{
    $woocommerce = woocommerce_version();
    $supported = $woocommerce !== null && version_compare($woocommerce, MINIMUM_WOOCOMMERCE, '>=');
    $rows = [
        ['Tresen', true, PLUGIN_VERSION],
        ['WooCommerce', $supported, $supported ? $woocommerce : sprintf(
            /* translators: 1: installed version or "not active", 2: version number */
            __('%1$s, Tresen needs %2$s or newer', 'tresen'),
            $woocommerce ?? __('not active', 'tresen'),
            MINIMUM_WOOCOMMERCE,
        )],
        [__('Shop addresses', 'tresen'), $config['origins'] !== [], implode(', ', $config['origins']) ?: __('TRESEN_ORIGINS is missing or wrong', 'tresen')],
        [__('Confirmation page', 'tresen'), $config['return_url'] !== null, $config['return_url'] ?? __('TRESEN_RETURN_URL is missing or wrong', 'tresen')],
    ];
    $ready = !in_array(false, array_column($rows, 1), true);
    $html = '';
    foreach ($rows as [$name, $good, $text]) {
        $html .= status_row($name, ($good ? '✓ ' : '✗ ') . $text);
    }
    $order = $woocommerce === null ? null : last_order();
    $html .= status_row(__('Last order through Tresen', 'tresen'), $order === null
        ? __('none yet', 'tresen')
        : sprintf('#%s, %s, %s', $order->get_order_number(), $order->get_date_created()?->date_i18n('Y-m-d H:i') ?? __('no date', 'tresen'), wc_get_order_status_name($order->get_status())));

    return '<div class="wrap"><h1>Tresen</h1><p>'
        . ($ready ? __('WordPress is ready for orders from your shop.', 'tresen') : __('Your shop cannot use the whole checkout yet. Correct the lines with ✗.', 'tresen'))
        . '</p><table class="widefat striped" style="max-width: 50rem"><tbody>' . $html . '</tbody></table></div>';
}

function status_row(string $name, string $text): string
{
    return '<tr><th scope="row">' . esc_html($name) . '</th><td>' . esc_html($text) . '</td></tr>';
}

/** Every order from a Tresen shop keeps the ID of its checkout request. */
function last_order(): ?WC_Order
{
    $orders = wc_get_orders([
        'type' => 'shop_order',
        'limit' => 1,
        'orderby' => 'date',
        'order' => 'DESC',
        'meta_key' => ATTEMPT_META,
        'meta_compare' => 'EXISTS',
    ]);
    return $orders[0] ?? null;
}
