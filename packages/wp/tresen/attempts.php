<?php

declare(strict_types=1);

namespace Tresen;

use Automattic\WooCommerce\StoreApi\Exceptions\RouteException;
use WC_Order;
use WP_Error;
use WP_REST_Request;
use WP_REST_Response;

const ATTEMPT_OPTION = 'tresen_attempt_';
const ATTEMPT_META = '_tresen_attempt';
const TICKET_LIFETIME = 30 * 86400;
/** Everybody can create entries without an order, so they must not stay long. */
const EMPTY_ATTEMPT_LIFETIME = 86400;
/** After this time, a request without an order probably died. */
const ATTEMPT_PATIENCE = 120;
/** After this time, a request that started a payment is certainly dead. */
const PAYMENT_PATIENCE = 600;
/** After this time, the payment provider certainly finished a payment whose answer got lost. */
const DOUBT_PATIENCE = 60;

/**
 * Remembers every checkout request by the ID that the shop gave it.
 *
 * The first writer of an ID wins. If the checkout request is first, it runs once and a
 * repetition is refused. If the shop asks first, the ID is closed and a checkout request
 * that arrives later is refused. So the shop always learns if an order can still appear.
 *
 * This works only if no checkout request passes unseen. So the ID is a field of its own,
 * because WooCommerce removes unknown "extensions" before any hook can read them.
 */
function register_attempts(): void
{
    add_filter('rest_request_before_callbacks', static function (mixed $response, mixed $handler, WP_REST_Request $request): mixed {
        return is_wp_error($response) ? $response : open_attempt($request) ?? $response;
    }, 10, 3);
    // WooCommerce saves the order after this hook and before the payment starts.
    add_action('woocommerce_store_api_checkout_update_order_from_request', static function (WC_Order $order, WP_REST_Request $request): void {
        $id = $request->get_param('tresen_attempt');
        is_attempt_id($id) ? $order->update_meta_data(ATTEMPT_META, $id) : $order->delete_meta_data(ATTEMPT_META);
    }, 10, 2);
    // The payment starts right after this hook.
    add_action('woocommerce_store_api_checkout_order_processed', static function (WC_Order $order): void {
        $id = $order->get_meta(ATTEMPT_META);
        if (is_attempt_id($id) && !attach_order($id, $order->get_id())) {
            // The shop already told the customer that this order does not exist.
            throw new RouteException('tresen_attempt_closed', 'This checkout request was already closed.', 409);
        }
    }, 1);
    add_action('rest_api_init', static function (): void {
        register_rest_route('tresen/v1', '/attempt', [
            'methods' => 'POST',
            'callback' => attempt_response(...),
            'permission_callback' => '__return_true',
        ]);
    });
    add_action('woocommerce_cleanup_sessions', delete_old_attempts(...));
}

/** Returns null if the request can go on. */
function open_attempt(WP_REST_Request $request): ?WP_Error
{
    // WordPress ignores the case of an address. WooCommerce answers with and without the version.
    $id = $request->get_param('tresen_attempt');
    if ($id === null || $request->get_method() !== 'POST' || preg_match('~^/wc/store(/v\d+)?/checkout/?$~Di', $request->get_route()) !== 1) {
        return null;
    }
    if (!is_attempt_id($id)) {
        return new WP_Error('tresen_attempt_invalid', 'The attempt ID is not valid.', ['status' => 400]);
    }
    if (!claim_attempt($id, 'started')) {
        return new WP_Error('tresen_attempt_closed', 'This checkout request was already used or closed.', ['status' => 409]);
    }
    // This runs after a normal end and after a fatal error.
    register_shutdown_function(finish_attempt(...), $id);
    watch_stripe($id);
    return null;
}

function is_attempt_id(mixed $id): bool
{
    return is_string($id) && preg_match('/^[A-Za-z0-9-]{32,64}$/D', $id) === 1;
}

/** The ID is a secret of one browser, so it grants access to the reference of its order. */
function attempt_response(WP_REST_Request $request): WP_REST_Response
{
    if (woocommerce_version() === null) {
        return version_response();
    }
    $body = $request->get_json_params();
    $id = is_array($body) ? ($body['id'] ?? null) : null;
    if (!is_attempt_id($id)) {
        return respond(400, ['code' => 'tresen_attempt_invalid', 'message' => 'The attempt ID is not valid.']);
    }
    claim_attempt($id, 'closed');
    close_silent_attempt($id);
    $attempt = read_attempt($id);
    if ($attempt === null) {
        return respond(503, ['code' => 'tresen_attempt_unavailable', 'message' => 'The attempt cannot be read.']);
    }
    // The shop only needs to know if the request still runs.
    $state = ['asking' => 'started', 'doubtful' => 'finished'][$attempt['state']] ?? $attempt['state'];
    if ($attempt['order'] === 0) {
        return respond(200, ['state' => $state, 'order' => null]);
    }
    $order = wc_get_order($attempt['order']);
    // An order that is gone must not look like an order that never existed.
    return respond(200, $order instanceof WC_Order
        ? ['state' => $state, 'order' => ['id' => $order->get_id(), 'key' => $order->get_order_key()]]
        : ['state' => 'missing', 'order' => null]);
}

/** Only one caller can claim an ID, because the database allows each option name once. */
function claim_attempt(string $id, string $state): bool
{
    global $wpdb;
    return $wpdb->query($wpdb->prepare(
        "INSERT IGNORE INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, %s, 'off')",
        ATTEMPT_OPTION . $id,
        time() . "|{$state}|0",
    )) === 1;
}

/**
 * Reads the database directly, because another request can change the attempt at any time.
 *
 * @return null|array{value: string, time: int, state: string, order: int}
 */
function read_attempt(string $id): ?array
{
    global $wpdb;
    $value = $wpdb->get_var($wpdb->prepare("SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", ATTEMPT_OPTION . $id));
    if (!is_string($value)) {
        return null;
    }
    [$time, $state, $order] = explode('|', $value);
    return ['value' => $value, 'time' => (int) $time, 'state' => $state, 'order' => (int) $order];
}

/** Changes the attempt only if no other request changed it since it was read. */
function replace_attempt(string $id, array $attempt, string $state, int $order): bool
{
    global $wpdb;
    return $wpdb->query($wpdb->prepare(
        "UPDATE {$wpdb->options} SET option_value = %s WHERE option_name = %s AND option_value = %s",
        time() . "|{$state}|{$order}",
        ATTEMPT_OPTION . $id,
        $attempt['value'],
    )) === 1;
}

/** Returns false if the attempt does not accept an order anymore. Then no payment must start. */
function attach_order(string $id, int $order): bool
{
    $attempt = read_attempt($id);
    return $attempt !== null && $attempt['state'] === 'started' && replace_attempt($id, $attempt, 'started', $order);
}

/**
 * `started`: the request runs. `asking`: it waits for the payment provider. `doubtful`: it
 * ended without an answer of the payment provider. `finished`: it ended and left nothing open.
 */
function finish_attempt(string $id): void
{
    move_attempt($id, 'asking', 'doubtful');
    move_attempt($id, 'started', 'finished');
}

function move_attempt(string $id, string $from, string $to): void
{
    $attempt = read_attempt($id);
    if ($attempt !== null && $attempt['state'] === $from) {
        replace_attempt($id, $attempt, $to, $attempt['order']);
    }
}

/** Without this step, a request that the server killed would lock the cart of the customer. */
function close_silent_attempt(string $id): void
{
    $attempt = read_attempt($id);
    if ($attempt !== null && $attempt['state'] === 'started' && $attempt['order'] === 0 && $attempt['time'] < time() - ATTEMPT_PATIENCE) {
        replace_attempt($id, $attempt, 'closed', 0);
    }
}

/** The checkout request of this order, or the payment provider, can still work on the payment. */
function is_attempt_running(string $id): bool
{
    $attempt = read_attempt($id);
    $patience = match ($attempt['state'] ?? null) {
        'started', 'asking' => PAYMENT_PATIENCE,
        'doubtful' => DOUBT_PATIENCE,
        default => null,
    };
    return $patience !== null && $attempt['time'] >= time() - $patience;
}

/**
 * An entry with an order stays forever. Without it, a customer who comes back would hear that
 * nobody placed the order, even if it is paid or deleted. It is one short row for each order.
 */
function delete_old_attempts(): void
{
    global $wpdb;
    $tickets = $wpdb->esc_like(ATTEMPT_OPTION . PAYPAL_TICKET) . '%';
    $cutoff = time() - TICKET_LIFETIME;
    $wpdb->query($wpdb->prepare(
        "DELETE FROM {$wpdb->options} WHERE option_name LIKE %s AND option_name NOT LIKE %s AND option_value LIKE %s AND CAST(SUBSTRING_INDEX(option_value, '|', 1) AS UNSIGNED) < %d",
        $wpdb->esc_like(ATTEMPT_OPTION) . '%',
        $tickets,
        '%|0',
        time() - EMPTY_ATTEMPT_LIFETIME,
    ));
    $expired = $wpdb->get_col($wpdb->prepare(
        "SELECT option_name FROM {$wpdb->options} WHERE option_name LIKE %s AND CAST(SUBSTRING_INDEX(option_value, '|', 1) AS UNSIGNED) < %d",
        $tickets,
        $cutoff,
    ));
    foreach ($expired as $name) {
        delete_old_ticket(substr($name, strlen(ATTEMPT_OPTION . PAYPAL_TICKET)), $cutoff);
    }
}
