<?php

declare(strict_types=1);

namespace Tresen;

use UnexpectedValueException;
use WC_Order;
use WP_REST_Request;
use WP_REST_Response;

const PLUGIN_VERSION = '0.1.0-alpha.1';

function register_status(): void
{
    add_action('rest_api_init', static function (): void {
        register_rest_route('tresen/v1', '/version', [
            'methods' => 'GET',
            'callback' => version_response(...),
            'permission_callback' => '__return_true',
        ]);
        // The order key grants access. POST keeps it out of addresses and access logs.
        register_rest_route('tresen/v1', '/order', [
            'methods' => 'POST',
            'callback' => static fn(WP_REST_Request $request): WP_REST_Response => order_response($request),
            'permission_callback' => '__return_true',
        ]);
    });
}

function version_response(): WP_REST_Response
{
    $version = woocommerce_version();
    return $version === null
        ? respond(503, ['code' => 'tresen_woocommerce_missing', 'message' => 'WooCommerce is not active.'])
        : respond(200, ['woocommerce' => $version, 'protocol' => 1, 'plugin' => PLUGIN_VERSION]);
}

/**
 * Answers unknown orders and wrong keys alike, so nobody can find out which orders exist.
 *
 * @param null|callable(WC_Order): bool $action Runs before the answer. False means that the result is not clear.
 */
function order_response(WP_REST_Request $request, ?callable $action = null): WP_REST_Response
{
    if (woocommerce_version() === null) {
        return version_response();
    }
    $body = $request->get_json_params();
    $id = is_array($body) ? ($body['id'] ?? null) : null;
    $order = is_int($id) ? find_order($id, $body['key'] ?? null) : null;
    if ($order !== null) {
        $trashed = $order->has_status('trash');
        $gateway = $order->get_payment_method();
        if ($trashed) {
            // Even a lookup must stop an open payment before it reports cancellation.
            $action ??= confirm_payment(...);
        }
        $clear = $action === null || $action($order);
        if ($clear && $action !== null) {
            // The action changed the order, or somebody deleted it meanwhile.
            $order = find_order($id, $body['key']);
        }
        if (!$clear || ($order?->has_status('trash') && (!$trashed || $order->get_date_paid() !== null
            || $order->get_payment_method() !== $gateway || !in_array($gateway, ['', 'bacs', 'stripe', PAYPAL_GATEWAY], true)))) {
            return respond(503, ['code' => 'tresen_payment_unclear', 'message' => 'The payment provider gave no clear answer.']);
        }
    }
    // Without a payment provider, only the running request knows if it still places this order.
    // Until it ends, the unpaid order must not look as if its payment never started.
    if ($order !== null && in_array($order->get_payment_method(), ['', 'bacs'], true) && $order->has_status(['checkout-draft', 'pending'])) {
        $attempt = $order->get_meta(ATTEMPT_META);
        if (is_attempt_id($attempt) && is_attempt_running($attempt)) {
            return respond(503, ['code' => 'tresen_payment_unclear', 'message' => 'The checkout request still runs.']);
        }
    }
    return $order === null
        ? respond(404, ['code' => 'tresen_order_not_found', 'message' => 'No order matches this reference.'])
        : respond(200, describe_order($order));
}

/** @return array<string, mixed> */
function describe_order(WC_Order $order): array
{
    $decimals = wc_get_price_decimals();

    /**
     * Lets a shop add fields, for example line items. Do not add personal data,
     * because everybody who has the confirmation link can read this answer.
     *
     * @param array<string, mixed> $extra
     */
    $extra = apply_filters('tresen_order_status', [], $order);

    return [
        'id' => $order->get_id(),
        'status' => $order->has_status('trash') ? 'cancelled' : $order->get_status(),
        'gateway' => $order->get_payment_method(),
        'needs_payment' => $order->needs_payment(),
        // A failed or cancelled order with a payment date needs a person to look at it.
        'has_payment_date' => $order->get_date_paid() !== null,
        // The Store API uses the same format for money.
        'totals' => [
            'total_price' => minor_units((string) $order->get_total(), $decimals),
            'currency_code' => $order->get_currency(),
            'currency_minor_unit' => $decimals,
        ],
        'extra' => (object) (is_array($extra) ? $extra : []),
    ];
}

/** Counts the cents of an amount like "19.99" without floating point numbers, because they lose cents. */
function minor_units(string $amount, int $decimals): string
{
    if (preg_match('/^(\d+)(?:\.(\d+))?$/D', $amount, $parts) !== 1) {
        throw new UnexpectedValueException('The order has no valid total.');
    }
    $fraction = str_pad($parts[2] ?? '', $decimals + 1, '0');
    return (string) ((int) ($parts[1] . substr($fraction, 0, $decimals)) + ($fraction[$decimals] >= '5' ? 1 : 0));
}

/** @param array<string, mixed> $body */
function respond(int $status, array $body): WP_REST_Response
{
    $response = new WP_REST_Response($body, $status);
    $response->header('Cache-Control', 'no-store');
    return $response;
}
