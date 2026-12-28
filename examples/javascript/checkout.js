import { createCard } from '@tresen/browser'
import { decodeHtmlEntities } from '@tresen/core'
import { bankTransfer } from '@tresen/core/bacs'
import { reveal } from 'tresen-example-shared/focus'
import { explain, formatGross, formatMoney, issuesOf, refusedField } from 'tresen-example-shared/format'
import { $, create, go, keepFocus, onOpen, say } from './page.js'
import { shop } from './shop.js'

const RUNNING = {
  preparing: 'We check your cart.', submitting: 'We send your order.',
  challenging: 'Your bank asks for your approval.', verifying: 'We check your payment.',
}
const PLACED = new Set(['paid', 'awaiting-transfer', 'on-hold', 'refunded'])

const form = $('form')
const stripeKey = import.meta.env.VITE_STRIPE_KEY
const card = stripeKey ? createCard(stripeKey, { element: { hidePostalCode: true } }) : null
let addressSaved = false
let saving = false
let changed = false
// The items that the customer saw here. Another tab can change the cart at any time.
let seen = ''

function customer() {
  const { method, rate, email, ...name } = Object.fromEntries(new FormData(form))
  const address = { ...name, country: 'DE' }
  return { billing: { ...address, email }, shipping: address }
}

function settle(result, cancelling = false) {
  if (!result.ok || !result.value) return
  if (result.value.state === 'redirect') location.assign(result.value.url)
  else if (PLACED.has(result.value.state)) go(cancelling ? '/checkout/complete?kept' : '/checkout/complete')
}

/** Explains why the last try did not end with an order. */
function problemOf({ outcome, error }) {
  if (changed) return explain({ kind: 'conflict', code: 'cart-changed' })
  if (error) return explain(error)
  if (outcome?.state === 'failed') return `Your payment failed. ${decodeHtmlEntities(outcome.serverMessage ?? '')} You can try again.`
  if (outcome?.state === 'cancelled') {
    // With a message, the payment method refused the order, for example because the customer already paid for the same cart.
    const reason = decodeHtmlEntities(outcome.serverMessage ?? '')
    return reason ? `Your order was cancelled. ${reason}` : 'The payment was cancelled. You can try again.'
  }
  if (outcome?.state === 'check-email') return 'We cannot find your order. Look at your email before you order again.'
  return ''
}

const row = (name, value) => [create('dt', {}, name), create('dd', {}, value)]

function drawOrder(cart) {
  keepFocus(() => $('rates').replaceChildren(...cart.rates.map(({ id, packageId, name, cost, selected }) => create('label', { className: 'choice' },
    create('input', { type: 'radio', id: `rate-${packageId}-${id}`, name: 'rate', checked: selected, onchange: () => shop.cart.shipping(packageId, id) }),
    `${name} (${formatGross(cost)})`,
  ))))
  $('summary').replaceChildren(
    ...cart.items.flatMap(({ quantity, name, subtotal }) => row(`${quantity} × ${decodeHtmlEntities(name)}`, formatGross(subtotal))),
    ...(cart.discount.net.amount ? row('Discount', `−${formatGross(cart.discount)}`) : []),
    ...(cart.shipping ? row('Shipping', formatGross(cart.shipping)) : []),
  )
  $('total').textContent = formatMoney(cart.total)
}

function draw() {
  const { cart: { cart, error, pending }, checkout } = shop.get()
  const progress = RUNNING[checkout.state] ?? ''
  const unfinished = checkout.open && !progress
  const filled = Boolean(cart?.items.length)
  const problem = progress ? '' : problemOf(checkout)
  const fresh = problem !== $('problem').textContent
  say('progress', progress)
  say('problem', problem)
  say('issues', issuesOf(cart))
  if (problem && fresh) reveal($('problem'))
  const stuck = unfinished && $('unfinished').hidden
  $('unfinished').hidden = !unfinished
  if (stuck) reveal($('unfinished-title'))
  // Without an answer of the shop, nobody knows if the cart is empty.
  const unknown = Boolean(error && !cart) && !unfinished && !progress
  say('no-answer', unknown ? explain(error) : '')
  $('reload-checkout').hidden = !unknown
  $('nothing').hidden = filled || unfinished || unknown || progress !== ''
  form.hidden = !filled || unfinished
  form.inert = progress !== '' || saving
  $('address-form').hidden = addressSaved
  $('address-saved').hidden = !addressSaved
  say('address-error', error ? explain(error) : '')
  for (const name of ['email', 'postcode']) form[name].ariaInvalid = refusedField(error) === name
  $('payment').hidden = !addressSaved
  const byCard = form.method.value === 'stripe'
  $('card-box').hidden = !byCard
  $('pay').disabled = pending || (byCard && !card?.get().complete)
  if (cart) drawOrder(cart)
}

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (addressSaved) return
  const details = customer()
  // The customer must not change a field now, because the page would show another address than the order has.
  saving = true
  draw()
  const result = await shop.cart.customer(details)
  saving = false
  addressSaved = result.ok
  if (result.ok) seen = result.value.revision
  const { firstName, lastName, address1, postcode, city, email } = details.billing
  $('address-text').textContent = `${firstName} ${lastName}, ${address1}, ${postcode} ${city}, ${email}`
  draw()
  // While the form saved, it was inert, so the browser forgot the focus.
  const next = result.ok ? $('saved-title') : form.querySelector('[aria-invalid=true]') ?? $('continue')
  next.focus()
})

$('change-address').addEventListener('click', () => {
  addressSaved = false
  draw()
  form.email.focus()
})

$('pay').addEventListener('click', async () => {
  const { cart } = shop.get().cart
  const payment = form.method.value === 'stripe' ? card.payment() : bankTransfer()
  if (!cart || !payment) return
  changed = cart.revision !== seen
  seen = cart.revision
  draw()
  if (changed) return
  settle(await shop.checkout.submit({ customer: customer(), payment, reviewed: cart }))
  // After a refusal, the page shows the new cart and asks again.
  seen = shop.get().cart.cart?.revision ?? ''
})

$('reload-checkout').addEventListener('click', () => shop.cart.refresh())
$('recover').addEventListener('click', async () => settle(await shop.checkout.recover()))
$('cancel').addEventListener('click', async () => settle(await shop.checkout.cancel(), true))
form.addEventListener('change', draw)

if (card) {
  $('card-choice').hidden = false
  form.method.value = 'stripe'
  card.mount($('card'))
  card.subscribe(({ status, message }) => {
    $('card').dataset.status = status
    say('card-message', status === 'failed' ? 'Stripe did not load. Use the bank transfer, or reload the page.' : message)
    draw()
  })
}

onOpen('checkout', async () => {
  addressSaved = false
  changed = false
  // Only for tests: the gateway refuses a second payment for the same email address and cart.
  // A real shop must keep this protection, so never invent an address there.
  form.email.value ||= `customer-${crypto.randomUUID().slice(0, 8)}@example.com`
  draw()
  // Continues a payment that a reload interrupted.
  settle(await shop.checkout.recover())
})

shop.subscribe(draw)
