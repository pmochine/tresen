<?php

declare(strict_types=1);

namespace Tresen;

use Automattic\WooCommerce\StoreApi\Exceptions\RouteException;
use RuntimeException;
use Throwable;
use WC_Order;
use WP_Error;
use WooCommerce\PayPalCommerce\PPCP;

const PAYPAL_GATEWAY = 'ppcp-gateway';
const PAYPAL_META = '_tresen_paypal';
/** The gateway saves its PayPal order here and captures it in the next checkout request. */
const PAYPAL_GATEWAY_META = '_ppcp_paypal_order_id';
const UNPAID = ['pending', 'failed', 'checkout-draft'];
/** The ID of an attempt has no underscore, so nobody can read these entries through the attempt route. */
const PAYPAL_TICKET = 'paypal_';
const PAYPAL_CAPTURE = '~/v2/checkout/orders/([A-Z0-9]+)/(?:capture|authorize)/?$~D';

/**
 * PayPal cannot end an order that nobody paid, so an old PayPal tab can pay for a cancelled
 * order. This file gives every PayPal order a ticket in the options table. The gateway can
 * capture the money only while the ticket is open, no matter which code starts the capture.
 *
 * `started`: the customer can pay. `asking`: a capture runs. `doubtful`: PayPal gave no clear
 * answer. `finished`: PayPal accepted the capture. `closed`: nobody can capture anymore.
 */
function register_paypal(?string $return_url): void
{
    // The gateway creates the PayPal order right after the first hook, in the same request.
    $creating = 0;
    add_filter('ppcp_create_order_request_body_data', static function (array $data, string $method = '', array $request = []) use (&$creating, $return_url): array {
        $order = wc_get_order((int) ($request['order_id'] ?? 0));
        $creating = 0;
        if (!$order instanceof WC_Order || $order->get_payment_method() !== PAYPAL_GATEWAY || !is_attempt_id($order->get_meta(ATTEMPT_META))) {
            return $data;
        }
        $creating = $order->get_id();
        return paypal_request($data, $return_url);
    }, PHP_INT_MAX, 3);
    add_action('woocommerce_paypal_payments_paypal_order_created', static function (object $paypal) use (&$creating): void {
        if ($creating !== 0) {
            issue_ticket($creating, $paypal->id());
            $creating = 0;
        }
    });
    add_filter('pre_http_request', guard_capture(...), PHP_INT_MAX, 3);
    add_action('http_api_debug', static function (mixed $response, string $context, string $class, array $arguments, string $url): void {
        $id = captured_order($arguments, $url);
        if ($id !== null) {
            move_attempt(PAYPAL_TICKET . $id, 'asking', capture_state($response));
        }
    }, 10, 5);
    // Without this step, a webhook or a late return would mark a cancelled order as failed. A
    // checkout request must pass, because the gateway creates the next PayPal order there.
    add_filter('woocommerce_paypal_payments_before_order_process', static function (mixed $process, mixed $gateway, WC_Order $order): bool {
        if ($gateway !== null && ($_GET['wc-ajax'] ?? null) !== 'ppc-return-url') {
            return (bool) $process;
        }
        $tickets = paypal_tickets($order);
        return $process && ($tickets === [] || array_filter($tickets, static fn(string $id): bool => ticket_state($id) === 'started') !== []);
    }, 10, 3);
    // A new request can use another amount or another gateway, so the old approval must end first.
    add_action('woocommerce_store_api_checkout_update_order_from_request', static function (WC_Order $order): void {
        if (paypal_tickets($order) === []) {
            return;
        }
        if (!end_tickets($order, true) || fresh_order($order->get_id())?->has_status(UNPAID) !== true) {
            throw new RouteException('tresen_payment_unclear', 'An earlier payment for this order is not finished.', 409);
        }
        $order->delete_meta_data(PAYPAL_GATEWAY_META);
    }, 5);
    add_action('woocommerce_order_status_cancelled', static function (int $id, WC_Order $order): void {
        foreach (paypal_tickets($order) as $ticket) {
            move_attempt(PAYPAL_TICKET . $ticket, 'started', 'closed');
        }
    }, 10, 2);
    if ($return_url !== null) {
        register_paypal_return($return_url);
    }
}

/**
 * After an error, the gateway sends the customer to the checkout page of WordPress. WooCommerce
 * also builds the address of the confirmation page from that page, so both need a filter.
 */
function register_paypal_return(string $return_url): void
{
    $returning = static fn(): bool => ($_GET['wc-ajax'] ?? null) === 'ppc-return-url'
        && is_string($_GET['token'] ?? null) && ticket_state($_GET['token']) !== null;
    add_filter('woocommerce_get_checkout_url', static fn(string $url): string => $returning() ? $return_url : $url);
    add_filter('woocommerce_get_return_url', static fn(string $url, ?WC_Order $order = null): string => $order !== null && $returning() ? shop_link($return_url, $order) : $url, 10, 2);
    add_filter('allowed_redirect_hosts', static fn(array $hosts): array => $returning() ? [...$hosts, parse_url($return_url, PHP_URL_HOST)] : $hosts);
}

/** @param array<string, mixed> $data */
function paypal_request(array $data, ?string $return_url): array
{
    // With the other intent, a later change of the order status moves the money.
    $data['intent'] = 'CAPTURE';
    foreach ($data['payment_source'] ?? [] as $name => $source) {
        $source = (array) $source;
        if ($return_url !== null && isset($source['experience_context'])) {
            $source['experience_context'] = [...(array) $source['experience_context'], 'cancel_url' => $return_url];
        }
        $data['payment_source'][$name] = $source;
    }
    return $data;
}

function issue_ticket(int $order_id, string $id): void
{
    $order = wc_get_order($order_id);
    // The ticket exists before the customer gets the link, so no capture can pass unseen.
    if (!$order instanceof WC_Order || !claim_attempt(PAYPAL_TICKET . $id, 'started') || !attach_order(PAYPAL_TICKET . $id, $order_id)) {
        throw new RuntimeException('The payment could not be registered.');
    }
    $order->update_meta_data(PAYPAL_META, [...paypal_tickets($order), $id]);
    $order->save();
}

/** @return list<string> The PayPal orders of this order, the oldest first. */
function paypal_tickets(WC_Order $order): array
{
    $ids = $order->get_meta(PAYPAL_META);
    return is_array($ids) ? array_values(array_filter($ids, is_string(...))) : [];
}

function ticket_state(string $id): ?string
{
    return read_attempt(PAYPAL_TICKET . $id)['state'] ?? null;
}

/** @param array<string, mixed> $arguments */
function captured_order(array $arguments, string $url): ?string
{
    return ($arguments['method'] ?? '') === 'POST' && preg_match(PAYPAL_CAPTURE, $url, $match) === 1 ? $match[1] : null;
}

/** Every capture of the gateway passes here, also from webhooks and from the return page. */
function guard_capture(mixed $response, array $arguments, string $url): mixed
{
    $id = $response === false ? captured_order($arguments, $url) : null;
    $ticket = $id === null ? null : read_attempt(PAYPAL_TICKET . $id);
    if ($ticket === null) {
        return $response;
    }
    // Only one request can take the ticket, so a cancellation and a capture exclude each other.
    return $ticket['state'] === 'started' && replace_attempt(PAYPAL_TICKET . $id, $ticket, 'asking', $ticket['order'])
        ? $response
        : new WP_Error('tresen_payment_closed', 'This payment was closed.');
}

/** A refused capture leaves the approval in place, so the ticket opens again. */
function capture_state(mixed $response): string
{
    $status = is_wp_error($response) ? 0 : (int) wp_remote_retrieve_response_code($response);
    return match (true) {
        // The bank can decline the money although PayPal accepts the request.
        $status >= 200 && $status < 300 => is_declined(json_decode(wp_remote_retrieve_body($response), true)) ? 'closed' : 'finished',
        // PayPal has the money already, or it asks for patience.
        $status === 422 && str_contains(wp_remote_retrieve_body($response), 'ORDER_ALREADY_CAPTURED') => 'finished',
        $status >= 400 && $status < 500 && $status !== 408 && $status !== 429 => 'started',
        default => 'doubtful',
    };
}

function is_declined(mixed $body): bool
{
    $captures = $body['purchase_units'][0]['payments']['captures'] ?? [];
    return $captures !== [] && array_filter($captures, static fn(array $capture): bool => ($capture['status'] ?? '') !== 'DECLINED') === [];
}

/** Marks the order as paid if PayPal has the money. A failed order also loses its open approvals. */
function confirm_paypal(WC_Order $order): bool
{
    return with_paypal_order($order, static fn(WC_Order $order): bool => end_tickets($order, $order->has_status('failed')));
}

/** Ends an unfinished payment. The order changes only after nobody can capture money for it. */
function cancel_paypal(WC_Order $order): bool
{
    return with_paypal_order($order, static function (WC_Order $order): bool {
        if (!end_tickets($order, true)) {
            return false;
        }
        $current = fresh_order($order->get_id());
        if ($current?->has_status(['pending', 'failed'])) {
            $current->update_status('cancelled', 'The customer stopped the payment.');
        }
        return true;
    });
}

/** Closes every approval before WooCommerce cancels an unpaid order. Returns false if PayPal can have the money. */
function release_paypal(WC_Order $order): bool
{
    return with_paypal_order($order, static fn(WC_Order $order): bool => end_tickets($order, true));
}

/** @param callable(WC_Order): bool $task */
function with_paypal_order(WC_Order $order, callable $task): bool
{
    // While the checkout request runs, it can still create a PayPal order.
    $attempt = $order->get_meta(ATTEMPT_META);
    if (is_attempt_id($attempt) && is_attempt_running($attempt)) {
        return false;
    }
    $order = fresh_order($order->get_id());
    return $order === null || !$order->has_status(['pending', 'failed']) || $task($order);
}

/** WooCommerce can keep an order in memory, but another request can change it at any time. */
function fresh_order(int $id): ?WC_Order
{
    clean_post_cache($id);
    try {
        return new WC_Order($id);
    } catch (Throwable) {
        return null;
    }
}

/**
 * Looks for money at PayPal, and closes the open approvals if `$close` is true.
 *
 * @return bool False if a payment is still running or PayPal gave no clear answer.
 */
function end_tickets(WC_Order $order, bool $close): bool
{
    foreach (paypal_tickets($order) as $id) {
        try {
            if (!settle_ticket($order, $id)) {
                return false;
            }
        } catch (Throwable $error) {
            // The message can contain the whole answer of PayPal, so it stays out of the log.
            wc_get_logger()->error('PayPal payment: ' . $error::class, ['source' => 'tresen', 'order' => $order->get_id()]);
            return false;
        }
        if (fresh_order($order->get_id())?->has_status(UNPAID) !== true) {
            // This payment finished the order.
            return true;
        }
        if ($close) {
            move_attempt(PAYPAL_TICKET . $id, 'started', 'closed');
            if (ticket_state($id) !== 'closed') {
                return false;
            }
        }
    }
    return true;
}

/** Asks PayPal about a capture that started. Returns false if it can still run. */
function settle_ticket(WC_Order $order, string $id): bool
{
    $name = PAYPAL_TICKET . $id;
    $ticket = read_attempt($name) ?? throw new RuntimeException('The ticket is gone.');
    if (in_array($ticket['state'], ['started', 'closed'], true)) {
        return true;
    }
    // After a clear answer, the gateway still needs a moment to change the order.
    $patience = $ticket['state'] === 'asking' ? PAYMENT_PATIENCE : DOUBT_PATIENCE;
    if ($ticket['time'] >= time() - $patience || !replace_attempt($name, $ticket, 'asking', $ticket['order'])) {
        return false;
    }
    $next = 'doubtful';
    try {
        $paypal = paypal_order($id);
        if ($paypal !== null && has_money($paypal)) {
            $current = fresh_order($order->get_id()) ?? throw new RuntimeException('The order is gone.');
            if ($current->has_status(UNPAID)) {
                // The gateway compares the amount before it accepts the payment.
                PPCP::container()->get('wcgateway.order-processor')->process_captured_and_authorized($current, $paypal);
            }
            $next = 'finished';
        } else {
            $next = $paypal === null || $paypal->status()->is('COMPLETED') ? 'closed' : 'started';
        }
    } finally {
        move_attempt($name, 'asking', $next);
    }
    return true;
}

/**
 * Returns null if PayPal does not know the order anymore, because nobody paid it in time. The
 * gateway also reports an empty answer as "404", so only the answer itself counts.
 */
function paypal_order(string $id): ?object
{
    $unknown = false;
    $listen = static function (mixed $response, string $context, string $class, array $arguments, string $url) use (&$unknown, $id): void {
        if (str_ends_with($url, "/v2/checkout/orders/{$id}")) {
            $unknown = !is_wp_error($response) && (int) wp_remote_retrieve_response_code($response) === 404
                && str_contains(wp_remote_retrieve_body($response), 'RESOURCE_NOT_FOUND');
        }
    };
    add_action('http_api_debug', $listen, 10, 5);
    try {
        return PPCP::container()->get('api.endpoint.order')->order($id);
    } catch (RuntimeException $error) {
        return $unknown ? null : throw $error;
    } finally {
        remove_action('http_api_debug', $listen, 10);
    }
}

function has_money(object $paypal): bool
{
    foreach ($paypal->purchase_units() as $unit) {
        foreach ($unit->payments()?->captures() ?? [] as $capture) {
            if ($capture->status()->is('COMPLETED') || $capture->status()->is('PENDING')) {
                return true;
            }
        }
    }
    return false;
}
