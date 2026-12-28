'use client'

import { decodeHtmlEntities, type Outcome, type Result } from '@tresen/core'
import { bankTransfer } from '@tresen/core/bacs'
import { payPal } from '@tresen/core/paypal'
import { useTresenCard, useTresenCart, useTresenCheckout, type WalletApproval } from '@tresen/react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { reveal } from 'tresen-example-shared/focus'
import { explain, formatGross, formatMoney, issuesOf, refusedField } from 'tresen-example-shared/format'
import { CardField, WalletButtons } from './payment-fields.tsx'
import { useSite, type AddressForm } from './site.tsx'

const RUNNING: Record<string, string> = {
  preparing: 'We check your cart.', submitting: 'We send your order.',
  challenging: 'Your bank asks for your approval.', verifying: 'We check your payment.',
}
const PLACED = new Set(['paid', 'awaiting-transfer', 'on-hold', 'refunded'])
const FIELDS: [keyof AddressForm, string, string][] = [
  ['email', 'Email', 'email'], ['firstName', 'First name', 'given-name'], ['lastName', 'Last name', 'family-name'],
  ['address1', 'Street', 'address-line1'], ['postcode', 'Postcode', 'postal-code'], ['city', 'City', 'address-level2'],
]

/** Explains why the last try did not end with an order. */
function problemOf({ outcome, error }: Pick<ReturnType<typeof useTresenCheckout>, 'outcome' | 'error'>): string {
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

export function Checkout() {
  const { Link, go, form, setForm, stripeKey } = useSite()
  const { cart, pending, error: cartError, refresh, customer: sendCustomer, shipping } = useTresenCart()
  const checkout = useTresenCheckout()
  const { state, open, submit, recover, cancel } = checkout
  const card = useTresenCard({ element: { hidePostalCode: true } })
  const [method, setMethod] = useState<'stripe' | 'paypal' | 'bacs'>(stripeKey ? 'stripe' : 'bacs')
  const [addressSaved, setAddressSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  // The items that the customer saw here. Another tab can change the cart at any time.
  const [seen, setSeen] = useState('')
  const [changed, setChanged] = useState(false)
  // Where the keyboard goes on after the form changed.
  const [target, setTarget] = useState('')
  const steps = useRef<HTMLFormElement>(null)
  const latestCart = useRef(cart)
  useEffect(() => { latestCart.current = cart })

  const progress = RUNNING[state] ?? ''
  const unfinished = open && !progress
  const refused = refusedField(cartError)
  const filled = Boolean(cart?.items.length)
  // The result of an earlier try must not stay on the page while the next one runs.
  const problem = progress ? '' : changed ? explain({ kind: 'conflict', code: 'cart-changed' }) : problemOf(checkout)

  // While the form saves, it is inert, and then it shows other fields. So the browser forgets the focus.
  useEffect(() => { if (target) steps.current?.querySelector<HTMLElement>(target)?.focus() }, [target])

  function customer() {
    const { email, ...name } = form
    const address = { ...name, country: 'DE' }
    return { billing: { ...address, email }, shipping: address }
  }

  function settle(result: Result<Outcome | null>, cancelling = false) {
    if (!result.ok || !result.value) return
    if (result.value.state === 'redirect') location.assign(result.value.url)
    else if (PLACED.has(result.value.state)) go(cancelling ? '/checkout/complete?kept' : '/checkout/complete')
  }

  // In development, React runs effects twice, but one recovery is enough.
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    // Only for tests: the gateway refuses a second payment for the same email address and cart.
    // A real shop must keep this protection, so never invent an address there.
    if (!form.email) setForm({ ...form, email: `customer-${crypto.randomUUID().slice(0, 8)}@example.com` })
    // Continues a payment that a reload interrupted.
    void recover().then((result) => settle(result))
  })

  async function saveAddress(event: FormEvent) {
    event.preventDefault()
    if (addressSaved) return
    setSaving(true)
    setTarget('')
    const result = await sendCustomer(customer())
    setAddressSaved(result.ok)
    if (result.ok) setSeen(result.value.revision)
    setSaving(false)
    setTarget(result.ok ? 'legend' : '[aria-invalid=true], button')
  }

  async function payWithWallet({ customer: walletCustomer, payment, reviewed }: WalletApproval) {
    const result = await submit({ customer: walletCustomer ?? customer(), payment, reviewed })
    settle(result)
    return result
  }

  async function order() {
    const payment = method === 'bacs' ? bankTransfer() : method === 'paypal' ? payPal({ sandbox: true }) : card.payment()
    if (!cart || !payment) return
    const swapped = cart.revision !== seen
    setChanged(swapped)
    setSeen(cart.revision)
    if (swapped) return
    settle(await submit({ customer: customer(), payment, reviewed: cart }))
    // After a refusal, the page shows the new cart and asks again.
    setSeen(latestCart.current?.revision ?? '')
  }

  return (
    <>
      <h1>Checkout</h1>
      {problem && <p key={problem} ref={reveal} className="error" role="alert" data-test="problem">{problem}</p>}
      {issuesOf(cart) && <p className="error" role="alert" data-test="issues">{issuesOf(cart)} <Link href="/">Change the cart</Link></p>}
      {progress && <p className="notice" role="status" data-test="progress">{progress}</p>}

      {unfinished && (
        <section className="notice" data-test="unfinished">
          <h2 ref={reveal}>Your payment is not finished</h2>
          <p>The cart stays locked until it is clear what happened to your payment. So you never pay twice.</p>
          <div className="actions">
            <button onClick={async () => settle(await recover())}>Check again</button>
            <button onClick={async () => settle(await cancel(), true)}>Cancel the payment</button>
          </div>
        </section>
      )}
      {/* Without an answer of the shop, nobody knows if the cart is empty. */}
      {!unfinished && !filled && !progress && (cartError && !cart
        ? <p className="error" role="alert">{explain(cartError)} <button onClick={refresh}>Try again</button></p>
        : <p>The cart is empty. <Link href="/">Go to the products</Link></p>)}

      {stripeKey && filled && !unfinished && !addressSaved && (
        <div inert={progress !== ''}><WalletButtons express approve={payWithWallet} /></div>
      )}

      {/* The form stays on the page during a payment, because Stripe needs its card field until the end. */}
      <form ref={steps} hidden={!filled || unfinished} inert={progress !== '' || saving} onSubmit={saveAddress}>
        <fieldset>
          <legend tabIndex={-1}>1. Address</legend>
          {addressSaved ? (
            <>
              <p>{form.firstName} {form.lastName}<br />{form.address1}<br />{form.postcode} {form.city}<br />{form.email}</p>
              {/* Without the keys, React turns this button into the other one during the click, and that sends the form. */}
              <button key="change" type="button" onClick={() => { setAddressSaved(false); setTarget('input') }}>Change the address</button>
            </>
          ) : (
            <>
              {FIELDS.map(([name, label, autoComplete]) => (
                <label key={name}>{label} <input type={name === 'email' ? 'email' : 'text'} required aria-invalid={refused === name} aria-describedby={refused === name ? 'address-error' : undefined} autoComplete={autoComplete} value={form[name]} onChange={(event) => setForm({ ...form, [name]: event.target.value })} /></label>
              ))}
              <button key="continue" type="submit">Continue</button>
            </>
          )}
        </fieldset>
        {cartError && <p id="address-error" className="error" role="alert">{explain(cartError)}</p>}

        {addressSaved && cart && (
          <>
            {cart.needsShipping && (
              <fieldset>
                <legend>2. Shipping</legend>
                {cart.rates.map((rate) => (
                  <label key={rate.id} className="choice">
                    <input type="radio" name="rate" checked={rate.selected} onChange={() => shipping(rate.packageId, rate.id)} />
                    {rate.name} ({formatGross(rate.cost)})
                  </label>
                ))}
              </fieldset>
            )}
            <fieldset>
              <legend>3. Payment</legend>
              {stripeKey && <WalletButtons approve={payWithWallet} />}
              {stripeKey && <label className="choice"><input type="radio" name="method" checked={method === 'stripe'} onChange={() => setMethod('stripe')} /> Card</label>}
              {cart.gateways.includes('ppcp-gateway') && <label className="choice"><input type="radio" name="method" checked={method === 'paypal'} onChange={() => setMethod('paypal')} /> PayPal</label>}
              <label className="choice"><input type="radio" name="method" checked={method === 'bacs'} onChange={() => setMethod('bacs')} /> Bank transfer</label>
              {method === 'stripe' && <CardField card={card} />}
            </fieldset>
            <fieldset data-test="summary">
              <legend>4. Your order</legend>
              <dl>
                {cart.items.map((item) => (
                  <div key={item.key} className="row"><dt>{item.quantity} × {decodeHtmlEntities(item.name)}</dt><dd>{formatGross(item.subtotal)}</dd></div>
                ))}
                {cart.discount.net.amount > 0 && <div className="row"><dt>Discount</dt><dd>−{formatGross(cart.discount)}</dd></div>}
                {cart.fees.net.amount !== 0 && <div className="row"><dt>Fees</dt><dd>{formatGross(cart.fees)}</dd></div>}
                {cart.shipping && <div className="row"><dt>Shipping</dt><dd>{formatGross(cart.shipping)}</dd></div>}
              </dl>
              <p className="total">Total <strong data-test="total">{formatMoney(cart.total)}</strong></p>
              <p>Includes {formatMoney(cart.tax)} tax.</p>
            </fieldset>
            {/* Only a click orders. The Enter key in a field must not. */}
            <button type="button" className="pay" onClick={order} disabled={pending || (method === 'stripe' && !card.complete)}>Order and pay</button>
          </>
        )}
      </form>
    </>
  )
}
