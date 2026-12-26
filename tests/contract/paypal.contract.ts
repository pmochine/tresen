import { describe, expect, it } from 'vitest'
import { bankTransfer } from '../../packages/core/src/payments/bacs.ts'
import { payPal } from '../../packages/core/src/payments/paypal.ts'
import { SHOP, control, filled, fixture, fixtureState, value } from './shop.ts'

/** Nobody approves a payment here, because that needs the login of a PayPal customer. */
async function redirected() {
  const shopper = await filled(fixture.tea, 2, payPal({ sandbox: true }))
  const outcome = value(await shopper.submit())
  if (outcome.state !== 'redirect') throw new Error(outcome.state)
  return { ...shopper, order: outcome.orderId, token: new URL(outcome.url).searchParams.get('token') ?? '' }
}

const comeBack = (token: string) => fetch(`${SHOP}/?wc-ajax=ppc-return-url&token=${token}`, { redirect: 'manual' })

describe.runIf(process.env.PAYPAL_SANDBOX_CLIENT_ID)('PayPal (sandbox)', () => {
  it('sends the customer to PayPal and keeps the cart locked', async () => {
    const { checkout, storage, order } = await redirected()
    expect(value(await checkout.recover())).toMatchObject({ state: 'pending', orderId: order })
    expect((await storage.read())?.attempt?.ref?.id).toBe(order)
  })

  it('cancels the payment and places a new order', async () => {
    const { checkout, cart, customer, order } = await redirected()
    expect(value(await checkout.cancel())).toMatchObject({ state: 'cancelled', orderId: order })
    const next = value(await checkout.submit({ customer, payment: bankTransfer(), reviewed: value(await cart.get()) }))
    expect(next.state).toBe('awaiting-transfer')
  })

  it('closes a trashed order and lets the customer edit the cart', async () => {
    const { checkout, cart, storage, order } = await redirected()
    await control({ trash: order })
    expect(value(await checkout.cancel())).toMatchObject({ state: 'cancelled', orderId: order })
    expect((await fixtureState({ statusOf: order })).orderStatus).toBe('trash')
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(await cart.add(fixture.tea, 1)).toMatchObject({ ok: true })
  })

  it('starts a new payment for an order that failed', async () => {
    const { checkout, cart, customer, order, token } = await redirected()
    await control({ status: { id: order, value: 'failed' } })
    expect(value(await checkout.recover())).toMatchObject({ state: 'failed' })
    const next = value(await checkout.submit({ customer, payment: payPal({ sandbox: true }), reviewed: value(await cart.get()) }))
    if (next.state !== 'redirect') throw new Error(next.state)
    expect(new URL(next.url).searchParams.get('token')).not.toBe(token)
    expect(value(await checkout.cancel())?.state).toBe('cancelled')
  })

  it('brings the customer of a cancelled order back to the shop', async () => {
    const { checkout, token, order } = await redirected()
    await checkout.cancel()
    const response = await comeBack(token)
    expect(response.headers.get('location')).toBe('http://localhost:3000/checkout/complete')
    expect(await control()).toContain(order)
  })
})
