import type { Cart, CheckoutInput, CheckoutState, Client, Outcome, Result, Session, TresenError } from '@tresen/core'
import { describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { createState } from '../src/runtime/state.ts'

const cart = (revision: string) => ({ revision, items: [] }) as unknown as Cart
const good = <T>(value: T): Result<T> => ({ ok: true, value })
const bad = (code: string, extra: Partial<TresenError> = {}): Result<never> => ({ ok: false, error: { kind: 'conflict', code, ...extra } })
const stored: Session = { id: 's', token: 't', revision: '1', cartRevision: 'c' }

function setup(session: Session | null = stored) {
  const page = { session }
  const api = { get: vi.fn(async (): Promise<Result<Cart>> => good(cart('server'))), add: vi.fn(async (): Promise<Result<Cart>> => good(cart('added'))) }
  let report: (state: CheckoutState) => void = () => {}
  const checkout = {
    submit: vi.fn(async (_input: CheckoutInput): Promise<Result<Outcome>> => good({ state: 'unknown' })),
    recover: vi.fn(async (): Promise<Result<Outcome | null>> => good(null)),
    verify: vi.fn(async (): Promise<Result<Outcome>> => good({ state: 'check-email' })),
    subscribe: (listener: typeof report) => { report = listener; return () => {} },
  }
  const orders = { read: vi.fn(() => ({ id: 7, key: 'k' }) as { id: number; key: string } | null), remember: vi.fn() }
  const client = { cart: api, checkout } as unknown as Client
  const state = createState({ client, orders, storage: { read: async () => page.session, compareAndSet: async () => true } })
  return { page, api, checkout, orders, state, report: (next: CheckoutState) => report(next) }
}

const order = () => ({
  customer: { billing: { email: 'a@example.com' }, shipping: {} }, payment: { gateway: 'bacs' },
  reviewed: { revision: 'c', total: { amount: 1500, currency: 'EUR', minorUnit: 2 } },
}) as unknown as CheckoutInput

describe('state', () => {
  it('has no cart on the server and refuses to act there', async () => {
    const state = createState(null)
    expect(state.cart.cart.value).toBeNull()
    await expect(state.cart.add(1, 1)).rejects.toThrow('only in the browser')
  })

  it('starts no session and sends nothing for a new visitor', async () => {
    const { state, api } = setup(null)
    await state.sync()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('shows the lock of another tab and does not read the cart meanwhile', async () => {
    const { state, page, api } = setup({ ...stored, attempt: { id: 'a', revision: 'c', gateway: 'stripe' } })
    await state.sync()
    expect(state.checkout.open.value).toBe(true)
    expect(api.get).not.toHaveBeenCalled()
    page.session = stored
    await state.sync()
    expect(state.checkout.open.value).toBe(false)
    expect(state.cart.cart.value?.revision).toBe('server')
  })

  it('empties the cart after the session ended', async () => {
    const { state, page } = setup()
    await state.sync()
    page.session = null
    await state.sync()
    expect(state.cart.cart.value).toBeNull()
  })

  it('takes the cart of a conflict and reports the error until the next success', async () => {
    const { state, api } = setup()
    api.add.mockResolvedValueOnce(bad('sold-out', { cart: cart('conflict') }))
    await state.cart.add(1, 1)
    expect(state.cart.cart.value?.revision).toBe('conflict')
    expect(state.cart.error.value?.code).toBe('sold-out')
    await state.cart.add(1, 1)
    expect(state.cart.error.value).toBeNull()
    expect(state.cart.pending.value).toBe(false)
  })

  it('keeps the result of the first click when a second one is refused', async () => {
    const { state, checkout } = setup()
    await state.checkout.submit(order())
    checkout.submit.mockResolvedValueOnce(bad('checkout-active'))
    await state.checkout.submit(order())
    expect(state.checkout.outcome.value).toEqual({ state: 'unknown' })
    expect(state.checkout.error.value).toBeNull()
  })

  it('orders with the data from the moment of the click', async () => {
    const { state, checkout } = setup()
    const input = reactive(order())
    const result = state.checkout.submit(input)
    input.reviewed.total.amount = 1501 as Cart['total']['amount']
    input.customer.billing.email = 'b@example.com'
    await result
    const [sent] = checkout.submit.mock.calls[0]!
    expect(sent).toEqual(order())
    expect(structuredClone(sent.customer)).toEqual(order().customer)
  })

  it('remembers an order of another tab before the checkout ends it', async () => {
    const { state, orders } = setup({ ...stored, attempt: { id: 'a', revision: 'c', gateway: 'stripe', ref: { id: 9, key: 'other' } } })
    await state.checkout.recover()
    expect(orders.remember).toHaveBeenCalledWith({ id: 9, key: 'other' })
  })

  it('follows the state of the checkout', () => {
    const { state, report } = setup()
    report('challenging')
    expect(state.checkout.state.value).toBe('challenging')
  })

  it('recovers an open checkout without a tab reference', async () => {
    const { state, orders, checkout } = setup({ ...stored, attempt: { id: 'a', revision: 'c', gateway: 'ppcp-gateway' } })
    orders.read.mockReturnValue(null)
    checkout.recover.mockResolvedValueOnce(good({ state: 'unknown' }))
    expect(await state.order.load()).toEqual(good({ state: 'unknown' }))
    expect(state.order.outcome.value).toEqual({ state: 'unknown' })
    expect(state.checkout.open.value).toBe(true)
    expect(checkout.verify).not.toHaveBeenCalled()
  })

  it('keeps a return for another order separate from the open checkout', async () => {
    const ref = { id: 9, key: 'other' }
    const { state, checkout } = setup({ ...stored, attempt: { id: 'a', revision: 'c', gateway: 'ppcp-gateway', ref } })
    await state.order.load()
    expect(checkout.verify).toHaveBeenCalledWith({ id: 7, key: 'k' })
    expect(checkout.recover).not.toHaveBeenCalled()
    expect(state.checkout.open.value).toBe(true)
  })

  it('asks for the remembered order only', async () => {
    const { state, orders, checkout } = setup()
    await state.order.load()
    expect(checkout.verify).toHaveBeenCalledWith({ id: 7, key: 'k' })
    expect(state.order.outcome.value).toEqual({ state: 'check-email' })
    orders.read.mockReturnValueOnce(null)
    expect(await state.order.load()).toBeNull()
  })
})
