<?php

declare(strict_types=1);

// Small stand-ins for WordPress and WooCommerce. The contract tests use the real ones.

require_once __DIR__ . '/stripe-fakes.php';
require_once __DIR__ . '/paypal-fakes.php';

define('ABSPATH', __DIR__);

final class Fake
{
    /** @var array<string, list<array{callable, int}>> */
    public static array $hooks = [];
    /** @var array<string, array<string, mixed>> */
    public static array $routes = [];
    /** @var array<int, object> */
    public static array $orders = [];
    public static ?WC_Order $cachedOrder = null;
    public static ?WC_Order $cachedRow = null;
    public static ?WC_Order $cachedMeta = null;
    public static bool $received_page = false;
    public static int $order_received = 0;
    public static int $decimals = 2;
    public static bool $admin = true;
    /** The answer of the next request to GitHub. */
    public static mixed $answer = null;
    /** @var list<array{string, array<string, mixed>}> */
    public static array $asked = [];

    public static function reset(): void
    {
        self::$hooks = self::$routes = self::$orders = [];
        self::$cachedOrder = self::$cachedRow = self::$cachedMeta = null;
        self::$received_page = false;
        self::$order_received = 0;
        self::$decimals = 2;
        self::$admin = true;
        self::$answer = null;
        self::$asked = [];
        $_GET = [];
    }
}

class WC_Order
{
    public function __construct(
        private int $id = 7,
        private string $key = 'wc_order_secret',
        private string $status = 'processing',
        private string $total = '19.99',
        private ?object $date_paid = null,
        private array $meta = [],
        private string $gateway = 'bacs',
        private string $currency = 'EUR',
    ) {
        // With only an ID, WooCommerce reads the saved order.
        $this->saved = func_num_args() === 1 ? Fake::$cachedRow ?? Fake::$cachedMeta ?? Fake::$orders[$id] ?? null : null;
    }

    private ?WC_Order $saved;
    /** @var list<string> */
    public array $notes = [];

    public function get_id(): int { return $this->id; }
    public function get_order_key(): string { return $this->key; }
    public function get_status(): string { return $this->saved?->get_status() ?? $this->status; }
    public function get_total(): string { return $this->total; }
    public function get_meta(string $name): mixed { return $this->saved ? $this->saved->get_meta($name) : $this->meta[$name] ?? ''; }
    public function update_meta_data(string $name, mixed $value): void { $this->meta[$name] = $value; }
    public function delete_meta_data(string $name): void { unset($this->meta[$name]); }
    public function get_date_paid(): ?object { return $this->date_paid; }
    public function get_date_created(): DateTimeImmutable { return new DateTimeImmutable('@1000000'); }
    public function get_currency(): string { return $this->currency; }
    public function add_order_note(string $note): void { $this->notes[] = $note; }
    public function get_payment_method(): string { return $this->gateway; }
    public function has_status(string|array $status): bool { return in_array($this->get_status(), (array) $status, true); }
    public function update_status(string $status, string $note = ''): void { $this->saved ? $this->saved->update_status($status) : $this->change_status($status); }
    private function change_status(string $status): void
    {
        [$before, $this->status] = [$this->status, $status];
        $before === $status || do_action('woocommerce_order_status_changed', $this->id, $before, $status, $this);
    }
    /** Like the real method: the filter gets this object, and an empty list stops the payment. */
    public function payment_complete(): void
    {
        if ($this->has_status(apply_filters('woocommerce_valid_order_statuses_for_payment_complete', ['on-hold', 'pending', 'failed', 'cancelled'], $this))) {
            $this->date_paid ??= new DateTimeImmutable();
            $this->update_status('processing');
        }
    }
    public function save(): void {}
    public function save_meta_data(): void {}
    public function read_meta_data(bool $force): void {}
    public function needs_payment(): bool { return $this->status === 'pending'; }
}

final class WC_Order_Refund
{
}

final class WP_REST_Request
{
    public function __construct(
        private mixed $body = null,
        private ?string $origin = null,
        private string $method = 'POST',
        private string $route = '/wc/store/v1/checkout',
    ) {
    }

    public function get_method(): string { return $this->method; }
    public function get_route(): string { return $this->route; }
    public function get_param(string $name): mixed { return $this->body[$name] ?? null; }
    public function get_header(string $name): ?string { return $name === 'origin' ? $this->origin : null; }
    public function get_json_params(): mixed { return $this->body; }
}

final class WP_Error
{
    public function __construct(private string $code, public string $message = '', public array $data = [])
    {
    }

    public function get_error_code(): string { return $this->code; }
}

final class WP_REST_Response
{
    /** @var array<string, string> */
    public array $headers = [];

    public function __construct(public mixed $data, public int $status)
    {
    }

    public function header(string $name, string $value): void { $this->headers[$name] = $value; }
}

function add_filter(string $hook, callable $callback, int $priority = 10, int $arguments = 1): void { Fake::$hooks[$hook][] = [$callback, $priority]; }
function remove_action(string $hook, callable $callback, int $priority = 10): void
{
    Fake::$hooks[$hook] = array_values(array_filter(Fake::$hooks[$hook] ?? [], static fn(array $entry): bool => $entry[0] !== $callback));
}
function add_action(string $hook, callable $callback, int $priority = 10, int $arguments = 1): void { add_filter($hook, $callback, $priority); }

function apply_filters(string $hook, mixed $value, mixed ...$arguments): mixed
{
    foreach (Fake::$hooks[$hook] ?? [] as [$callback]) {
        $value = $callback($value, ...$arguments);
    }
    return $value;
}

function do_action(string $hook, mixed ...$arguments): void
{
    foreach (Fake::$hooks[$hook] ?? [] as [$callback]) {
        $callback(...$arguments);
    }
}

/** @param array{status: int, body: string} $response */
function wp_remote_retrieve_response_code(array $response): int { return $response['status']; }
function wp_remote_retrieve_body(array $response): string { return $response['body']; }
function is_wp_error(mixed $value): bool { return $value instanceof WP_Error; }

/** @param array<string, mixed> $arguments */
function wp_remote_get(string $url, array $arguments): mixed
{
    Fake::$asked[] = [$url, $arguments];
    return Fake::$answer;
}
function wc_get_orders(array $query): array { return []; }

/** @param array<string, mixed> $options */
function register_rest_route(string $namespace, string $path, array $options): void { Fake::$routes[$namespace . $path] = $options; }
function current_user_can(string $capability): bool { return Fake::$admin && $capability === 'manage_options'; }
function __(string $text, string $domain): string { return $text; }
function esc_html__(string $text, string $domain): string { return esc_html($text); }
function esc_html(string $text): string { return htmlspecialchars($text, ENT_QUOTES); }
function is_order_received_page(): bool { return Fake::$received_page; }
function get_query_var(string $name): mixed { return $name === 'order-received' ? Fake::$order_received : ''; }
function wc_get_order(int $id): object|false { return Fake::$cachedOrder ?? Fake::$cachedRow ?? Fake::$cachedMeta ?? Fake::$orders[$id] ?? false; }
function wc_get_container(): object
{
    return new class {
        public function get(string $class): object
        {
            return match ($class) {
                Automattic\WooCommerce\Caches\OrderCache::class => new class {
                    public function remove(int $id): void { Fake::$cachedOrder = null; }
                },
                Automattic\WooCommerce\Internal\DataStores\Orders\OrdersTableDataStore::class => new class {
                    public function clear_cached_data(array $ids): array
                    {
                        $found = Fake::$cachedRow !== null;
                        if ($found) {
                            Fake::$cachedRow = Fake::$cachedMeta = null;
                        }
                        return array_fill_keys($ids, $found);
                    }
                },
                Automattic\WooCommerce\Internal\DataStores\Orders\OrdersTableDataStoreMeta::class => new class {
                    public function clear_cached_data(array $ids): void { Fake::$cachedMeta = null; }
                },
            };
        }
    };
}
function clean_post_cache(int $id): void {}
function wc_get_price_decimals(): int { return Fake::$decimals; }

foreach (['config', 'cors', 'returns', 'status', 'attempts', 'stripe', 'paypal', 'payments', 'updates', 'admin'] as $file) {
    require_once dirname(__DIR__) . "/includes/{$file}.php";
}
