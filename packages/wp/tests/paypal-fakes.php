<?php

declare(strict_types=1);

namespace WooCommerce\PayPalCommerce\ApiClient\Entity {
    /** The gateway writes every amount in this way before it sends or compares it. */
    final class Money
    {
        public function __construct(private float $value, private string $currency)
        {
        }

        public function value_str(): string
        {
            return in_array($this->currency, ['HUF', 'JPY', 'TWD'], true) ? (string) round($this->value) : number_format($this->value, 2, '.', '');
        }
    }
}

namespace WooCommerce\PayPalCommerce {
    final class PPCP
    {
        /** The status of the PayPal order and of its capture. An exception replaces the answer. */
        public static string|\Exception $status = 'CREATED';
        public static ?string $capture = null;
        /** The answer of the server if there is no PayPal order in it. */
        public static ?array $failure = null;
        /** @var list<string> */
        public static array $calls = [];
        public static ?\Closure $process = null;
        /** Runs while the gateway asks PayPal for the order. */
        public static ?\Closure $reading = null;
        /** Runs before the gateway writes the payment into the order. */
        public static ?\Closure $settling = null;

        public function process(\WC_Order $order): void
        {
            self::$calls[] = 'process';
            (self::$process)();
        }

        public static function container(): self { return new self(); }
        public function get(string $service): self { return $this; }

        public function order(string $id): object
        {
            self::$calls[] = "read {$id}";
            self::$reading === null || (self::$reading)();
            if (self::$failure !== null) {
                do_action('http_api_debug', self::$failure, 'response', 'Requests', [], "https://api-m.sandbox.paypal.com/v2/checkout/orders/{$id}");
                // The gateway uses this code for a missing order and for every empty answer.
                throw new \RuntimeException('Could not retrieve order.', 404);
            }
            if (self::$status instanceof \Exception) {
                throw self::$status;
            }
            return new PayPalObject(self::$status, self::$capture);
        }

        public function process_captured_and_authorized(\WC_Order $order, object $paypal): void
        {
            self::$calls[] = 'settle';
            self::$settling === null || (self::$settling)();
            // The gateway does not change the order for a partial refund.
            if (self::$capture !== 'PARTIALLY_REFUNDED') {
                $order->update_status(self::$capture === 'PENDING' ? 'on-hold' : 'processing');
            }
        }
    }

    /** Stands for the order, its units, its payments and its captures. */
    final class PayPalObject
    {
        public function __construct(private string $status, private ?string $capture = null)
        {
        }

        public function status(): self { return $this; }
        public function is(string $status): bool { return $this->status === $status; }
        public function purchase_units(): array { return [$this]; }
        public function payments(): ?self { return $this->capture === null ? null : $this; }
        public function captures(): array { return [new self((string) $this->capture)]; }
    }
}
