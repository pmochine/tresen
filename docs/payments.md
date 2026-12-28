# Payments

<img src="images/payments.webp" width="100%" alt="The headless innkeeper shows coins, a card, a phone and an envelope on the counter">

Every payment method is a small adapter that you pass to `submit()`. The gateway plugin in WordPress does the actual payment, so install and configure that first.

| Method | Plugin in WordPress | Test status |
|---|---|---|
| [Bank transfer](#bank-transfer) | Part of WooCommerce | Automated tests |
| [Card](#card) | WooCommerce Stripe Payment Gateway 11.3.0 or later | Automated tests, including 3D Secure |
| [Google Pay](#apple-pay-and-google-pay) | The same Stripe plugin | Automated tests, and a payment by hand in test mode |
| [Apple Pay](#apple-pay-and-google-pay) | The same Stripe plugin | We opened the wallet by hand. We have not made a payment. |
| [PayPal](#paypal) | WooCommerce PayPal Payments, tested with 4.2.3 | Automated tests, and a payment by hand in test mode. Webhook delivery is untested. |

## Bank transfer

```ts
import { bankTransfer } from '@tresen/core/bacs'

await submit({ customer, payment: bankTransfer(), reviewed: cart.value })
```

The order gets the state `awaiting-transfer`. WooCommerce sends the bank details by email. [Getting started](getting-started.md) has the full page.

## Card

In Nuxt, pass a template ref as `container`:

```ts
const { complete, status, message, payment } = useTresenCard(container, { locale: 'en' })
```

In React, give the `ref` of the hook to an empty element:

```tsx
const card = useTresenCard({ locale: 'en' })
return <div ref={card.ref} />
```

Without a framework, create the card and mount it. `card.get()` and `card.subscribe()` give you the values:

```js
const card = createCard(stripeKey, { locale: 'en' })
card.mount(document.getElementById('card'))
```

Stripe shows its card field there, so card numbers never touch your shop.

| Value | Use it to |
|---|---|
| `complete` | Enable the pay button while it is `true`. It becomes `false` when the field is empty or leaves the page. |
| `status` | Show that the field is `loading`, `ready` or `failed`. If Stripe loads slowly, `failed` can still change to `ready`. |
| `message` | Show the current card error from Stripe. |
| `payment()` | Get the adapter for `submit()`. It returns `null` until the field is ready. |

Both options are optional: `locale` sets the language of Stripe Elements, and `element` contains the options of the card field. If the bank wants an approval (3D Secure), `submit()` opens the dialog itself.

## Apple Pay and Google Pay

`useTresenWallet()` shows the button that fits the customer's device. You can use it in two places:

- After the address and shipping: the wallet only pays. Leave out `express`.
- Above the address form: the wallet also collects the email and both addresses. Set `express: true`.

If you offer both, show one at a time.

In Nuxt:

```ts
const { status } = useTresenWallet(container, ({ customer, payment, reviewed }) =>
  submit({ customer: customer ?? details(), payment, reviewed }),
  { express: true },
)
```

In React, the hook gives you the `ref` for an empty element, so there is no `container`:

```tsx
const wallet = useTresenWallet(({ customer, payment, reviewed }) =>
  submit({ customer: customer ?? details(), payment, reviewed }),
  { express: true },
)
return <div ref={wallet.ref} />
```

Without a framework, call `createWallet(shop, stripeKey, element, approve, options)`.

Return the result of `submit()` and pass on the exact `reviewed` cart that you receive. Call `submit()` once per approval. If you collect the address on your page, `customer` is `null`.

| Option | What it does |
|---|---|
| `locale` | Language of Stripe Elements |
| `element` | Options for the wallet button. Link stays off. |
| `express` | `true`, or `{ countries: ['DE'] }` to limit the shipping countries |

| `status` | Meaning |
|---|---|
| `loading` | Stripe is still loading. |
| `ready` | A wallet is available. |
| `unavailable` | The browser has no wallet, the total is zero, or WooCommerce and Stripe count the currency in different units. The last two can change with the cart. In express mode, the cart can also be unsuitable. |
| `failed` | Stripe did not load, needed longer than 15 seconds or refused an update. |

Before you go live, enable the wallets in Stripe, use trusted HTTPS and register your domain for Apple Pay.

### Rules for express mode

- The cart must need shipping and have exactly one parcel with at least one shipping rate.
- The wallet needs an email, a first and last name, a street and a country. If the name has only one word, the wallet asks the customer to correct the address.
- Each change of the address or the rate asks WooCommerce for a new total. The wallet allows 20 seconds for that and shows every rate with tax. If the change fails, the customer cannot approve the payment.
- WooCommerce decides whether it needs a city and a postcode.
- Some wallets send a state that WooCommerce does not know. During a shipping quote, Tresen asks again without the state, and then with the country only. If the request without the state succeeds, the shipping address of the order has no state.
- Before the payment, Tresen saves both addresses. If WooCommerce rejects them and there is a billing state, Tresen tries once without it.
- If the cart, the total or the shipping rate changed, `submit()` asks for a new approval.

## PayPal

Import `payPal` from `@tresen/core/paypal`. Pass `payPal()` as the payment.
Use `payPal({ sandbox: true })` in test mode. For a `redirect` outcome, call
`location.assign(result.value.url)` in the same tab. WordPress sends the
customer back to the confirmation page.

If the gateway asks for a reCAPTCHA, pass a function that creates a new token for
every order. `version` is `'v2'` or `'v3'`. `createToken` stands for your own function.

```ts
payPal({ recaptcha: async () => ({ token: await createToken(), version: 'v3' }) })
```

## With the core only

Most shops do not need this. If you use `@tresen/core` without the other packages, import `stripeCard` from `@tresen/core/stripe`. The Stripe adapter needs Stripe.js and a function that creates a payment method. If the card comes from a wallet, also set `wallet` to `'apple_pay'` or `'google_pay'`.

Core gives the adapter's `prepare()` 120 seconds. On timeout it returns
`payment-preparation-failed`, releases the cart queue and ignores any late
reply. No order is sent for that attempt.

## If Stripe reports other money

Tresen compares the amount and the currency of every card payment with the order. If they differ while the customer places the order, the order goes on hold and `submit()` returns `on-hold`. The customer cannot pay again. A private note in the order shows both amounts.

Look at the payment in Stripe, then decide:

- To accept the order, change its status to "Processing". If the money is only reserved, the Stripe plugin then captures the order total.
- To refuse it, refund the payment and cancel the order.

Webhooks and an approved review in Stripe do not change such an order. If the money differs after 3D Secure, the order stays unpaid and the cart stays locked. Then the webhook of the Stripe plugin puts the order on hold, or the merchant changes it.

A plugin that changes the amount for Stripe but not the order total, for example for a deposit, also puts every order on hold.

For PayPal, the same rule applies to the money that the plugin captures after the approval. The order goes on hold with a private note, and only the merchant can accept it.

## Other online gateways

If you write a payment adapter for another online gateway, Tresen cannot ask its provider. So a failed or cancelled order of this gateway stays `unknown`, and the cart stays locked. The merchant must check the payment at the provider, end or refund it, and then change the status of the order to "Refunded". A paid order works as usual.

## Known limits with Stripe

- After a lost connection, the plugin waits 60 seconds before it trusts that Stripe has no payment. During this time the cart stays locked.
- Stripe documents no upper limit for how late a payment can appear in its list. In our tests it took less than a second.
- The clock of your WordPress server must be right. The plugin looks only at Stripe payments that started after the order, with a tolerance of ten minutes. If the clock runs more than ten minutes ahead, the plugin can miss a payment, and the customer could pay again.
- If a saved payment belongs to another Stripe account, the cart stays locked until the merchant looks at the order.
- Keep the Stripe webhooks working. The gateway needs them to refund a payment that arrives after a cancellation. After this refund, change the status of the order to "Refunded". Until then, the cart of this customer stays locked.

---

← [How it works](how-it-works.md) · [Orders and recovery](orders-and-recovery.md) →
