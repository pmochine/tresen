# Tresen

**Tresen** (TRAY-zen), German, noun: the counter where you order, chat, and pay.

Headless checkout for WooCommerce, built on the official Store API. You build the shop. Tresen handles the counter: cart, payment and order checks.

**Pre-release (0.1.0-alpha.1).** Nothing has been published yet.
One shop uses Tresen. No customer has paid through it yet. You can try the [example shop](examples/nuxt/README.md) locally.

## What you need

- WordPress with WooCommerce 11.3.1 or later and PHP 8.2 or later.
- The [Tresen must-use plugin](packages/wp/README.md). Install it from a ZIP.
  Use the same version as the npm packages.
- The [TypeScript core](packages/core/README.md). It works without a framework.
- For Nuxt, use Nuxt 4.7 or later in the 4.x series and Vue 3.5 or later in the 3.x series.
  The [Nuxt module](packages/nuxt/README.md) needs browser storage and Web Locks.
  Use HTTPS or localhost.

Once published, install both packages in your Nuxt app.

```sh
pnpm add @tresen/nuxt @tresen/core
```

To work from source, use Node.js 26 or later and pnpm 12.29.0.
The PHP tests need Composer and PHP 8.4.1 or later. The ZIP build needs PHP with the ZIP extension.

If saved browser data is damaged, Tresen reports `session-damaged`. Check any
open payment before [starting again](packages/nuxt/README.md#damaged-browser-storage).

## Payment tests

| Method or event | What we have tested |
|---|---|
| Bank transfer | Automated tests |
| Stripe card | Automated tests, including 3D Secure |
| PayPal | Automated tests. We also made a payment by hand in test mode. |
| Google Pay via Stripe | Automated wallet tests. We also made a payment by hand in test mode. |
| Apple Pay via Stripe | We opened the wallet by hand. We have not made a payment. |
| PayPal webhook delivery | Untested |

Tresen is an independent project. It is not affiliated with or endorsed by Automattic or WooCommerce.

## License

MIT
