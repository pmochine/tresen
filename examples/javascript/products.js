import { decodeHtmlEntities } from '@tresen/core'
import { explain, formatGross, formatMinor, issuesOf } from 'tresen-example-shared/format'
import { $, create, onOpen, say } from './page.js'
import { BACKEND, shop } from './shop.js'

let products = []

onOpen('products', async () => {
  if (products.length) return
  products = await (await fetch(`${BACKEND}/wp-json/wc/store/v1/products`)).json()
  draw(shop.get())
})

function offer({ id, name, is_in_stock, prices }, locked) {
  const price = formatMinor(Number(prices.price), prices.currency_code, prices.currency_minor_unit)
  return create('li', {},
    create('strong', {}, name),
    create('span', {}, price),
    is_in_stock ? create('button', { disabled: locked, onclick: () => shop.cart.add(id, 1) }, `Add ${name}`) : 'Sold out',
  )
}

function line({ key, name, quantity, total }, locked) {
  const title = decodeHtmlEntities(name)
  const change = (next) => () => shop.cart.update({ key, previous: quantity, quantity: next })
  return create('li', {},
    create('span', {}, title),
    create('span', { className: 'quantity' },
      create('button', { ariaLabel: `One ${title} less`, disabled: locked || quantity < 2, onclick: change(quantity - 1) }, '−'),
      create('span', { data: { test: 'quantity' } }, String(quantity)),
      create('button', { ariaLabel: `One ${title} more`, disabled: locked, onclick: change(quantity + 1) }, '+'),
    ),
    create('span', {}, formatGross(total)),
    create('button', { disabled: locked, onclick: () => shop.cart.remove({ key, previous: quantity }) }, 'Remove'),
  )
}

function draw({ cart: { cart, error, pending }, checkout: { open } }) {
  const items = cart?.items ?? []
  const locked = pending || open
  $('offers').replaceChildren(...products.map((product) => offer(product, locked)))
  $('lines').replaceChildren(...items.map((item) => line(item, locked)))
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
