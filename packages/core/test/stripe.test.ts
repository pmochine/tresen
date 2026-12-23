import { describe, expect, it, vi } from 'vitest'
import type { Cart, Customer } from '../src/cart.ts'
import { stripeCard, type StripeActions } from '../src/payments/stripe.ts'

const customer = {} as Customer
const cart = {} as Cart
const redirect = '#wc-stripe-confirm-pi:42:pi_1_secret_2:nonce'

function adapter(actions: Partial<StripeActions> = {}, created: object = { paymentMethod: { id: 'pm_1' } }) {
  const stripe = { handleNextAction: vi.fn(), confirmCardPayment: vi.fn(), ...actions }
  return { stripe, card: stripeCard({ stripe, createPaymentMethod: async () => created }) }
}

function run(actions: Partial<StripeActions>) {
  const action = adapter(actions).card.interpret?.({ status: 'success', details: { redirect } }, 42)
  if (action?.kind !== 'challenge') throw new Error('no challenge')
  return action.run()
}

describe('stripeCard', () => {
  it('sends the payment method', async () => {
    expect(await adapter().card.prepare(customer, cart)).toEqual({ ok: true, value: { data: [
      { key: 'payment_method', value: 'stripe' }, { key: 'wc-stripe-payment-method', value: 'pm_1' }, { key: 'wc-stripe-is-deferred-intent', value: true },
    ] } })
  })

  it.each([
    [{ error: { type: 'validation_error', code: 'incomplete_number', message: 'Incomplete' } }, { kind: 'validation', code: 'incomplete_number', serverMessage: 'Incomplete' }],
    [{ error: { type: 'api_connection_error' } }, { kind: 'gateway', code: 'card-rejected' }],
    [{}, { kind: 'gateway', code: 'invalid-payment-method' }],
    [{ paymentMethod: { id: '../x' } }, { kind: 'gateway', code: 'invalid-payment-method' }],
  ])('reports %j', async (created, error) => {
    expect(await adapter({}, created).card.prepare(customer, cart)).toEqual({ ok: false, error })
  })

  it.each([
    [{}], [{ redirect: 'https://shop.example/order-received/42' }], [{ redirect: '#wc-stripe-confirm-si:42:seti_1_secret_2:n' }],
    [{ redirect: '#wc-stripe-confirm-pi:43:pi_1_secret_2:nonce' }],
  ])('only verifies after %j', (details) => {
    expect(adapter().card.interpret?.({ status: 'success', details }, 42)).toEqual({ kind: 'verify' })
  })

  it.each(['succeeded', 'processing', 'requires_capture'])('completes with %s', async (status) => {
    const handleNextAction = vi.fn(async () => ({ paymentIntent: { status } }))
    expect(await run({ handleNextAction })).toBe('completed')
    expect(handleNextAction).toHaveBeenCalledWith({ clientSecret: 'pi_1_secret_2' })
  })

  it('confirms once if Stripe still needs an action', async () => {
    const confirmCardPayment = vi.fn(async () => ({ paymentIntent: { status: 'requires_action' } }))
    await expect(run({ handleNextAction: async () => ({ paymentIntent: { status: 'requires_action' } }), confirmCardPayment })).rejects.toThrow('requires_action')
    expect(confirmCardPayment).toHaveBeenCalledTimes(1)
  })

  it.each([
    { paymentIntent: { status: 'requires_payment_method' } }, { error: { type: 'card_error' } },
    { error: { type: 'invalid_request_error', code: 'payment_intent_authentication_failure' } },
  ])('is declined after %j', async (result) => {
    expect(await run({ handleNextAction: async () => result })).toBe('declined')
  })

  it.each([{ error: { type: 'api_connection_error' } }, {}])('rejects an unclear result %j', async (result) => {
    await expect(run({ handleNextAction: async () => result })).rejects.toThrow('unclear')
  })
})
