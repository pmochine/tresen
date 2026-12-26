# @tresen/wp

The WordPress part of Tresen. It needs WooCommerce 11.3.1 or newer and PHP 8.2 or newer.

## Install

1. Copy `tresen.php` and the `tresen` directory to `wp-content/mu-plugins`.
2. Add the addresses of your shop to `wp-config.php`:

```php
define('TRESEN_ORIGINS', ['https://shop.example']);
define('TRESEN_RETURN_URL', 'https://shop.example/checkout/complete');
```

Write an origin exactly as the browser sends it: lowercase, without a path and without the default port. If a value is missing or wrong, its feature turns off and the WordPress dashboard shows what to correct.

## What it does

| File | Purpose |
|---|---|
| `cors.php` | Lets your shop start a cart from another domain. WooCommerce handles the rest of CORS. |
| `returns.php` | Sends customers of your shop from the WordPress confirmation page back to your shop. Other orders stay on WordPress. |
| `status.php` | Adds `GET /wp-json/tresen/v1/version` and `POST /wp-json/tresen/v1/order`. |
| `attempts.php` | Remembers every checkout request, so a lost reply never leads to a second order. Limit the rate of `POST /wp-json/tresen/v1/attempt` and `POST /wp-json/wc/store/v1/checkout` in your web server, because everybody can create entries with them. |
| `stripe.php` | Confirms or cancels card payments of the plugin "WooCommerce Stripe Payment Gateway" without a delay. It also finds payments that the gateway could not save. It needs version 11.3.0 or newer. |
| `paypal.php` | Protects payments of the plugin "WooCommerce PayPal Payments". It links the webhook to the order and blocks new captures after cancellation. If a capture was already running, the cart stays locked until the result is clear. The gateway records late payments so the merchant can refund them. The tests use version 4.2.3. |
| `payments.php` | Adds `POST /wp-json/tresen/v1/order/confirm` and `/cancel`, and asks the payment provider before WooCommerce cancels an unpaid order. |

An origin in `TRESEN_ORIGINS` is also trusted by other parts of WordPress that use `allowed_http_origins`. So list only domains that you control.

## Before you use a payment method

Some plugins run code on the WordPress confirmation page, for example with the `woocommerce_thankyou` hook. Customers of your shop do not see this page, so that code does not run for them. The direct bank transfer shows its bank details there. WooCommerce also sends them by email. If you want them on the confirmation page of your shop, show them there yourself.

If WooCommerce has no page for its checkout, customers do not return to your shop. You assign this page in the WooCommerce settings.

## Add fields to the order status

```php
add_filter('tresen_order_status', function (array $extra, WC_Order $order): array {
    return [...$extra, 'item_count' => $order->get_item_count()];
}, 10, 2);
```

Do not add personal data. Everybody who has the confirmation link can read the answer.
