import { beforeEach, describe, expect, it } from 'vitest'
import { stripeCard, type StripeActions } from '../../packages/core/src/payments/stripe.ts'
import { control, filled, fixture, fixtureState, isCheckout, value, visitor } from './shop.ts'

const { stripe: mode } = await fixtureState()

/** `authenticate` replaces the 3D Secure dialog, which needs a browser. */
function card(paymentMethod: string, authenticate?: (intentId: string) => Promise<string>, wallet?: 'google_pay') {
  const secrets: string[] = []
  const answer = async (clientSecret: string) => {
    secrets.push(clientSecret)
    if (!authenticate) throw new Error('unexpected 3D Secure')
    return { paymentIntent: { status: await authenticate(clientSecret.split('_secret_')[0]!) } }
  }
  const stripe: StripeActions = {
    handleNextAction: ({ clientSecret }) => answer(clientSecret), confirmCardPayment: answer,
  }
  return { secrets, payment: stripeCard({ stripe, ...(wallet ? { wallet } : {}), createPaymentMethod: async () => ({ paymentMethod: { id: paymentMethod } }) }) }
}

beforeEach(async () => { await control({ fault: '', capture: true, misreport: [] }) })

/** An order whose 3D Secure dialog closed without an answer. */
async function interrupted() {
  const { payment } = card('pm_card_threeDSecure2Required', async () => { throw new Error('page closed') })
  const shopper = await filled(fixture.tea, 2, payment)
  expect(value(await shopper.submit()).state).toBe('pending')
  const attempt = (await shopper.storage.read())?.attempt
  if (!attempt?.ref) throw new Error('no open attempt')
  return { ...shopper, attempt, order: attempt.ref.id }
}

describe(`Stripe card (${mode})`, () => {
  it('pays an order and empties the cart', async () => {
    const before = await control()
    const { submit, cart, reviewed } = await filled(fixture.tea, 2, card('pm_card_visa').payment)
    expect(value(await submit())).toMatchObject({ state: 'paid', total: reviewed.total })
    expect(value(await cart.get()).items).toEqual([])
    expect(await control()).toHaveLength(before.length + 1)
  })

  it('accepts a card that comes from a wallet', async () => {
    const { submit } = await filled(fixture.tea, 2, card('pm_card_visa', undefined, 'google_pay').payment)
    expect(value(await submit()).state).toBe('paid')
  })

  it('reports a declined card and pays the same order with another card', async () => {
    const before = await control()
    const declined = await filled(fixture.tea, 2, card('pm_card_visa_chargeDeclined').payment)
    expect(value(await declined.submit())).toMatchObject({ state: 'failed', serverMessage: expect.stringMatching(/declined/i) })
    expect((await declined.storage.read())?.attempt).toBeUndefined()
    expect(value(await declined.checkout.submit({
      customer: declined.customer, payment: card('pm_card_visa').payment, reviewed: value(await declined.cart.get()),
    })).state).toBe('paid')
    expect(await control()).toHaveLength(before.length + 1)
  })

  it('stops a request before the payment if the cart opened again meanwhile', async () => {
    const { submit, storage } = await filled(fixture.tea, 2, card('pm_card_visa').payment)
    await control({ fault: 'closed-meanwhile' })
    expect(await submit()).toMatchObject({ ok: false, error: { code: 'tresen_attempt_closed' } })
    expect((await storage.read())?.attempt).toBeUndefined()
    await control({ fault: '' })
    expect(value(await submit()).state).toBe('paid')
  })

  it('accepts a payment that the shop captures later', async () => {
    await control({ capture: false })
    const { submit, cart } = await filled(fixture.tea, 2, card('pm_card_visa').payment)
    expect(value(await submit()).state).toBe('on-hold')
    expect(value(await cart.get()).items).toEqual([])
  })

  it.runIf(mode === 'fake')('confirms the payment in a browser that lost the session', async () => {
    const { attempt } = await interrupted()
    const intent = (await fixtureState({ intentOf: attempt.ref!.id })).intent
    await control({ authenticated: intent })
    expect(value(await visitor().checkout.verify(attempt.ref!)).state).toBe('paid')
  })

  it('does not touch an order that another request works on', async () => {
    const { checkout, order } = await interrupted()
    await control({ lock: order, locked: true })
    expect(value(await checkout.cancel())?.state).toBe('pending')
    await control({ lock: order, locked: false })
    expect(value(await checkout.cancel())?.state).toBe('cancelled')
  })

  it.runIf(mode === 'fake')('ends the payment of a trashed order before reopening the cart', async () => {
    const { checkout, cart, storage, order } = await interrupted()
    const { intent } = await fixtureState({ intentOf: order })
    await control({ trash: order })
    expect(await cart.add(fixture.tea, 1)).toMatchObject({ ok: false, error: { code: 'attempt-open' } })
    expect(value(await checkout.recover())?.state).toBe('cancelled')
    expect(await fixtureState({ statusOf: order, intentStatusOf: intent })).toMatchObject({
      orderStatus: 'trash', intentStatus: 'canceled',
    })
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(await cart.add(fixture.tea, 1)).toMatchObject({ ok: true })
  })

  it('ends a payment that the gateway did not save', async () => {
    const { checkout, storage, order, attempt } = await interrupted()
    const { intent } = await fixtureState({ intentOf: order })
    await control({ forget: order, quiet: attempt.id })
    expect(value(await checkout.cancel())?.state).toBe('cancelled')
    expect((await fixtureState({ intentOf: order })).intent).toBe(intent)
    expect((await storage.read())?.attempt).toBeUndefined()
  })

  it.each(['recover', 'expire'])('finds the money after the connection to Stripe broke (%s)', async (way) => {
    const before = await control()
    const { submit, checkout, storage, cart } = await filled(fixture.tea, 2, card('pm_card_visa').payment)
    await control({ fault: 'stripe-reply-lost' })
    expect(value(await submit()).state).toBe('unknown')
    const attempt = (await storage.read())?.attempt
    if (!attempt?.ref) throw new Error('no open attempt')
    expect(await cart.add(fixture.tea, 1)).toMatchObject({ ok: false, error: { code: 'attempt-open' } })
    // WooCommerce must not cancel the order while nobody knows the result.
    const state = await fixtureState({ fault: '', status: { id: attempt.ref.id, value: 'pending' }, expire: attempt.ref.id })
    expect(state.expired).toBe(false)
    const later = await fixtureState({ quiet: attempt.id, ...(way === 'expire' ? { expire: attempt.ref.id } : {}) })
    if (way === 'expire') expect(later.expired).toBe(false)
    expect(value(await checkout.recover())?.state).toBe('paid')
    expect(await control()).toHaveLength(before.length + 1)
  })

  it('opens the cart if the payment never started', async () => {
    const { submit, checkout, storage } = await filled(fixture.tea, 2, card('pm_card_visa').payment)
    await control({ fault: 'before-payment' })
    expect(value(await submit()).state).toBe('pending')
    await control({ fault: '' })
    expect(value(await checkout.cancel())?.state).toBe('cancelled')
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(value(await submit()).state).toBe('paid')
  })

  it.runIf(mode === 'fake')('starts no payment if the shop cannot save the order, and then orders only what is left', async () => {
    const before = await fixtureState()
    const { submit, cart, storage, customer, checkout } = await filled(fixture.voucher, 1, card('pm_card_visa').payment)
    const both = value(await cart.add(fixture.tea, 1))
    await control({ fault: 'save-fails' })
    expect(await submit(both)).toMatchObject({ ok: false, error: { code: 'woocommerce_rest_checkout_order_not_saved', delivery: 'rejected' } })
    const after = await fixtureState({ fault: '' })
    expect(after.payments).toBe(before.payments)
    expect((await storage.read())?.attempt).toBeUndefined()

    const { key } = both.items.find((item) => item.name === 'Voucher')!
    const rest = value(await cart.remove({ key, previous: 1 }))
    const placed = value(await checkout.submit({ customer, reviewed: rest, payment: card('pm_card_visa').payment }))
    expect(placed).toMatchObject({ state: 'paid', total: rest.total })
    const end = await fixtureState({ statusOf: (placed as { orderId: number }).orderId })
    expect(end.items).toEqual(['Tea'])
    expect(end.payments).toBe(before.payments + 1)
    expect(end.orders).toHaveLength(before.orders.length + 1)
  })

  it('does not cancel while the checkout request runs, but after its death', async () => {
    const { checkout, attempt } = await interrupted()
    await control({ running: attempt.id, dead: false })
    expect(value(await checkout.cancel())?.state).toBe('pending')
    await control({ running: attempt.id, dead: true })
    expect(value(await checkout.cancel())?.state).toBe('cancelled')
  })

  it('never pays twice after a lost reply', async () => {
    const before = await control()
    const { submit, network } = await filled(fixture.tea, 2, card('pm_card_visa').payment)
    network.intercept = async (method, path, send) => {
      const response = await send()
      if (isCheckout(method, path)) throw new TypeError('reply lost')
      return response
    }
    expect(value(await submit()).state).toBe('paid')
    expect(await control()).toHaveLength(before.length + 1)
  })

  it.runIf(mode === 'fake')('confirms the payment right after 3D Secure', async () => {
    const { payment, secrets } = card('pm_card_threeDSecure2Required', async (intentId) => {
      await control({ authenticated: intentId })
      return 'succeeded'
    })
    const { submit, cart } = await filled(fixture.tea, 2, payment)
    expect(value(await submit()).state).toBe('paid')
    expect(secrets).toHaveLength(1)
    expect(value(await cart.get()).items).toEqual([])
  })

  it.runIf(mode === 'fake')('does not cancel a payment that succeeded meanwhile', async () => {
    const { payment } = card('pm_card_threeDSecure2Required', async (intentId) => {
      await control({ authenticated: intentId })
      return 'requires_payment_method'
    })
    const { submit } = await filled(fixture.tea, 2, payment)
    expect(value(await submit()).state).toBe('paid')
  })

  it('ends the payment after a declined 3D Secure and allows a new order', async () => {
    const { payment } = card('pm_card_threeDSecure2Required', async () => 'requires_payment_method')
    const { submit, checkout, cart, customer, storage } = await filled(fixture.tea, 2, payment)
    expect(value(await submit()).state).toBe('cancelled')
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(value(await checkout.submit({
      customer, payment: card('pm_card_visa').payment, reviewed: value(await cart.get()),
    })).state).toBe('paid')
  })

  it('ends the open payment of an order that the merchant cancelled', async () => {
    const { checkout, storage, order } = await interrupted()
    await control({ status: { id: order, value: 'cancelled' } })
    // Only an answer of Stripe can open the cart.
    await control({ lock: order, locked: true })
    expect(value(await checkout.recover())?.state).toBe('unknown')
    expect((await storage.read())?.attempt).toBeDefined()
    await control({ lock: order, locked: false })
    expect(value(await checkout.recover())?.state).toBe('cancelled')
    expect((await storage.read())?.attempt).toBeUndefined()
  })

  it.runIf(mode === 'fake')('records the money that arrived after the merchant cancelled the order', async () => {
    const { checkout, order } = await interrupted()
    await control({ status: { id: order, value: 'cancelled' }, authenticated: (await fixtureState({ intentOf: order })).intent })
    expect(value(await checkout.recover())?.state).toBe('paid')
  })

  it.runIf(mode === 'fake')('refunds the late money of a cancelled order once and never reports it as paid', async () => {
    const { checkout, order, storage, open, cart } = await interrupted()
    const { intent } = await fixtureState({ intentOf: order })
    // The customer passes 3D Secure after the merchant cancelled the order. Stripe reports it twice.
    await control({ status: { id: order, value: 'cancelled' }, authenticated: intent })
    for (let delivery = 0; delivery < 2; delivery++) {
      const state = await fixtureState({ succeeded: intent, statusOf: order, intentStatusOf: intent })
      expect(state).toMatchObject({ orderStatus: 'cancelled', paid: false, refunds: 1, refundAttempts: 1 })
      expect(value(await open().checkout.recover())?.state).toBe('unknown')
      expect((await storage.read())?.attempt).toBeDefined()
    }
    expect(await fixtureState({ statusOf: order, intentStatusOf: intent })).toMatchObject({ orderStatus: 'cancelled', paid: false, refunds: 1, refundAttempts: 1 })

    // The merchant records the refund, and the customer can order again.
    await control({ status: { id: order, value: 'refunded' } })
    expect(value(await checkout.recover())?.state).toBe('refunded')
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(await cart.add(fixture.tea, 1)).toMatchObject({ ok: true })
  })

  it.runIf(mode === 'fake')('refunds nothing if the shop recorded the late money before the webhooks', async () => {
    const { checkout, order, attempt } = await interrupted()
    const { intent } = await fixtureState({ intentOf: order })
    await control({ status: { id: order, value: 'cancelled' }, authenticated: intent })
    expect(value(await checkout.recover())?.state).toBe('paid')
    for (let delivery = 0; delivery < 2; delivery++) {
      expect(await fixtureState({ succeeded: intent, statusOf: order, intentStatusOf: intent })).toMatchObject({ orderStatus: 'processing', paid: true, refunds: 0, refundAttempts: 0 })
    }
    expect(value(await visitor().checkout.verify(attempt.ref!)).state).toBe('paid')
  })

  const lower = { amount: 100 }
  const higher = { amount: 999_999 }
  const foreign = { currency: 'usd' }

  const directly = [lower, higher, foreign].flatMap(misreport => [true, false].map(capture => ({ misreport, capture })))

  it.runIf(mode === 'fake').each(directly)('puts the order on hold if Stripe takes other money without 3D Secure (%j)', async ({ misreport, capture }) => {
    await control({ capture, misreport })
    const { submit, cart, storage } = await filled(fixture.tea, 2, card('pm_card_visa').payment)
    const outcome = value(await submit())
    expect(outcome.state).toBe('on-hold')
    const order = (outcome as { orderId: number }).orderId
    // The order is placed, so the customer has nothing left to pay.
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(value(await cart.get()).items).toEqual([])
    const held = await fixtureState({ statusOf: order, misreport: [] })
    expect(held).toMatchObject({ orderStatus: 'on-hold', paid: false })
    const reported = { 100: '1.00 EUR', 999_999: '9999.99 EUR' }[(misreport as { amount?: number }).amount ?? 0] ?? '29.75 USD'
    expect(held.notes.filter(note => note.includes(reported) && note.includes('29.75 EUR'))).toHaveLength(1)
    // The merchant accepts the payment.
    expect(await fixtureState({ status: { id: order, value: 'processing' }, statusOf: order })).toMatchObject({ orderStatus: 'processing', paid: true })
  })

  it.runIf(mode === 'fake').each([
    { capture: false, events: ['charge.captured'] },
    { capture: true, events: ['review.opened', 'review.closed'] },
  ])('keeps the order on hold if a later webhook reports the other money as paid (%j)', async ({ capture, events }) => {
    const pay = async (misreport: object) => {
      await control({ capture, misreport })
      const { submit } = await filled(fixture.tea, 2, card('pm_card_visa').payment)
      const { orderId } = value(await submit()) as { orderId: number }
      for (const type of events) await control({ webhook: { id: orderId, type } })
      return (await fixtureState({ statusOf: orderId })).orderStatus
    }
    expect(await pay([])).toBe('processing')
    expect(await pay(lower)).toBe('on-hold')
  })

  it.runIf(mode === 'fake').each([lower, higher, foreign])('never reports paid if Stripe confirms other money after 3D Secure (%j)', async (misreport) => {
    const { payment } = card('pm_card_threeDSecure2Required', async (intentId) => {
      await control({ authenticated: intentId, misreport })
      return 'succeeded'
    })
    const { submit, open, storage, customer, reviewed } = await filled(fixture.tea, 2, payment)
    expect(value(await submit()).state).toBe('pending')
    const order = (await storage.read())!.attempt!.ref!.id
    // Stripe has some money, so nothing may open the cart for another payment.
    expect(value(await open().checkout.cancel())?.state).toBe('pending')
    expect((await storage.read())?.attempt).toBeDefined()
    expect(await open().checkout.submit({ customer, reviewed, payment })).toMatchObject({ ok: false, error: { code: 'attempt-open' } })
    expect((await fixtureState({ statusOf: order })).orderStatus).toBe('pending')
  })

  it.runIf(mode === 'fake').each([lower, foreign])('never reports paid if Stripe lists other money after a lost reply (%j)', async (misreport) => {
    const { submit, open, storage } = await filled(fixture.tea, 2, card('pm_card_visa').payment)
    await control({ fault: 'stripe-reply-lost', misreport })
    expect(value(await submit()).state).toBe('unknown')
    const attempt = (await storage.read())!.attempt!
    await control({ fault: '', quiet: attempt.id })
    expect(value(await open().checkout.recover())?.state).toBe('unknown')
    expect((await storage.read())?.attempt).toBeDefined()
    // The gateway marks the order as failed, and the plugin does not trust this status.
    expect((await fixtureState({ statusOf: attempt.ref!.id })).orderStatus).toBe('failed')
  })

  it('keeps an interrupted 3D Secure locked until the customer stops it', async () => {
    const { open, cart, storage } = await interrupted()
    expect(await cart.add(fixture.tea, 1)).toMatchObject({ ok: false, error: { code: 'attempt-open' } })
    const reloaded = open()
    expect(value(await reloaded.checkout.recover())?.state).toBe('pending')
    expect(value(await reloaded.checkout.cancel())?.state).toBe('cancelled')
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(value(await reloaded.cart.add(fixture.tea, 1)).items[0]?.quantity).toBe(3)
  })
})
