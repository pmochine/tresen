# @tresen/core

The TypeScript client of [Tresen](https://github.com/pmochine/tresen), a headless checkout for WooCommerce.
It manages a guest cart, sends one checkout request and checks the order with WordPress.
It has no framework or runtime dependencies. You provide the UI and session storage.

Most shops use a package that is built on it: [`@tresen/nuxt`](https://github.com/pmochine/tresen/blob/main/packages/nuxt/README.md), [`@tresen/react`](https://github.com/pmochine/tresen/blob/main/packages/react/README.md) or, for plain JavaScript, [`@tresen/browser`](https://github.com/pmochine/tresen/blob/main/packages/browser/README.md).

## Install

Install the matching [WordPress plugin](https://github.com/pmochine/tresen/blob/main/packages/wp/README.md) first.
It needs PHP 8.2 or later and WooCommerce 11.3.1 or later.
Allow your shop origin and enable direct bank transfer in WooCommerce.

This is an alpha version, so the interface can still change.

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
revision, total and chosen shipping rates again before sending the order.
You can pass a reactive form directly. `submit()` copies the known address
fields and the reviewed revision, total and rates when called.

## Read the result

`submit()`, `verify()`, `recover()` and `cancel()` return a result with an outcome. Check `result.ok` first and then `outcome.state`.
[Orders and recovery](https://github.com/pmochine/tresen/blob/main/docs/orders-and-recovery.md#read-the-result) explains every state.

## Other payment methods

[Payments](https://github.com/pmochine/tresen/blob/main/docs/payments.md) covers Stripe and PayPal, also [with the core only](https://github.com/pmochine/tresen/blob/main/docs/payments.md#with-the-core-only).
