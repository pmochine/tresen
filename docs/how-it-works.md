# How it works

Your customers see only your shop. WooCommerce stays in the back and keeps doing what it does well. Tresen connects the two and looks after the payment.

- [Who does what](#who-does-what)
- [What happens when a customer orders](#what-happens-when-a-customer-orders)
- [Why the cart locks](#why-the-cart-locks)
- [What stays in WooCommerce](#what-stays-in-woocommerce)
- [What Tresen does not do](#what-tresen-does-not-do)

## Who does what

| Part | Where it runs | What it does |
|---|---|---|
| Your shop | Browser | Shows products, forms, texts and the confirmation page. You build it. |
| [`@tresen/nuxt`](../packages/nuxt/README.md) | Browser | Gives you composables. |
| [`@tresen/react`](../packages/react/README.md) | Browser | Gives you hooks. |
| [`@tresen/browser`](../packages/browser/README.md) | Browser | Keeps the cart in step across tabs and saves the session. Nuxt and React use it, and you can use it directly. |
| [`@tresen/core`](../packages/core/README.md) | Browser | Talks to WooCommerce and runs the checkout. It needs no framework. |
| [Tresen plugin](../packages/wp/README.md) | WordPress | Remembers every checkout request, checks orders with the payment provider and sends customers back to your shop. |

The cart uses the official [Store API](https://developer.woocommerce.com/docs/apis/store-api/) of WooCommerce. That is the public interface for carts and checkouts.

## What happens when a customer orders

```mermaid
sequenceDiagram
  autonumber
  participant S as Your shop
  participant T as Tresen
  participant W as WooCommerce
  participant P as Payment provider
  S->>T: submit() with the total the customer saw
  T->>W: Is this still the same cart and total?
  W-->>T: Yes
  Note over T: Lock the cart in every tab
  T->>W: Send the order once
  W->>P: Start the payment
  P-->>W: Answer
  T->>W: Check the order
  W-->>T: Status of the order
  T-->>S: paid, failed, unknown ...
```

For cards and wallets, the browser also talks to Stripe directly. It sends the card data there before the order, and it shows the approval of the bank (3D Secure) after it.

If the items or the total changed in the meantime, no order is placed. You show the new total, and the customer confirms again. In the last moment before the order, the server still refuses a higher total, but it accepts a lower one.

## Why the cart locks

**Uncertainty never authorizes another payment.**

Connections break at the worst moment. A customer pays, the reply gets lost, and the page shows an error. If the shop then offers "Pay again", the customer may pay twice.

Tresen treats a lost reply as "unknown" and not as "failed". The cart stays locked in every tab until WordPress or the payment provider gives a clear answer. The customer can check again or cancel. [Orders and recovery](orders-and-recovery.md) shows how to build that.

## What stays in WooCommerce

Products, prices, stock, taxes, coupons, shipping rates, orders and order emails stay where they are. You keep managing them in the WordPress dashboard.

One thing changes: customers no longer see the WordPress confirmation page. Plugins that run code there, for example for tracking, do not run for these orders. [The plugin guide](../packages/wp/README.md#before-you-use-a-payment-method) explains this.

## What Tresen does not do

Tresen 0.1 is made for guest orders of physical products. These things are not supported:

- Customer accounts and saved payment methods
- Subscriptions
- A product catalog, search or stock sync. Read products with the Store API, as the [example shop](../examples/nuxt/app/pages/index.vue) does.
- Finished pages, translations, consent banners and legal texts. They belong to your shop.

---

← [Getting started](getting-started.md) · [Payments](payments.md) →
