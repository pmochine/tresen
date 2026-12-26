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
| `useTresenOrder()` | `load()` checks the order of this tab. Without a reference it recovers an open checkout. |
| `useTresenCard(container)` | Shows the card field of Stripe and creates the payment for `submit()`. |
| `useTresenWallet(container, approve)` | Shows the buttons of Apple Pay and Google Pay. |

All actions work only in the browser. On the server, the cart is `null`, so the page that the server sends holds no data of a customer.

## Open payments

While a payment is not finished, `useTresenCheckout().open` is true in every tab, and the cart is locked. When the checkout page opens, call `recover()` in `onMounted()`. If the payment is still open after that, offer a button for `recover()` and one for `cancel()`.

Do not call `recover()` because `open` changed. The other tab can be about to send its order, and the question can stop that order. If a customer opens the payment page in a second tab at that moment, the same can happen. No payment starts then, and the customer can try again.

## Apple Pay and Google Pay

Show the buttons after the customer entered the address and the shipping method, because the wallet approves the total of the cart. The function `approve` gets the payment and the approved cart. Give both to `submit()` and return its result. If `approve` throws an error, the wallet gets no message, because the payment can be complete:

```ts
const { status } = useTresenWallet(container, ({ payment, reviewed }) => submit({ customer, payment, reviewed }))
```

The buttons refuse clicks while Stripe updates the total. If the update fails, the wallet stops and reports `failed`. If the cart changes while the wallet is open, the checkout refuses the order and nobody pays. If the browser has no wallet, or if WooCommerce and Stripe count the currency in different units, the `status` is `unavailable`.

Stripe shows the buttons only on HTTPS. Turn on both wallets in the payment settings of your Stripe account, and register your domain there for Apple Pay. If the browser does not trust the certificate, Google Pay also hides its button.

## PayPal

The customer pays on the website of PayPal. After `submit()`, open the address of the outcome:

```ts
import { payPal } from '@tresen/core/paypal'

const result = await submit({ customer, payment: payPal(), reviewed: cart.value })
if (result.ok && result.value.state === 'redirect') location.assign(result.value.url)
```

PayPal sends the customer to WordPress, and WordPress sends them to your confirmation page. If the customer stops the payment, they can arrive without a reference. Call `load()` on the confirmation page. If the result is `pending` or `unknown`, offer `recover()` and `cancel()`, because the cart stays locked. For a PayPal sandbox account, use `payPal({ sandbox: true })`.

## Confirmation page

WordPress sends customers to `TRESEN_RETURN_URL` with the order reference in the fragment of the address. The module removes the reference before the router reads the address. Scripts in the head of the page run earlier and can see it. So load analytics with a Nuxt plugin and not in the head. It keeps the reference in the session storage of the tab, so `load()` also works after a reload.

Everybody can send a link with a reference to an order of their own. So show the order number, and do not treat this page as proof that the visitor paid.

The browser must support the Web Locks API, which works only on HTTPS and on localhost. Without it, the cart cannot be saved and no order starts.
