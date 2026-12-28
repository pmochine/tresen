# @tresen/browser

[Tresen](https://github.com/pmochine/tresen), a headless checkout for WooCommerce, for plain JavaScript and every framework.
It keeps the cart and the checkout in step across tabs and saves them in the browser. The packages for Nuxt and React are built on it.

> This is an early version, so the interface can still change. To look around first, try the [example shops](https://github.com/pmochine/tresen/blob/main/examples/README.md).

## Install

```sh
pnpm add @tresen/browser @tresen/core
```

You also need the [WordPress plugin](https://github.com/pmochine/tresen/blob/main/packages/wp/README.md) in the same version.
[The JavaScript guide](https://github.com/pmochine/tresen/blob/main/docs/javascript.md) shows a first order and explains the shop object.

## Functions

| Function | What it returns |
|---|---|
| `createShop({ backend })` | The shop with `get()`, `subscribe()`, `start()` and the actions in `cart`, `checkout` and `order` |
| `createCard(stripeKey, options?)` | The [card field](https://github.com/pmochine/tresen/blob/main/docs/payments.md#card) of Stripe with `mount(element)`, `payment()` and `destroy()` |
| `createWallet(shop, stripeKey, element, approve, options?)` | The buttons of [Apple Pay and Google Pay](https://github.com/pmochine/tresen/blob/main/docs/payments.md#apple-pay-and-google-pay) in `element`, with `destroy()` |

Use one WordPress address and one Stripe key per page, because all shops on a page share the saved cart.

All three have `get()` for the current state and `subscribe(listener)` for changes.
The [cart actions](https://github.com/pmochine/tresen/blob/main/packages/nuxt/README.md#cart-actions) are the same as in the Nuxt module.

## More

- [Payments](https://github.com/pmochine/tresen/blob/main/docs/payments.md)
- [Orders and recovery](https://github.com/pmochine/tresen/blob/main/docs/orders-and-recovery.md)
- [Security policy](https://github.com/pmochine/tresen/blob/main/SECURITY.md)
