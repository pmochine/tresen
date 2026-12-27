# @tresen/nuxt

This module connects a Nuxt shop to the Tresen checkout for WooCommerce.
It shares the guest cart across tabs, including coupon additions and removals.
It also checks the order after payment.

## Install

Use Nuxt 4.7 or later in the 4.x series and Vue 3.5 or later in the 3.x series.
Use HTTPS or localhost. The browser needs storage and the Web Locks API.
Install the matching [WordPress plugin](../wp/README.md).
Allow your shop origin. Set `TRESEN_RETURN_URL` to your shop's full `/checkout/complete` URL.
Enable direct bank transfer and set up shipping in WooCommerce.

Nothing is published yet. Once available, install both packages in your Nuxt app.
pnpm needs a direct dependency on core for the payment imports.

```sh
pnpm add @tresen/nuxt @tresen/core
pnpm add -D typescript@~6.0.3 vue-tsc@^3.4.0
```

The second command adds the tools for `pnpm exec nuxt typecheck`.

## Configure the module

Set `backend` to the full WordPress URL. Add `stripeKey` only for cards or wallets.
Use the publishable key. You can override these options at runtime with
`NUXT_PUBLIC_TRESEN_BACKEND` and `NUXT_PUBLIC_TRESEN_STRIPE_KEY`.

`nuxt.config.ts`

```ts
export default defineNuxtConfig({
  modules: ['@tresen/nuxt'],
  tresen: { backend: 'https://wp.example' },
})
```

## Add a product and pay by bank transfer

Use `<NuxtPage />` in `app/app.vue`. Open `/checkout` and enter a product ID.
This example uses one address for both billing and shipping.
Save it to get shipping rates. Select one rate per parcel.
Show the items and total before you call `submit()`.

`app/pages/checkout/index.vue`

```vue
<script setup lang="ts">
import type { Outcome, Result } from '@tresen/core'
import { bankTransfer } from '@tresen/core/bacs'

const { cart, pending, error: cartError, add, customer, shipping } = useTresenCart()
const { open, error, outcome, submit, recover, cancel, state } = useTresenCheckout()
const productId = ref(0)
const email = ref('')
const address = reactive({
  firstName: '', lastName: '', address1: '', city: '', postcode: '', country: '', state: '',
})
const saved = ref(false)
const busy = computed(() => pending.value ||
  ['preparing', 'submitting', 'challenging', 'verifying'].includes(state.value))

function details() {
  return { billing: { ...address, email: email.value }, shipping: { ...address } }
}

async function save() {
  saved.value = (await customer(details())).ok
}

async function finish(result: Result<Outcome | null>) {
  if (!result.ok || !result.value) return
  if (['awaiting-transfer', 'paid', 'on-hold', 'refunded'].includes(result.value.state)) {
    await navigateTo('/checkout/complete')
  }
}

async function pay() {
  if (!cart.value || !saved.value) return
  await finish(await submit({ customer: details(), payment: bankTransfer(), reviewed: cart.value }))
}

onMounted(async () => finish(await recover()))
</script>

<template>
  <main>
    <p v-if="cartError || error" role="alert">{{ cartError?.code ?? error?.code }}</p>
    <p v-if="busy">Please wait.</p>
    <p v-else-if="outcome?.state === 'check-email'">Check your email before ordering again.</p>
    <section v-else-if="open">
      <p>Payment is still open.</p>
      <button @click="async () => finish(await recover())">Check again</button>
      <button @click="async () => finish(await cancel())">Cancel payment</button>
    </section>
    <section v-else>
      <p v-if="outcome">{{ outcome.state }}</p>
      <label>Product ID <input v-model.number="productId" type="number" min="1"></label>
      <button @click="add(productId, 1)">Add one</button>
      <template v-if="cart?.items.length">
        <p v-for="item in cart.items" :key="item.key">{{ item.quantity }} × {{ item.name }}</p>
        <form @input="saved = false" @submit.prevent="save">
          <label>Email <input v-model="email" type="email" required></label>
          <label v-for="(_, field) in address" :key="field">
            {{ field }} <input v-model="address[field]" :required="field !== 'state'">
          </label>
          <button>Save address</button>
        </form>
        <template v-if="saved">
          <label v-for="rate in cart.rates" :key="rate.packageId + ':' + rate.id">
            <input type="radio" :name="String(rate.packageId)" :checked="rate.selected"
                   @change="shipping(rate.packageId, rate.id)">
            {{ rate.name }}
          </label>
          <p>Total {{ cart.total.amount }} in {{ cart.total.currency }} minor units</p>
          <button :disabled="!cart.gateways.includes('bacs')" @click="pay">Order by bank transfer</button>
        </template>
      </template>
    </section>
  </main>
</template>
```

Use a two-letter country code. Enter the state code if the destination needs one.
Format the integer total for your shop using `cart.total.minorUnit` decimal places.

## Check the order

Call `load()` in the browser. It checks this tab's order.
If the tab has no reference, it tries to recover an open checkout.
A null result means there is no order to show in this tab.

`app/pages/checkout/complete.vue`

```vue
<script setup lang="ts">
const { outcome, error, load } = useTresenOrder()
const loading = ref(true)
async function check() {
  loading.value = true
  await load()
  loading.value = false
}
onMounted(check)
</script>

<template>
  <main>
    <p v-if="loading">Checking your order.</p>
    <p v-else-if="error" role="alert">{{ error.code }}</p>
    <section v-else-if="outcome">
      <p v-if="'orderId' in outcome">Order {{ outcome.orderId }}</p>
      <p v-if="outcome.state === 'awaiting-transfer'">Check your email for bank details.</p>
      <p v-else-if="outcome.state === 'check-email'">Check your email or contact the shop.</p>
      <p v-else>{{ outcome.state }}</p>
      <button v-if="['pending', 'unknown'].includes(outcome.state)" @click="check">Check again</button>
    </section>
    <p v-else>No order found in this tab. Check your email.</p>
    <NuxtLink to="/checkout">Back to checkout</NuxtLink>
  </main>
</template>
```

WordPress returns the order reference in the URL fragment.
The module saves it in session storage and removes it before routing.
Load analytics in a Nuxt plugin. Scripts in the page head could see the reference.
Anyone can share a link. Never use a visit to this page as proof of payment.

## Actions and errors

Nuxt imports the composables for you. Call actions only in the browser.
The cart is `null` during server rendering.

| `useTresenCart()` action | What it does |
|---|---|
| `refresh()` | Read the cart again. |
| `add(productId, quantity)` | Add a product or variation. |
| `update({ key, previous, quantity })` | Change a line. Pass the quantity the customer saw as `previous`. |
| `remove({ key, previous })` | Remove that line. |
| `customer({ billing, shipping })` | Save both addresses and get rates. |
| `destination({ country, state?, postcode?, city? })` | Quote shipping using the same partial destination for billing and shipping. |
| `shipping(packageId, rateId)` | Select a rate for one parcel. |
| `applyCoupon(code)`, `removeCoupon(code)` | Apply or remove a coupon. |

Check `result.ok`. Translate `error.code`. If you show `serverMessage`, you can
pass it through `decodeHtmlEntities` from `@tresen/core` first. Use text
interpolation, because the decoded result is still untrusted text.
Each item has an SKU that can be empty, a plain-text first image or `null`, and
the unit price. Use `subtotal` for the line before discounts and `total` for the
line after discounts. Both give the net amount and tax.
For `cart-changed` or `total-changed`, show the updated cart and ask for confirmation again.
For `plugin-too-old` or `plugin-too-new`, check the installed versions. No order was sent.
For `payment-preparation-failed`, you can offer another try. Preparation has
120 seconds, and a late answer sends no order.

While `useTresenCheckout().open` is true, the cart stays locked across tabs.
Offer `recover()` and `cancel()`. Check the [outcome](../core/README.md#read-the-result) of each call.
Never submit again to find out what happened.
Do not watch `open` to trigger recovery. That can stop an order another tab is sending.

### Damaged browser storage

`session-damaged` means the module could not read the saved cart or payment
attempt. It keeps the saved data. If a customer may have paid, ask them to
check their order email or contact the shop before ordering again. The shop
can verify the order with the payment provider. Clearing the data can hide
an open payment or an order that was already paid.

After the shop checks the payment, you can offer a button labelled **Start
again**. Ask the customer to confirm that this discards the saved cart.
Capture the value of the `tresen:session` local storage entry, then call
`refresh()` and check for `session-damaged`. Hold the `tresen:session` Web
Lock while you compare the current value with the one you captured and
remove that entry. If the value has changed or any step fails, show the
error and leave the entry alone. Reload after a successful removal so the
customer can build a new cart. Keep order links and other saved data.

## Other payment methods

### Card

Pass a DOM ref to `useTresenCard(container, { locale, element })`. Both options are
optional. `locale` sets the Stripe Elements language and `element` contains the
card field options. Enable the pay button when `complete.value` is true. Stripe
sets it when the card input is complete. It clears when the field empties or
unmounts. `status` is `loading`, `ready` or `failed`. If Stripe loads
slowly, `failed` can still change to `ready`. `message` holds the current card error from Stripe.
`payment()` returns the adapter, or `null` while the field is not ready.

### Apple Pay and Google Pay

Call `useTresenWallet(container, approve, { locale, element, express })`. All three
options are optional. `locale` sets the Stripe Elements language and `element`
contains the wallet button options. Link stays off.

Mount the button after shipping selection to use the address from your page.
Mount it above the address form with `express: true` to collect the email and
addresses in the wallet. Use `express: { countries: ['DE'] }` to limit the
shipping countries. If you offer both buttons, show one at a time.

```ts
const { status } = useTresenWallet(container, ({ customer, payment, reviewed }) =>
  submit({ customer: customer ?? details(), payment, reviewed }),
  { express: true },
)
```

In express mode the cart must need shipping and have exactly one parcel with
at least one WooCommerce rate. The selected rate appears first. The wallet
shows each rate with tax included. Address and rate changes ask WooCommerce
for an updated cart. If WooCommerce rejects the state of an address, the wallet asks
again without the state, and then with the country only. If the request without the
state succeeds, the wallet leaves the state out of the shipping address.
The wallet gives each change 20 seconds to finish.
If a change fails or there is no shipping rate, the wallet cannot approve it.
Express mode needs an email, a first and last name, a street and a country.
If the wallet provides a one-word name, it asks the customer to correct that
address. WooCommerce decides whether city and postcode are required and the
wallet identifies the address if WooCommerce rejects it.

Before creating a payment method, the wallet saves both addresses through
the cart. If WooCommerce rejects the address and a billing state was sent,
the wallet tries once without that state. It uses the address that succeeded
for the checkout.

Return the result of `submit()` from `approve` and use the exact `reviewed` cart it
receives. Call `submit()` once per approval. The wallet returns `customer: null` when you collect the address on
the page. `submit()` sends the full address and asks for a new approval if the
revision or total changed.

The button blocks clicks while Stripe updates the total. `status` starts as
`loading`. When a wallet is available, it becomes `ready`. If Stripe does not load,
needs longer than 15 seconds or fails an update, it becomes `failed`. If the browser
lacks a wallet or the currency units differ, it becomes `unavailable`. In express
mode, this also happens if the cart does not meet the shipping conditions above. Enable the wallets in Stripe. Use trusted HTTPS
and register the domain for Apple Pay.

### PayPal

Import `payPal` from `@tresen/core/paypal`. Pass `payPal()` as the payment.
Use `payPal({ sandbox: true })` in test mode. For a `redirect` outcome, call
`location.assign(result.value.url)` in the same tab. WordPress sends the
customer back to the confirmation page.

If the gateway asks for a reCAPTCHA, pass a function that creates a new token for
every order. `version` is `'v2'` or `'v3'`. `createToken` stands for your own function.

```ts
payPal({ recaptcha: async () => ({ token: await createToken(), version: 'v3' }) })
```
