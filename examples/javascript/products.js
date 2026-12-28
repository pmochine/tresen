import { decodeHtmlEntities } from '@tresen/core'
import { explain, formatGross, formatMinor, issuesOf } from 'tresen-example-shared/format'
import { $, create, keepFocus, onOpen, say } from './page.js'
import { BACKEND, shop } from './shop.js'

let products = []

onOpen('products', async () => {
  if (products.length) return
  products = await (await fetch(`${BACKEND}/wp-json/wc/store/v1/products`)).json()
  draw(shop.get())
})

/** During a change, a button does nothing. A disabled one would lose the focus of the keyboard. */
function button(id, text, action, { ready = true, ...properties } = {}) {
  const { cart: { pending }, checkout: { open } } = shop.get()
  const idle = ready && !pending
  return create('button', { id, ...properties, disabled: open, ariaDisabled: !idle, onclick: () => { if (idle) action() } }, text)
}

function offer({ id, name, is_in_stock, prices }) {
  const price = formatMinor(Number(prices.price), prices.currency_code, prices.currency_minor_unit)
  return create('li', {},
    create('strong', {}, name),
    create('span', {}, price),
    is_in_stock ? button(`add-${id}`, `Add ${name}`, () => shop.cart.add(id, 1)) : 'Sold out',
  )
}

function line({ key, name, quantity, total }) {
  const title = decodeHtmlEntities(name)
  const change = (next) => () => shop.cart.update({ key, previous: quantity, quantity: next })
  return create('li', {},
    create('span', {}, title),
    create('span', { className: 'quantity' },
      button(`less-${key}`, '−', change(quantity - 1), { ariaLabel: `One ${title} less`, ready: quantity > 1 }),
      create('span', { data: { test: 'quantity' } }, String(quantity)),
      button(`more-${key}`, '+', change(quantity + 1), { ariaLabel: `One ${title} more` }),
    ),
    create('span', {}, formatGross(total)),
    button(`remove-${key}`, 'Remove', () => shop.cart.remove({ key, previous: quantity })),
  )
}

function draw({ cart: { cart, error }, checkout: { open } }) {
  const items = cart?.items ?? []
  keepFocus(() => {
    $('offers').replaceChildren(...products.map(offer))
    $('lines').replaceChildren(...items.map(line))
  }, $('cart-title'))
  $('locked').hidden = !open
  // Without an answer of the shop, nobody knows if the cart is empty.
  const unknown = Boolean(error && !cart)
  $('reload').hidden = !unknown
  $('empty').hidden = items.length > 0 || open || unknown
  $('to-checkout').hidden = items.length === 0
  $('count').textContent = open ? 'open payment' : String(items.reduce((sum, { quantity }) => sum + quantity, 0))
  say('cart-issues', issuesOf(cart))
  say('cart-error', error ? explain(error) : '')
}

$('reload').addEventListener('click', () => shop.cart.refresh())
shop.subscribe(draw)
