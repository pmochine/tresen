# Getting started with Nuxt

<img src="images/getting-started.webp" width="100%" alt="The headless innkeeper unpacks a brass cash register and puts a bell on a new counter">

This page connects a Nuxt shop to WooCommerce and takes a first order by bank transfer. That needs no payment account, so it is the shortest way to see the whole flow. You can follow it as soon as the packages are on npm.

Do you use something else? Read the guide for [Next.js, TanStack Start and other React apps](react.md) or for [plain JavaScript and other frameworks](javascript.md).

- [What you need](#what-you-need)
- [1. Install the WordPress plugin](#1-install-the-wordpress-plugin)
- [2. Install the packages](#2-install-the-packages)
- [3. Configure the module](#3-configure-the-module)
- [4. Build the checkout page](#4-build-the-checkout-page)
- [5. Build the confirmation page](#5-build-the-confirmation-page)

> [!TIP]
> Do you only want to look around? The [example shop](../examples/README.md) starts WordPress, WooCommerce and a finished checkout on your computer with one command.

## What you need

- A test site with WordPress, WooCommerce 11.3.1 or later and PHP 8.2 or later
- Nuxt 4.7 or later in the 4.x series and Vue 3.5 or later in the 3.x series
- HTTPS or localhost, because the browser needs storage and the Web Locks API

## 1. Install the WordPress plugin

Follow [the plugin guide](../packages/wp/README.md#install). It takes a ZIP and two constants:

1. Add the address of your shop to `TRESEN_ORIGINS`.
2. Set `TRESEN_RETURN_URL` to the full `/checkout/complete` URL of your shop.

Then enable direct bank transfer and set up shipping in WooCommerce.

## 2. Install the packages

> [!NOTE]
> The packages are not on npm yet, so this command does not work today. Until then, use the [example shop](../examples/README.md).

```sh
pnpm add @tresen/nuxt @tresen/core
pnpm add -D typescript@~6.0.3 vue-tsc@^3.4.0
```

pnpm needs a direct dependency on core for the payment imports. The second command adds the tools for `pnpm exec nuxt typecheck`.

## 3. Configure the module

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

## 4. Build the checkout page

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

## 5. Build the confirmation page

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

## Next steps

- [How it works](how-it-works.md) explains what happens after the click on "Order".
- [Payments](payments.md) adds cards, Apple Pay, Google Pay and PayPal.
- [Orders and recovery](orders-and-recovery.md) shows what to do with an unclear payment.

---

← [Documentation](README.md) · [How it works](how-it-works.md) →
