# Plain JavaScript and other frameworks

`@tresen/browser` needs no framework and no TypeScript. It holds the cart and the checkout, and it calls your function after every change. You draw the page.

- [Place a first order](#place-a-first-order)
- [Use it with another framework](#use-it-with-another-framework)
- [Server rendering](#server-rendering)

Install the [WordPress plugin](../packages/wp/README.md#install) first, and enable direct bank transfer and shipping. The browser needs HTTPS or localhost.

> [!NOTE]
> The packages are not on npm yet, so this command does not work today. Until then, use the [example shops](../examples/README.md).

```sh
pnpm add @tresen/browser @tresen/core
```

## Place a first order

This page has three buttons and one text. It uses a fixed test address and takes the first rate of each parcel.

`index.html`

```html
<!doctype html>
<html lang="en">
  <body>
    <p id="status"></p>
    <button id="add">Add product 123</button>
    <button id="ship">Ship to the test address</button>
    <button id="order">Order by bank transfer</button>
    <script type="module" src="/order.js"></script>
  </body>
</html>
```

`order.js`

```js
import { createShop } from '@tresen/browser'
import { bankTransfer } from '@tresen/core/bacs'

const shop = createShop({ backend: 'https://wp.example' })
const address = { firstName: 'Ada', lastName: 'Test', address1: 'Street 1', postcode: '10115', city: 'Berlin', country: 'DE' }
const customer = { billing: { ...address, email: 'ada@example.com' }, shipping: address }
const on = (id, action) => document.getElementById(id).addEventListener('click', action)

on('add', () => shop.cart.add(123, 1))
on('ship', () => shop.cart.customer(customer))
on('order', () => {
  // The order is valid only for the cart that the customer saw.
  const { cart } = shop.get().cart
  if (cart) shop.checkout.submit({ customer, payment: bankTransfer(), reviewed: cart })
})

shop.subscribe(({ cart: { cart, error }, checkout }) => {
  const problem = error ?? checkout.error
  document.getElementById('status').textContent = problem?.code ?? checkout.outcome?.state
    ?? (cart ? `${cart.items.length} products, total ${cart.total.amount} in ${cart.total.currency} minor units` : 'The cart is empty.')
})

// Reads the saved cart, follows the other tabs and continues a payment that a reload interrupted.
shop.start()
shop.checkout.recover()
```

A real shop also shows the rates, the items and an open payment. The [JavaScript example](../examples/javascript) does all of that in a few small files, also with cards.

## Use it with another framework

Create one shop for the whole page. Your framework needs only these four parts:

| Part | Use it to |
|---|---|
| `shop.get()` | Read the state. It returns the same object until something changes. |
| `shop.subscribe(listener)` | Get the state now and after every change. It returns a function that stops this. |
| `shop.start()` | Read the saved cart and follow the other tabs. It also returns a function that stops this. |
| `shop.cart`, `shop.checkout`, `shop.order` | Call the actions. |

`subscribe()` follows the store contract of Svelte, so a Svelte component can read `$shop.cart`. In other frameworks, copy the state into a signal or into your own component state.

We test Nuxt, Next.js, TanStack Start and plain JavaScript. Other frameworks can use this package too, but we did not test them yet. [The README](../README.md#works-with-your-framework) lists them, and [the contribution guide](../CONTRIBUTING.md#add-your-framework) shows how to add yours.

## Server rendering

On the server, `createShop()` returns a shop with an empty cart, and its actions throw. Call `shop.start()` only after the hydration of the page, because it can change what the page shows.

---

← [Documentation](README.md) · [How it works](how-it-works.md) →
