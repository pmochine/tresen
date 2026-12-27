# React: Next.js, TanStack Start and others

`@tresen/react` gives your React app hooks for the cart, the checkout and the confirmation page. This page leads you to a first order by bank transfer. The code is for Next.js with the App Router, and [TanStack Start](#tanstack-start-and-other-react-apps) needs only small changes.

- [What you need](#what-you-need)
- [1. Install](#1-install)
- [2. Add the provider](#2-add-the-provider)
- [3. Build the checkout page](#3-build-the-checkout-page)
- [4. Build the confirmation page](#4-build-the-confirmation-page)
- [TanStack Start and other React apps](#tanstack-start-and-other-react-apps)

## What you need

- A test site with the [WordPress plugin](../packages/wp/README.md#install), direct bank transfer and shipping
- React 18 or later. Our tests run with React 19, Next.js 16 and TanStack Start 1.
- HTTPS or localhost, because the browser needs storage and the Web Locks API

Set `TRESEN_RETURN_URL` in WordPress to the full `/checkout/complete` URL of your shop.

## 1. Install

> [!NOTE]
> The packages are not on npm yet, so this command does not work today. Until then, use the [example shops](../examples/README.md).

```sh
pnpm add @tresen/react @tresen/core
```

## 2. Add the provider

Put the provider into the root layout. It connects all pages to one cart. Add `stripeKey` only for cards or wallets, and use the publishable key.

`app/layout.tsx`

```tsx
import { TresenProvider } from '@tresen/react'
import type { ReactNode } from 'react'

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <TresenProvider backend="https://wp.example">{children}</TresenProvider>
      </body>
    </html>
  )
}
```

## 3. Build the checkout page

This example uses one address for billing and shipping. Save it to get the shipping rates. Show the items and the total before you call `submit()`.

`app/checkout/page.tsx`

```tsx
'use client'

import type { Customer, Outcome, Result } from '@tresen/core'
import { bankTransfer } from '@tresen/core/bacs'
import { useTresenCart, useTresenCheckout } from '@tresen/react'
import { useRouter } from 'next/navigation'
import { useEffect, useState, type FormEvent } from 'react'

const FIELDS = ['firstName', 'lastName', 'address1', 'postcode', 'city', 'country'] as const
const DONE = ['awaiting-transfer', 'paid', 'on-hold', 'refunded']

export default function Checkout() {
  const router = useRouter()
  const { cart, pending, error: cartError, add, customer, shipping } = useTresenCart()
  const { state, open, outcome, error, submit, recover, cancel } = useTresenCheckout()
  const [saved, setSaved] = useState<Customer | null>(null)
  const busy = pending || ['preparing', 'submitting', 'challenging', 'verifying'].includes(state)

  function finish(result: Result<Outcome | null>) {
    if (result.ok && result.value && DONE.includes(result.value.state)) router.push('/checkout/complete')
  }

  // Continues a payment that a reload interrupted.
  useEffect(() => { void recover().then(finish) }, [recover])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = (name: string) => String(new FormData(event.currentTarget).get(name))
    const address = {
      firstName: text('firstName'), lastName: text('lastName'), address1: text('address1'),
      postcode: text('postcode'), city: text('city'), country: text('country'),
    }
    const details = { billing: { ...address, email: text('email') }, shipping: address }
    setSaved((await customer(details)).ok ? details : null)
  }

  async function pay() {
    if (cart && saved) finish(await submit({ customer: saved, payment: bankTransfer(), reviewed: cart }))
  }

  const problem = cartError ?? error
  if (open && !busy) {
    return (
      <main>
        <p>Payment is still open.</p>
        <button onClick={async () => finish(await recover())}>Check again</button>
        <button onClick={async () => finish(await cancel())}>Cancel payment</button>
      </main>
    )
  }
  return (
    <main>
      <fieldset disabled={busy}>
        {problem && <p role="alert">{problem.code}</p>}
        {outcome && <p>{outcome.state}</p>}
        <button onClick={() => add(123, 1)}>Add product 123</button>
        {cart?.items.map((item) => <p key={item.key}>{item.quantity} × {item.name}</p>)}

        <form onSubmit={save} onInput={() => setSaved(null)}>
          <label>email <input name="email" type="email" required /></label>
          {FIELDS.map((name) => <label key={name}>{name} <input name={name} required /></label>)}
          <button>Save address</button>
        </form>

        {cart && saved && (
          <>
            {cart.rates.map((rate) => (
              <label key={`${rate.packageId}:${rate.id}`}>
                <input type="radio" name={String(rate.packageId)} checked={rate.selected}
                  onChange={() => shipping(rate.packageId, rate.id)} />
                {rate.name}
              </label>
            ))}
            <p>Total {cart.total.amount} in {cart.total.currency} minor units</p>
            <button disabled={!cart.items.length} onClick={pay}>Order by bank transfer</button>
          </>
        )}
      </fieldset>
    </main>
  )
}
```

Use a two-letter country code. Format the integer total with `cart.total.minorUnit` decimal places.

## 4. Build the confirmation page

Call `load()` in an effect. It checks the order of this tab. If the tab knows no order, it tries to recover an open checkout.

`app/checkout/complete/page.tsx`

```tsx
'use client'

import { useTresenOrder } from '@tresen/react'
import { useEffect, useState } from 'react'

export default function Complete() {
  const { outcome, error, load } = useTresenOrder()
  const [loading, setLoading] = useState(true)
  useEffect(() => { void load().then(() => setLoading(false)) }, [load])

  if (loading) return <p>Checking your order.</p>
  if (error) return <p role="alert">{error.code}</p>
  if (!outcome) return <p>No order found in this tab. Check your email.</p>
  return (
    <main>
      {'orderId' in outcome && <p>Order {outcome.orderId}</p>}
      <p>{outcome.state === 'awaiting-transfer' ? 'Check your email for bank details.' : outcome.state}</p>
      {['pending', 'unknown'].includes(outcome.state) && <button onClick={() => load()}>Check again</button>}
    </main>
  )
}
```

WordPress returns the order reference in the URL fragment. The provider saves it in session storage and removes it from the address when the page starts. Scripts that run earlier could see it, so load analytics after that. Never use a visit to this page as proof of payment.

## TanStack Start and other React apps

Use the same hooks, and change two things:

1. Put `TresenProvider` into the component of your root route, around `<Outlet />`.
2. Replace `useRouter()` with the navigation of your router, for example `useNavigate()`.

The [TanStack Start example](../examples/tanstack) and the [Next.js example](../examples/next) share the same [pages](../examples/react-pages).

## Next steps

- [Payments](payments.md) adds cards, Apple Pay, Google Pay and PayPal.
- [Orders and recovery](orders-and-recovery.md) shows what to do with an unclear payment.
- [`@tresen/react`](../packages/react/README.md) lists all hooks.

---

← [Documentation](README.md) · [How it works](how-it-works.md) →
