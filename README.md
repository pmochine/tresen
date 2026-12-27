<p align="center">
  <img src="docs/images/banner.webp" width="100%" alt="A pub counter with a bell and a brass cash register. The innkeeper is invisible: only a shirt, an apron, a red bow tie and white gloves float behind the counter.">
</p>

<h1 align="center">Tresen</h1>

<p align="center">
  <em>(TRAY-zen), German, noun: the counter where you order, chat and pay.</em>
</p>

<p align="center">
  <strong>Headless checkout for WooCommerce.</strong><br>
  You build the shop. Tresen handles the counter.
</p>

<p align="center">
  <a href="docs/getting-started.md">Getting started</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="examples/README.md">Example shops</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

---

> [!IMPORTANT]
> This is a first alpha version (0.1.0-alpha.1), so the interface can still change.
> One shop uses Tresen. No customer has paid through it yet.

## What is Tresen?

"Headless" means that your customers never see WordPress. They see the shop that you build, for example with Nuxt or Next.js, and WooCommerce works in the back.

Products are the easy part of such a shop. The checkout is the hard one: coupons, shipping, taxes, 3D Secure, PayPal, and the customer who closes the tab in the middle of a payment. Tresen does that part.

- **One cart in every tab.** Coupons, shipping rates and taxes come from WooCommerce.
- **Four ways to pay, and bank transfer.** Cards, Apple Pay, Google Pay and PayPal run through the official WordPress plugins.
- **No surprise total.** If the total rose since the customer looked, no order is placed until the customer confirms the new total.
- **No blind second payment.** If a reply gets lost, the cart stays locked until it is clear what happened to the money.
- **Your design.** Tresen brings no pages and no CSS.

```mermaid
flowchart LR
  A["🛍️ Your shop<br>Nuxt, Next.js, TanStack Start<br>or plain JavaScript"] <--> B["🛎️ Tresen<br>cart, payment, order checks"]
  B <--> C["📦 WooCommerce<br>products, stock, orders"]
  C <--> D["💳 Payment provider"]
  classDef shop fill:#f0b43c,stroke:#a85c32,color:#1d2f33
  classDef tresen fill:#1f5560,stroke:#163e46,color:#fdf6e7
  classDef woo fill:#fdf6e7,stroke:#a85c32,color:#1d2f33
  classDef pay fill:#d9503f,stroke:#8f2d20,color:#ffffff
  class A shop
  class B tresen
  class C woo
  class D pay
```

## Works with your framework

| You build with | Use | Status |
|---|---|---|
| Nuxt | [`@tresen/nuxt`](docs/getting-started.md) | Tested in a browser |
| Next.js | [`@tresen/react`](docs/react.md) | Tested in a browser |
| TanStack Start | [`@tresen/react`](docs/react.md#tanstack-start-and-other-react-apps) | Tested in a browser |
| Plain JavaScript | [`@tresen/browser`](docs/javascript.md) | Tested in a browser |
| React with Vite, React Router, Gatsby | [`@tresen/react`](docs/react.md) | Not tested yet, help wanted |
| Vue without Nuxt | [`@tresen/browser`](docs/javascript.md#use-it-with-another-framework) | Not tested yet, help wanted |
| Svelte and SvelteKit | [`@tresen/browser`](docs/javascript.md#use-it-with-another-framework) | Not tested yet, help wanted |
| Astro | [`@tresen/browser`](docs/javascript.md#use-it-with-another-framework) | Not tested yet, help wanted |
| Solid and SolidStart | [`@tresen/browser`](docs/javascript.md#use-it-with-another-framework) | Not tested yet, help wanted |
| Angular | [`@tresen/browser`](docs/javascript.md#use-it-with-another-framework) | Not tested yet, help wanted |
| Remix 3 | [`@tresen/browser`](docs/javascript.md#use-it-with-another-framework) | Not tested yet, help wanted |
| Qwik, Preact, Lit, Alpine.js | [`@tresen/browser`](docs/javascript.md#use-it-with-another-framework) | Not tested yet, help wanted |

You can write TypeScript or JavaScript. The packages contain the types.

Is your framework not tested yet, or not in the table? [Add it](CONTRIBUTING.md#add-your-framework). An example shop that passes our browser tests is enough, and you do not need a payment account.

## A small taste

The cart is filled, and `buyer` comes from your address form. This button places the order.

### Nuxt

`app/components/OrderButton.vue`

```vue
<script setup lang="ts">
import type { Customer } from '@tresen/core'
import { bankTransfer } from '@tresen/core/bacs'

const props = defineProps<{ buyer: Customer }>()
const { cart } = useTresenCart()
const { submit, open, outcome } = useTresenCheckout()

async function order() {
  if (cart.value) await submit({ customer: props.buyer, payment: bankTransfer(), reviewed: cart.value })
}
</script>

<template>
  <button :disabled="!cart || open" @click="order">Order by bank transfer</button>
  <p v-if="outcome">{{ outcome.state }}</p>
</template>
```

### Next.js, TanStack Start and other React apps

`components/order-button.tsx`

```tsx
'use client'

import type { Customer } from '@tresen/core'
import { bankTransfer } from '@tresen/core/bacs'
import { useTresenCart, useTresenCheckout } from '@tresen/react'

export function OrderButton({ buyer }: { buyer: Customer }) {
  const { cart } = useTresenCart()
  const { submit, open, outcome } = useTresenCheckout()

  async function order() {
    if (cart) await submit({ customer: buyer, payment: bankTransfer(), reviewed: cart })
  }

  return (
    <>
      <button disabled={!cart || open} onClick={order}>Order by bank transfer</button>
      {outcome && <p>{outcome.state}</p>}
    </>
  )
}
```

### Plain JavaScript

`order-button.js`

```js
import { createShop } from '@tresen/browser'
import { bankTransfer } from '@tresen/core/bacs'

const shop = createShop({ backend: 'https://wp.example' })
shop.start()

export async function order(buyer) {
  const { cart } = shop.get().cart
  if (cart) await shop.checkout.submit({ customer: buyer, payment: bankTransfer(), reviewed: cart })
}

shop.subscribe(({ checkout }) => console.log(checkout.outcome?.state))
```

The guides for [Nuxt](docs/getting-started.md), [React](docs/react.md) and [JavaScript](docs/javascript.md) show complete pages.

## Try it in a few minutes

The example shop starts WordPress, WooCommerce and a finished checkout on your computer. You need Docker, Node 26, pnpm and OpenSSL, but no payment account. The ports 3000 and 8787 must be free. On Windows, use WSL.

```sh
git clone https://github.com/pmochine/tresen.git
cd tresen
pnpm install
pnpm example
```

Then open http://localhost:3000 and order some tea. This starts the Nuxt shop. For the same shop in another framework, run `pnpm example next`, `pnpm example tanstack` or `pnpm example javascript`.

<img src="docs/images/example-shop.webp" width="100%" alt="The checkout of the example shop with the address, two shipping rates, bank transfer and an order summary with the total">

## What works today

| Payment method | Test status |
|---|---|
| Bank transfer | Automated tests |
| Card (Stripe) | Automated tests, including 3D Secure |
| Google Pay (Stripe) | Automated tests, and a payment by hand in test mode |
| Apple Pay (Stripe) | We opened the wallet by hand. We have not made a payment. |
| PayPal | Automated tests, and a payment by hand in test mode. Webhook delivery is untested. |

Tresen is made for guest orders of physical products. Customer accounts, saved cards and subscriptions are [not supported](docs/how-it-works.md#what-tresen-does-not-do).

You need WooCommerce 11.3.1 or later and PHP 8.2 or later. The Nuxt module needs Nuxt 4.7 or later in the 4.x series, and the React hooks need React 18 or later.

## What is in the box

| Package | What it is |
|---|---|
| [`@tresen/nuxt`](packages/nuxt/README.md) | Composables for Nuxt |
| [`@tresen/react`](packages/react/README.md) | Hooks for Next.js, TanStack Start and other React apps |
| [`@tresen/browser`](packages/browser/README.md) | The shop for plain JavaScript and every other framework |
| [`@tresen/core`](packages/core/README.md) | The client under all of them, without storage and state |
| [WordPress plugin](packages/wp/README.md) | Checks orders and payments on the server |

## Contributing

Bug reports, ideas and [new frameworks](CONTRIBUTING.md#add-your-framework) are welcome. [The contribution guide](CONTRIBUTING.md) shows how to report them and how to run the tests. If you find a security problem, please follow [the security policy](SECURITY.md) and do not open an issue.

## License

Tresen is open source under the [MIT license](LICENSE). It is an independent project. It is not affiliated with or endorsed by Automattic or WooCommerce.
