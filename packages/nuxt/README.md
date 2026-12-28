# @tresen/nuxt

The Nuxt module of [Tresen](https://github.com/pmochine/tresen), a headless checkout for WooCommerce.
It gives you composables for the cart, the checkout and the confirmation page, and it keeps the cart in step across tabs.

> This is an early version, so the interface can still change. To look around first, try the [example shop](https://github.com/pmochine/tresen/tree/main/examples/nuxt).

## Install

```sh
pnpm add @tresen/nuxt @tresen/core
```

You also need the [WordPress plugin](https://github.com/pmochine/tresen/blob/main/packages/wp/README.md) in the same version.
[Getting started](https://github.com/pmochine/tresen/blob/main/docs/getting-started.md) leads you to your first test order.

## Composables

Nuxt imports them for you. Call actions only in the browser. During server rendering, the cart is `null`.

| Composable | Use it for |
|---|---|
| `useTresenCart()` | The cart, coupons, addresses and shipping |
| `useTresenCheckout()` | Placing an order and continuing an open payment |
| `useTresenOrder()` | The confirmation page |
| `useTresenCard()` | The [card field](https://github.com/pmochine/tresen/blob/main/docs/payments.md#card) of Stripe |
| `useTresenWallet()` | [Apple Pay and Google Pay](https://github.com/pmochine/tresen/blob/main/docs/payments.md#apple-pay-and-google-pay) |

## Cart actions

| Action | What it does |
|---|---|
| `refresh()` | Read the cart again. |
| `add(productId, quantity)` | Add a product or variation. |
| `update({ key, previous, quantity })` | Change a line. Pass the quantity the customer saw as `previous`. |
| `remove({ key, previous })` | Remove that line. |
| `customer({ billing, shipping })` | Save both addresses and get rates. |
| `destination({ country, state?, postcode?, city? })` | Quote shipping using the same partial destination for billing and shipping. |
| `shipping(packageId, rateId)` | Select a rate for one parcel. |
| `applyCoupon(code)`, `removeCoupon(code)` | Apply or remove a coupon. |

Each action returns a result. Check `result.ok` first, then `result.error.code`.
[Handle errors](https://github.com/pmochine/tresen/blob/main/docs/orders-and-recovery.md#handle-errors) lists the codes that need your attention.

Each item has an SKU that can be empty, a plain-text first image or `null`, and
the unit price. Use `subtotal` for the line before discounts and `total` for the
line after discounts. Both give the net amount and tax.

## More

- [Payments](https://github.com/pmochine/tresen/blob/main/docs/payments.md)
- [Orders and recovery](https://github.com/pmochine/tresen/blob/main/docs/orders-and-recovery.md)
- [Security policy](https://github.com/pmochine/tresen/blob/main/SECURITY.md)
