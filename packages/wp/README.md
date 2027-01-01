# Tresen for WordPress

The WordPress part of Tresen. It needs WooCommerce 11.3.1 or newer and PHP 8.2 or newer.

## Install

The plugin is a normal WordPress plugin and ships as a ZIP.

1. Download `tresen-0.2.2.zip` from [the release on GitHub](https://github.com/pmochine/tresen/releases/tag/v0.2.2).
   To build it yourself, run `pnpm zip:wp` in the repository with the PHP ZIP extension enabled.
2. In WordPress, open **Plugins > Add Plugin > Upload Plugin**. Upload the ZIP and activate Tresen.
   WooCommerce must be active first.
3. Add your shop origin and confirmation page to `wp-config.php`.
   Replace the example addresses below.

```php
define('TRESEN_ORIGINS', ['https://shop.example']);
define('TRESEN_RETURN_URL', 'https://shop.example/checkout/complete');
```

Use lowercase for the origin. Leave out the path, trailing slash and default port.
Use HTTPS outside local development.

Then open **WooCommerce > Tresen**. This page shows if the setup is complete and which order came last through Tresen.

## Languages

The plugin speaks English and German. WordPress picks the language of your site or of your profile.
To add a language, copy `languages/tresen-de_DE.l10n.php`, translate the texts on the right, and add the file to `zip.php`.

## Update

WordPress shows a new version on its plugin page, like for every other plugin. To find it, WordPress asks GitHub about twice a day. The request does not contain the address of your site.

Read the release notes before you update. If a release changes the protocol between the plugin and the npm packages, the notes say so. Then pause checkout and deploy the matching packages at the same time, because the shop refuses orders if the two do not fit together. For this reason, leave automatic updates off for Tresen.

Your shop cannot take orders while the plugin is deactivated.

### Move from version 0.1.0

Version 0.1.0 was a [must-use plugin](https://developer.wordpress.org/advanced-administration/plugins/mu-plugins/), so WordPress never showed updates for it.

1. Pause checkout.
2. Upload the new ZIP and activate Tresen. A message says that the old copy still runs.
3. Delete `wp-content/mu-plugins/tresen.php` and the directory `wp-content/mu-plugins/tresen`.
4. Make sure that **WooCommerce > Tresen** shows the new version. Then reopen checkout.

Your constants, orders and saved checkout requests stay as they are.

## Limit requests with nginx

Anyone can create entries in the checkout registry, and the payment routes ask the payment provider. Limit these routes for every HTTP method, because WordPress lets a request name another method in a header or in the address.
This example shares one [rate limit](https://nginx.org/en/docs/http/ngx_http_limit_req_module.html) per IP address.
It assumes WordPress runs at the site root with the usual REST paths.

```nginx
# In http
map "$request_method:$uri:$arg_rest_route" $tresen_client {
    default "";
    ~*^[A-Z]+:/(index\.php/)?wp-json/(tresen/v1/(attempt|order(/confirm|/cancel)?)|wc/store(/v[0-9]+)?/checkout)/?: $binary_remote_addr;
    ~*^[A-Z]+:[^:]*:.+$ $binary_remote_addr;
    ~*^POST:/(index\.php)?: $binary_remote_addr;
}
limit_req_zone $tresen_client zone=tresen:10m rate=2r/s;

# In the WordPress server block
limit_req zone=tresen burst=10 nodelay;
limit_req_status 429;
```

The last two lines cover the addresses with `rest_route`. The limit slows down simple abuse, but it does not replace a firewall. Without nginx, set the same limit in your firewall or at your host.

Adjust the limits to your traffic. Test with `nginx -t` before you reload nginx.

## What it does

| File | Purpose |
|---|---|
| `cors.php` | Lets your shop start a cart from another domain. WooCommerce handles the rest of CORS. |
| `returns.php` | Sends customers of your shop from the WordPress confirmation page back to your shop. Other orders stay on WordPress. |
| `status.php` | Adds `GET /wp-json/tresen/v1/version` and `POST /wp-json/tresen/v1/order`. |
| `attempts.php` | Remembers every checkout request, so a lost reply never leads to a second order. |
| `stripe.php` | Confirms or cancels card payments of the plugin "WooCommerce Stripe Payment Gateway" without a delay. It also finds payments that the gateway could not save. It needs version 11.3.0 or newer. |
| `paypal.php` | Protects payments of the plugin "WooCommerce PayPal Payments". It links the webhook to the order and blocks new captures after cancellation. If a capture was already running, the cart stays locked until the result is clear. The gateway records late payments so the merchant can refund them. The tests use version 4.2.3. |
| `updates.php` | Shows new releases from GitHub on the plugin page of WordPress. |
| `admin.php` | Adds the page **WooCommerce > Tresen**. |
| `payments.php` | Adds `POST /wp-json/tresen/v1/order/confirm` and `/cancel`, and asks the payment provider before WooCommerce cancels an unpaid order. |

An origin in `TRESEN_ORIGINS` is also trusted by other parts of WordPress that use `allowed_http_origins`. So list only domains that you control.

For an order in the trash, `/order`, `/order/confirm` and `/order/cancel` use the
same checks as cancellation to end open Stripe and PayPal payments. The order
stays in the trash. The routes return `cancelled` when the payment is clear
and no money was taken. They return `503` if the provider may still take money,
already has money or cannot give a clear answer. For an order in the trash with
any payment method other than bank transfer, Stripe or PayPal, they always
return `503`.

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
