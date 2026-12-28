<?php

declare(strict_types=1);

namespace Automattic\WooCommerce\StoreApi\Exceptions {
    final class RouteException extends \Exception
    {
        public function __construct(public string $error_code, string $message, int $status = 400)
        {
            parent::__construct($message, $status);
        }
    }
}

namespace {
    /** The options table in memory, with the MySQL functions that the plugin uses. */
    final class FakeDatabase
    {
        public string $options = 'wp_options';
        private Pdo\Sqlite $database;

        public function __construct()
        {
            $this->database = new Pdo\Sqlite('sqlite::memory:');
            $this->database->createFunction('SUBSTRING_INDEX', static fn(string $text, string $delimiter, int $count): string => implode($delimiter, array_slice(explode($delimiter, $text), 0, $count)));
            $this->database->exec('CREATE TABLE wp_options (option_name TEXT UNIQUE, option_value TEXT, autoload TEXT)');
        }

        public function prepare(string $sql, mixed ...$values): string
        {
            return vsprintf($sql, array_map(fn(mixed $value): mixed => is_int($value) ? $value : $this->database->quote($value), $values));
        }

        public function esc_like(string $text): string { return $text; }

        public function query(string $sql): int
        {
            $sql = str_replace(['INSERT IGNORE', 'AS UNSIGNED'], ['INSERT OR IGNORE', 'AS INTEGER'], $sql);
            return (int) $this->database->exec($sql);
        }

        public function get_col(string $sql): array
        {
            return $this->database->query(str_replace('AS UNSIGNED', 'AS INTEGER', $sql))->fetchAll(PDO::FETCH_COLUMN);
        }

        public function get_var(string $sql): ?string
        {
            $value = $this->database->query($sql)->fetchColumn();
            return $value === false ? null : (string) $value;
        }
    }

    final class WC_Stripe_API
    {
        /** @var list<string> */
        public static array $requests = [];
        /** @var array<string, object> Answers by request. A closure can change other answers first. */
        public static array $answers = [];

        public static function request(array $body, string $path, string $method = 'POST'): object
        {
            self::$requests[] = "{$method} {$path}";
            [$path] = explode('?', $path);
            $answer = self::$answers["{$method} {$path}"] ?? throw new RuntimeException('offline');
            return $answer instanceof Closure ? $answer() : $answer;
        }
    }

    final class WC_Stripe_Helper
    {
        private const array DECIMALS = ['JPY' => 0, 'KWD' => 3];

        public static function get_stripe_amount(string $total, string $currency): int
        {
            $amount = (int) round((float) $total * 10 ** (self::DECIMALS[$currency] ?? 2));
            // Stripe wants a zero as the third decimal.
            return $currency === 'KWD' ? $amount - $amount % 10 : $amount;
        }

        public static function get_woocommerce_amount_from_stripe_amount(int $amount, string $currency): string
        {
            $decimals = self::DECIMALS[strtoupper($currency)] ?? 2;
            return number_format($amount / 10 ** $decimals, $decimals, '.', '');
        }
    }

    final class WC_Stripe_Order_Helper
    {
        public static bool $locked = false;
        /** The status that a webhook sets while the request waits for the lock. */
        public static ?string $webhook = null;
        public static bool $deleted = false;
        public static ?string $intent = 'pi_1';
        public static int $unlocked = 0;

        public static function get_instance(): self { return new self(); }
        public function lock_order_payment(WC_Order $order): bool { return self::$locked; }
        public function unlock_order_payment(WC_Order $order): void { self::$unlocked++; }
        public function get_uncached_order(WC_Order $order): ?WC_Order
        {
            if (self::$deleted) {
                Fake::$orders = [];
            }
            $current = Fake::$orders[$order->get_id()] ?? null;
            self::$webhook === null || $current->update_status(self::$webhook);
            return $current;
        }
        public function get_stripe_intent_id(WC_Order $order): ?string { return self::$intent; }
        public function add_payment_intent_to_order(string $intent, WC_Order $order): void { self::$intent = $intent; }
    }

    final class WC_Stripe
    {
        public static function get_instance(): self { return new self(); }
        public function get_main_stripe_gateway(): self { return $this; }
        public function process_order_for_confirmed_intent(WC_Order $order, string $intent, bool $save): void
        {
            $status = WC_Stripe_API::$answers["GET payment_intents/{$intent}"]->status;
            $order->update_status($status === 'requires_capture' ? 'on-hold' : 'processing');
        }
    }

    function wc_get_logger(): object
    {
        return new class {
            public function error(string $message, array $context = []): void {}
        };
    }
}
