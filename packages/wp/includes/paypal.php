<?php

declare(strict_types=1);

namespace Tresen;

use Automattic\WooCommerce\Caches\OrderCache;
use Automattic\WooCommerce\Internal\DataStores\Orders\OrdersTableDataStore;
use Automattic\WooCommerce\Internal\DataStores\Orders\OrdersTableDataStoreMeta;
use Automattic\WooCommerce\StoreApi\Exceptions\RouteException;
use RuntimeException;
use Throwable;
use UnexpectedValueException;
use WC_Order;
use WP_Error;
use WooCommerce\PayPalCommerce\PPCP;

const PAYPAL_GATEWAY = 'ppcp-gateway';
const PAYPAL_META = '_tresen_paypal';
/** The gateway saves its PayPal order here and captures it in the next checkout request. */
const PAYPAL_GATEWAY_META = '_ppcp_paypal_order_id';
const UNPAID = ['pending', 'failed', 'checkout-draft'];
const PAYPAL_UNSETTLED = [...UNPAID, 'cancelled', 'trash'];
/** The ID of an attempt has no underscore, so nobody can read these entries through the attempt route. */
const PAYPAL_TICKET = 'paypal_';
const PAYPAL_ORDER = '~/v2/checkout/orders/([A-Z0-9]+)(/capture|/authorize)?/?$~D';

/**
 * PayPal cannot end an order that nobody paid, so an old PayPal tab can pay for a cancelled
 * order. This file gives every PayPal order a ticket in the options table. The gateway can
 * capture the money only while the ticket is open, no matter which code starts the capture.
 *
 * `started`: the customer can pay. `asking`: a capture runs. `doubtful`: PayPal gave no clear
 * answer. `finished`: PayPal accepted the capture. `checking`: the plugin asks PayPal about a
 * finished capture. `closed`: nobody can capture anymore.
 */
function register_paypal(?string $return_url): void
{
    // The gateway creates the PayPal order right after the first hook, in the same request.
    $creating = null;
    add_filter('ppcp_create_order_request_body_data', static function (array $data, string $method = '', array $request = []) use (&$creating, $return_url): array {
        $order = wc_get_order((int) ($request['order_id'] ?? 0));
        $creating = null;
        if (!$order instanceof WC_Order || $order->get_payment_method() !== PAYPAL_GATEWAY || !is_attempt_id($order->get_meta(ATTEMPT_META))) {
            return $data;
        }
        $creating = [$order->get_id(), $order->get_meta(ATTEMPT_META)];
        return paypal_request($data, $return_url);
    }, PHP_INT_MAX, 3);
    add_action('woocommerce_paypal_payments_paypal_order_created', static function (object $paypal) use (&$creating): void {
        if ($creating !== null) {
            [$order_id, $attempt] = $creating;
            $creating = null;
            issue_ticket($order_id, $paypal->id(), $attempt);
        }
    });
    add_filter('pre_http_request', guard_capture(...), PHP_INT_MAX, 3);
    $captured = [];
    add_action('http_api_debug', static function (mixed $response, string $context, string $class, array $arguments, string $url) use (&$captured): void {
        $capturing = captured_order($arguments, $url);
        $state = $capturing === null ? null : capture_state($response);
        [, $id, $action] = [...paypal_path($url), null, null, null];
        // PayPal has the money. If the answer does not show the amount, nobody can compare it.
        // An answer to "authorize" never shows a capture, because PayPal only reserves the money.
        $money = captured_money($response) ?? ($state === 'finished' && $action === '/capture' ? ['', ''] : null);
        if ($id !== null && $money !== null) {
            $captured[$id] = $money;
        }
        if ($capturing !== null) {
            move_attempt(PAYPAL_TICKET . $capturing, 'asking', $state);
        }
    }, 10, 5);
    // After its own capture, the gateway completes the order and does not compare the money. This
    // filter runs with the same order object before the order changes, so nobody sees it as paid.
    add_filter('woocommerce_valid_order_statuses_for_payment_complete', static function (mixed $statuses, ?WC_Order $order = null) use (&$captured): mixed {
        if ($order !== null && !is_held($order) && $order->has_status($statuses)) {
            foreach (paypal_tickets($order) as $id) {
                if (isset($captured[$id]) && hold_other_capture($order, ...$captured[$id])) {
                    return [];
                }
            }
        }
        return $statuses;
    }, PHP_INT_MAX, 2);
    add_filter('woocommerce_paypal_payments_before_order_process', process_paypal(...), PHP_INT_MAX, 3);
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
    $close = static function (int $id): void {
        $current = fresh_order($id);
        if ($current === null) {
            return;
        }
        foreach (paypal_tickets($current) as $ticket) {
            move_attempt(PAYPAL_TICKET . $ticket, 'started', 'closed');
        }
    };
    add_action('woocommerce_order_status_cancelled', $close);
    add_action('woocommerce_order_status_failed', $close);
    // Moving an order to the trash changes no status that WooCommerce reports.
    add_action('woocommerce_trash_order', $close);
    if ($return_url !== null) {
        register_paypal_return($return_url);
    }
}

/** A checkout creates the next PayPal order. A webhook or return needs its own open ticket. */
function process_paypal(mixed $process, mixed $gateway, WC_Order $order): bool
{
    $returning = ($_GET['wc-ajax'] ?? null) === 'ppc-return-url';
    if (!$process || (!$returning && $gateway !== null)) {
        return (bool) $process;
    }
    $id = $returning ? ($_GET['token'] ?? null) : $order->get_meta(PAYPAL_GATEWAY_META);
    $ticket = is_string($id) ? read_attempt(PAYPAL_TICKET . $id) : null;
    $tickets = paypal_tickets($order);
    if ($tickets === [] && $ticket === null) {
        return !is_attempt_id($order->get_meta(ATTEMPT_META));
    }
    if ($ticket === null || $ticket['order'] !== $order->get_id() || $ticket['state'] !== 'started' || !in_array($id, $tickets, true)) {
        return false;
    }
    if (!$returning) {
        return true;
    }

    // The webhook can win between this check and the HTTP request. Run the processor here
    // so the gateway never turns our refusal into a failed order and a customer notice.
    $refused = false;
    $observe = static function (mixed $response, array $arguments, string $url) use ($id, &$refused): mixed {
        if (is_wp_error($response) && $response->get_error_code() === 'tresen_payment_closed' && captured_order($arguments, $url) === $id) {
            $refused = true;
        }
        return $response;
    };
    add_filter('pre_http_request', $observe, PHP_INT_MAX, 3);
    try {
        PPCP::container()->get('wcgateway.order-processor')->process($order);
    } catch (RuntimeException $error) {
        if (!$refused) {
            throw $error;
        }
    } finally {
        remove_action('pre_http_request', $observe, PHP_INT_MAX);
    }
    return false;
}

/**
 * After an error, the gateway sends the customer to the checkout page of WordPress. WooCommerce
 * also builds the address of the confirmation page from that page, so both need a filter.
 */
function register_paypal_return(string $return_url): void
{
    $returning = static function (?WC_Order $order = null): bool {
        if (($_GET['wc-ajax'] ?? null) !== 'ppc-return-url' || !is_string($_GET['token'] ?? null)) {
            return false;
        }
        $ticket = read_attempt(PAYPAL_TICKET . $_GET['token']);
        return $ticket !== null && ($order === null || $ticket['order'] === $order->get_id());
    };
    add_filter('woocommerce_get_checkout_url', static fn(string $url): string => $returning() ? $return_url : $url);
    add_filter('woocommerce_get_return_url', static fn(string $url, ?WC_Order $order = null): string => $order !== null && $returning($order) ? shop_link($return_url, $order) : $url, 10, 2);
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

function issue_ticket(int $order_id, string $id, string $attempt): void
{
    $order = wc_get_order($order_id);
    // The ticket exists before the customer gets the link, so no capture can pass unseen.
    if (!$order instanceof WC_Order || !claim_attempt(PAYPAL_TICKET . $id, 'started')) {
        throw new RuntimeException('The payment could not be registered.');
    }
    if (!attach_order(PAYPAL_TICKET . $id, $order_id)) {
        move_attempt(PAYPAL_TICKET . $id, 'started', 'closed');
        throw new RuntimeException('The payment could not be attached to the order.');
    }
    $order->update_meta_data(PAYPAL_META, [...paypal_tickets($order), $id]);
    $order->save_meta_data();
    // A cancellation can run before the ticket exists, or while we save its ID.
    $current = fresh_order($order_id);
    if (!$current?->has_status(UNPAID) || $current->get_meta(ATTEMPT_META) !== $attempt
        || !in_array($id, paypal_tickets($current), true) || ticket_state($id) !== 'started') {
        move_attempt(PAYPAL_TICKET . $id, 'started', 'closed');
        throw new RuntimeException('The payment no longer belongs to this checkout.');
    }
    $current->update_meta_data(PAYPAL_GATEWAY_META, $id);
    $current->save();
}

/** @return list<string> The PayPal orders of this order, the oldest first. */
function paypal_tickets(WC_Order $order): array
{
    $ids = $order->get_meta(PAYPAL_META);
    return is_array($ids) ? array_values(array_filter($ids, is_string(...))) : [];
}

/** An unpaid order still needs all its tickets to check or stop a payment. */
function delete_old_ticket(string $id, int $cutoff): void
{
    global $wpdb;
    $name = PAYPAL_TICKET . $id;
    $ticket = read_attempt($name);
    if ($ticket === null || $ticket['time'] >= $cutoff) {
        return;
    }
    $order = $ticket['order'] === 0 ? null : fresh_order($ticket['order']);
    if ($order !== null && ($order->has_status([...UNPAID, 'trash']) || in_array($ticket['state'], ['asking', 'checking', 'doubtful'], true)
        || ($order->has_status('cancelled') && $ticket['state'] === 'finished'))) {
        return;
    }
    // A capture can take the ticket between the check and the deletion.
    $deleted = $wpdb->query($wpdb->prepare(
        "DELETE FROM {$wpdb->options} WHERE option_name = %s AND option_value = %s",
        ATTEMPT_OPTION . $name,
        $ticket['value'],
    ));
    if ($deleted === 1 && $order !== null) {
        $remaining = array_values(array_diff(paypal_tickets($order), [$id]));
        $remaining === [] ? $order->delete_meta_data(PAYPAL_META) : $order->update_meta_data(PAYPAL_META, $remaining);
        $order->save_meta_data();
    }
}

function ticket_state(string $id): ?string
{
    return read_attempt(PAYPAL_TICKET . $id)['state'] ?? null;
}

/** @return array{0?: string, 1?: string, 2?: string} The ID of the PayPal order, and the action if there is one. */
function paypal_path(string $url): array
{
    return preg_match(PAYPAL_ORDER, (string) parse_url($url, PHP_URL_PATH), $match) === 1 ? $match : [];
}

/** @param array<string, mixed> $arguments */
function captured_order(array $arguments, string $url): ?string
{
    $path = paypal_path($url);
    return ($arguments['method'] ?? '') === 'POST' && isset($path[2]) ? $path[1] : null;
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

/** @return null|array{string, string} The amount and the currency of the first capture. The gateway reads only this one. */
function captured_money(mixed $response): ?array
{
    $body = is_wp_error($response) ? null : json_decode(wp_remote_retrieve_body($response), true);
    $capture = $body['purchase_units'][0]['payments']['captures'][0] ?? null;
    return $capture === null ? null : [(string) ($capture['amount']['value'] ?? ''), (string) ($capture['amount']['currency_code'] ?? '')];
}

/** Puts the order on hold if PayPal captured other money than the order asks for. */
function hold_other_capture(WC_Order $order, string $value, string $currency): bool
{
    $total = paypal_amount((string) $order->get_total(), $order->get_currency());
    $money = paypal_amount($value, $currency);
    if ($money !== null && $money === $total) {
        return false;
    }
    hold_order($order, 'PayPal', $money ?? __('an unknown amount', 'tresen'), $total ?? __('an unknown amount', 'tresen'));
    return true;
}

/** Writes an amount in the units that PayPal uses, for example "19.99 EUR". Returns null if it is not clear. */
function paypal_amount(string $amount, string $currency): ?string
{
    // PayPal takes these currencies only without decimals, so the gateway rounds the total of the order.
    $decimals = in_array($currency, ['HUF', 'JPY', 'TWD'], true) ? 0 : 2;
    try {
        $units = minor_units($amount, $decimals);
    } catch (UnexpectedValueException) {
        return null;
    }
    return match (true) {
        $currency === '' => null,
        $decimals === 0 => "{$units} {$currency}",
        default => substr_replace(str_pad($units, 3, '0', STR_PAD_LEFT), '.', -2, 0) . " {$currency}",
    };
}

/** Marks the order as paid if PayPal has the money. A failed order also loses its open approvals. */
function confirm_paypal(WC_Order $order): bool
{
    return with_paypal_order($order, static fn(WC_Order $order): bool => end_tickets($order, $order->has_status(['failed', 'cancelled', 'trash'])));
}

/** Ends an unfinished payment. The order changes only after nobody can capture money for it. */
function cancel_paypal(WC_Order $order): bool
{
    // For an order of the WordPress checkout, there is no ticket that could stop an open approval.
    if (paypal_tickets($order) === [] && !is_attempt_id($order->get_meta(ATTEMPT_META))) {
        return false;
    }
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
    // If the merchant cancels a paid order, a refund is the task of the merchant.
    return $order !== null && (!$order->has_status(['pending', 'failed', 'cancelled', 'trash']) || $order->get_date_paid() !== null || $task($order));
}

/** WooCommerce can keep an order in memory, but another request can change it at any time. */
function fresh_order(int $id): ?WC_Order
{
    clean_post_cache($id);
    // HPOS caches the database rows separately from the order object.
    $container = wc_get_container();
    $container->get(OrderCache::class)->remove($id);
    $cleared = $container->get(OrdersTableDataStore::class)->clear_cached_data([$id]);
    // HPOS only clears metadata for rows it found in the cache.
    if (!$cleared[$id]) {
        $container->get(OrdersTableDataStoreMeta::class)->clear_cached_data([$id]);
    }
    $order = wc_get_order($id);
    if (!$order instanceof WC_Order) {
        return null;
    }
    $order->read_meta_data(true);
    return $order;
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
        if (fresh_order($order->get_id())?->has_status(PAYPAL_UNSETTLED) === false) {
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
    $patience = in_array($ticket['state'], ['asking', 'checking'], true) ? PAYMENT_PATIENCE : DOUBT_PATIENCE;
    // PayPal said that it has the money. An old answer without a capture must not hide that.
    $reported = in_array($ticket['state'], ['finished', 'checking'], true);
    $asking = $reported ? 'checking' : 'asking';
    if ($ticket['time'] >= time() - $patience || !replace_attempt($name, $ticket, $asking, $ticket['order'])) {
        return false;
    }
    $next = $reported ? 'finished' : 'doubtful';
    try {
        $paypal = paypal_order($id);
        if ($paypal !== null && has_money($paypal)) {
            // From now on, an older answer without the capture must not hide the money.
            $next = 'finished';
            if ($asking !== 'checking' && !move_attempt($name, $asking, 'checking')) {
                throw new RuntimeException('The ticket did not change.');
            }
            $asking = 'checking';
            $current = fresh_order($order->get_id()) ?? throw new RuntimeException('The order is gone.');
            if ($current->has_status('trash')) {
                wc_get_logger()->error('PayPal has money for an order in the trash. Check the payment, then restore the order or refund it.', ['source' => 'tresen', 'order' => $order->get_id()]);
                return false;
            }
            if ($current->has_status(PAYPAL_UNSETTLED)) {
                // The gateway compares the amount before it accepts the payment.
                PPCP::container()->get('wcgateway.order-processor')->process_captured_and_authorized($current, $paypal);
                if (fresh_order($order->get_id())?->has_status(PAYPAL_UNSETTLED) !== false) {
                    // The cart of the customer stays locked until the merchant changes the order.
                    wc_get_logger()->error('PayPal has money for an unpaid order. Check the payment and change the order status.', ['source' => 'tresen', 'order' => $order->get_id()]);
                    return false;
                }
            }
        } elseif ($reported && ($paypal === null || captures($paypal) === [])) {
            wc_get_logger()->error('PayPal reported a capture but does not show it. Check the payment and change the order status.', ['source' => 'tresen', 'order' => $order->get_id()]);
            return false;
        } elseif ($paypal !== null && $paypal->status()->is('COMPLETED') && captures($paypal) === []) {
            // A completed order has a capture, so this answer is not complete.
            return false;
        } else {
            $next = $paypal === null || $paypal->status()->is('COMPLETED') ? 'closed' : 'started';
        }
    } finally {
        move_attempt($name, $asking, $next);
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

/** @return list<object> */
function captures(object $paypal): array
{
    $captures = [];
    foreach ($paypal->purchase_units() as $unit) {
        array_push($captures, ...array_values($unit->payments()?->captures() ?? []));
    }
    return $captures;
}

function has_money(object $paypal): bool
{
    foreach (captures($paypal) as $capture) {
        if ($capture->status()->is('COMPLETED') || $capture->status()->is('PENDING') || $capture->status()->is('PARTIALLY_REFUNDED')) {
            return true;
        }
    }
    return false;
}
