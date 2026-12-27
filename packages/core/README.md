# @tresen/core

Tresen is a headless checkout for WooCommerce. The core is a TypeScript client.
It manages a guest cart, sends one checkout request and checks the order with WordPress.
It has no framework or runtime dependencies. You provide the UI and session storage.

## Install

Install the matching [WordPress plugin](../wp/README.md) first.
It needs PHP 8.2 or later and WooCommerce 11.3.1 or later.
Allow your shop origin and enable direct bank transfer in WooCommerce.

The packages are still unpublished. Once available, install the core with pnpm.

```sh
pnpm add @tresen/core
```

## Place a test order without a framework

Use this browser module on a test site over HTTPS. Replace the WordPress URL.
It asks for one product and uses one address for billing and shipping.
Use a product that ships in one parcel. The customer picks a rate and confirms the total.

`checkout.ts`

```ts
import { createClient, createMemoryStorage, type Result } from '@tresen/core'
import { bankTransfer } from '@tresen/core/bacs'

const backend = 'https://wp.example/'
const { cart, checkout } = createClient({
  storeApi: new URL('wp-json/wc/store/v1', backend),
  verificationApi: new URL('wp-json/tresen/v1', backend),
  fetch: window.fetch.bind(window),
  session: createMemoryStorage(),
  randomId: () => crypto.randomUUID(),
})

function ask(label: string) {
  const answer = prompt(label)?.trim()
  if (!answer) throw new Error('Stopped')
  return answer
}

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code)
  return result.value
}

async function order() {
  value(await cart.add(Number(ask('Product ID')), 1))
  const shipping = {
    firstName: ask('First name'), lastName: ask('Last name'),
    address1: ask('Street'), city: ask('City'), postcode: ask('Postcode'),
    country: ask('Two-letter country code').toUpperCase(),
    state: prompt('State code, if needed') ?? '',
  }
  const customer = { billing: { ...shipping, email: ask('Email') }, shipping }
  let reviewed = value(await cart.customer(customer))
  if (reviewed.needsShipping) {
    const choices = reviewed.rates.map(rate => rate.id + ' ' + rate.name)
    if (!choices.length) throw new Error('No shipping to this address')
    const id = ask('Enter a rate ID\n' + choices.join('\n'))
    const rate = reviewed.rates.find(rate => rate.id === id)
    if (!rate) throw new Error('Invalid rate')
    reviewed = value(await cart.shipping(rate.packageId, rate.id))
  }

  const { amount, currency, minorUnit } = reviewed.total
  const digits = String(amount).padStart(minorUnit + 1, '0')
  const total = minorUnit ? digits.slice(0, -minorUnit) + '.' + digits.slice(-minorUnit) : digits
  const items = reviewed.items.map(item => item.quantity + ' × ' + item.name)
  if (!confirm(items.join('\n') + '\nBank transfer for ' + total + ' ' + currency + '?')) return

  let outcome = value(await checkout.submit({ customer, reviewed, payment: bankTransfer() }))
  while (outcome.state === 'pending' || outcome.state === 'unknown') {
    if (!confirm('Payment unclear. Check again?')) return
    const next = value(await checkout.recover())
    if (!next) return
    outcome = next
  }
  alert(outcome.state)
}

order().catch(error => alert(error.message))
```

This demo keeps the session in memory. A reload loses it.
For a shop, keep one durable `SessionStorage` per visitor.
Make `compareAndSet` atomic across tabs. Only write if the stored revision still matches.
Call `checkout.recover()` when checkout opens. A successful result with `value: null`
means there is no open attempt in that session.

If your adapter finds damaged saved data, throw `SessionDamagedError` on read
or compare-and-set. Core returns `session-damaged`. Keep the saved data until
the customer or shop checks any open payment. Starting a new session can hide
an order that is still payable or already paid.

## Cart items, coupons and shipping

Each cart item includes its `sku`, which can be empty, and `image`, the first image's
thumbnail or source. The image is a plain-text string or `null`.
`price` is the unit price reported by WooCommerce. Its currency and precision must
match the cart. `subtotal` is the line before discounts and `total` is the line
after discounts. Both give the net amount and tax separately.

The cart revision tracks items and coupon codes. Tabs that share session storage
can use it to pick up coupon additions and removals. Reading the same contents
again keeps the same revision, even if WooCommerce changes the order of the lines
or coupon codes.

Call `cart.destination({ country, state?, postcode?, city? })` to quote shipping
before you have a full address. Pass a two-letter country code and include the
other fields you have. The same destination goes to the billing and shipping
addresses. An open payment attempt blocks this action, just like `cart.customer()`.
Use the rates WooCommerce returns. Pass the full billing and shipping details
to `checkout.submit()`. It sends them to WooCommerce and checks the reviewed
revision and total again before sending the order.
You can pass a reactive form directly. `submit()` copies the known address
fields and the reviewed revision and total when called.

## Read the result

Check `result.ok` first. On error, use `result.error.code` for your message.
`serverMessage` can contain HTML entities. Import `decodeHtmlEntities` from
`@tresen/core` to decode common named entities and numeric references once.
Core keeps the original message. Show the decoded result as text and never
render it as HTML. If the cart or total changed, show the new cart and ask for
confirmation again. Never replay a checkout POST.

**Uncertainty never authorizes another payment.**

A successful call gives you an outcome. Check its `state` before showing a receipt.

| State | What the shop should do |
|---|---|
| `paid` | Confirm the order. No payment is due. |
| `awaiting-transfer` | Show transfer instructions. Wait for the money before shipping. |
| `on-hold` | Acknowledge the order. Review or capture the payment before shipping. |
| `redirect` | Open `outcome.url` in the same tab. Recover on return. |
| `pending` | The order exists. Check again with `recover()`. Keep payment locked. |
| `unknown` | The result is unclear. Keep payment locked. Recover or ask the shop to investigate. |
| `failed` | Explain the failure. Let the customer choose whether to try again. |
| `cancelled` | Show the cancellation. If `serverMessage` is set, show it too. The customer can start again. |
| `refunded` | Show the refund. Do not ship. |
| `check-email` | The order is gone. Ask the customer to check their email or contact the shop before ordering again. |

A payment gateway can refuse an order without a failed payment. For example, the
WooCommerce Stripe Payment Gateway can refuse a second order with the same email address and cart
after the first one was paid. Core then returns `cancelled` with the reason in `serverMessage`.
Show this text, because the customer may not need to pay again.

For an open payment, `checkout.cancel()` asks the provider to stop it.
Check the returned outcome. A cancellation request can still return `paid`.
For an order in the trash, the plugin checks the provider before reporting
`cancelled`. A custom order status counts as `paid` only if WooCommerce
reports a payment date and says no payment is needed.
Use `checkout.verify(ref)` to check a specific order. Keep the order key private.
Use the verified total for the receipt. Amounts are integers in minor units.

To show progress, call `checkout.subscribe(listener)`. It reports the current state and
every change, for example `preparing`, `submitting`, `challenging` (3D Secure) and
`verifying`. It returns a function that ends the subscription.

For other methods, import `payPal` from `@tresen/core/paypal` or `stripeCard` from
`@tresen/core/stripe`. The Stripe adapter needs Stripe.js and a function that creates a payment method.
If the card comes from a wallet, also set `wallet` to `'apple_pay'` or `'google_pay'`.
If the PayPal gateway asks for a reCAPTCHA, pass `payPal({ recaptcha })`. `recaptcha` is an
async function that returns a new `{ token, version }` for every order. `version` is `'v2'` or `'v3'`.
Core gives the adapter's `prepare()` 120 seconds. On timeout it returns
`payment-preparation-failed`, releases the cart queue and ignores any late
reply. No order is sent for that attempt.
