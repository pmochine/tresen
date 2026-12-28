# @tresen/react

React hooks for [Tresen](https://github.com/pmochine/tresen), a headless checkout for WooCommerce.
They work in Next.js, in TanStack Start and in other React apps.

> This is an early version, so the interface can still change. To look around first, try the [example shops](https://github.com/pmochine/tresen/blob/main/examples/README.md).

## Install

```sh
pnpm add @tresen/react @tresen/core
```

You also need the [WordPress plugin](https://github.com/pmochine/tresen/blob/main/packages/wp/README.md) in the same version.
[The React guide](https://github.com/pmochine/tresen/blob/main/docs/react.md) leads you to your first test order.

## Provider

Put `<TresenProvider backend="https://wp.example">` around your pages, for example in the root layout. For cards and wallets, also pass `stripeKey` with the publishable key. Use one WordPress address and one Stripe key per page, because all shops on a page share the saved cart.

## Hooks

Call actions only in event handlers and effects. During server rendering, the cart is `null`. A component renders again only if its part of the state changes.

| Hook | Use it for |
|---|---|
| `useTresenCart()` | The cart, coupons, addresses and shipping |
| `useTresenCheckout()` | Placing an order and continuing an open payment |
| `useTresenOrder()` | The confirmation page |
| `useTresenCard()` | The [card field](https://github.com/pmochine/tresen/blob/main/docs/payments.md#card) of Stripe |
| `useTresenWallet()` | [Apple Pay and Google Pay](https://github.com/pmochine/tresen/blob/main/docs/payments.md#apple-pay-and-google-pay) |

The [cart actions](https://github.com/pmochine/tresen/blob/main/packages/nuxt/README.md#cart-actions) are the same as in the Nuxt module.

## More

- [Payments](https://github.com/pmochine/tresen/blob/main/docs/payments.md)
- [Orders and recovery](https://github.com/pmochine/tresen/blob/main/docs/orders-and-recovery.md)
- [Security policy](https://github.com/pmochine/tresen/blob/main/SECURITY.md)
