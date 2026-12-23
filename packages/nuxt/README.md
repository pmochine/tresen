# @tresen/nuxt

The Nuxt module of Tresen. It needs Nuxt 4.7 or newer and the WordPress part `@tresen/wp`.

## Set up

```ts
export default defineNuxtConfig({
  modules: ['@tresen/nuxt'],
  tresen: {
    backend: 'https://wp.example',
    // Only for card payments. This key is public.
    stripeKey: 'pk_test_...',
  },
})
```

To set the values at runtime, use `NUXT_PUBLIC_TRESEN_BACKEND` and `NUXT_PUBLIC_TRESEN_STRIPE_KEY`.

## Composables

| Composable | Purpose |
|---|---|
| `useTresenCart()` | The cart, its last error and all actions that change it. |
| `useTresenCheckout()` | Places an order with `submit()` and reports `state`, `outcome` and `error`. |
| `useTresenOrder()` | Reads the last order of this tab with `load()`, for the confirmation page. |
| `useTresenCard(container)` | Shows the card field of Stripe and creates the payment for `submit()`. |

All actions work only in the browser. On the server, the cart is `null`, so the page that the server sends holds no data of a customer.

## Open payments

While a payment is not finished, `useTresenCheckout().open` is true in every tab, and the cart is locked. When the checkout page opens, call `recover()` in `onMounted()`. If the payment is still open after that, offer a button for `recover()` and one for `cancel()`.

Do not call `recover()` because `open` changed. The other tab can be about to send its order, and the question can stop that order. If a customer opens the payment page in a second tab at that moment, the same can happen. No payment starts then, and the customer can try again.

## Confirmation page

WordPress sends customers to `TRESEN_RETURN_URL` with the order reference in the fragment of the address. The module removes the reference before the router reads the address. Scripts in the head of the page run earlier and can see it. So load analytics with a Nuxt plugin and not in the head. It keeps the reference in the session storage of the tab, so `load()` also works after a reload.

Everybody can send a link with a reference to an order of their own. So show the order number, and do not treat this page as proof that the visitor paid.

The browser must support the Web Locks API, which works only on HTTPS and on localhost. Without it, the cart cannot be saved and no order starts.
