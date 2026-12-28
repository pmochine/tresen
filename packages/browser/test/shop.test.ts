import type { Cart, CheckoutInput, CheckoutState, Client, Outcome, Result, Session, TresenError } from '@tresen/core'
import { describe, expect, it, vi } from 'vitest'
import { createOrderMemory } from '../src/order-ref.ts'
import { createShop, createStore, INITIAL_STATE } from '../src/shop.ts'
import { createBrowserStorage } from '../src/storage.ts'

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
  const shop = createStore({ client, orders, storage: { read: async () => page.session, compareAndSet: async () => true } })
  return { page, api, checkout, orders, shop, report: (next: CheckoutState) => report(next) }
}

const order = () => ({
  customer: { billing: { email: 'a@example.com' }, shipping: {} }, payment: { gateway: 'bacs' },
  reviewed: { revision: 'c', total: { amount: 1500, currency: 'EUR', minorUnit: 2 } },
}) as unknown as CheckoutInput

describe('shop', () => {
  it('has no cart on the server and refuses to act there', async () => {
    const shop = createStore(null)
    expect(shop.get().cart.cart).toBeNull()
    await expect(shop.cart.add(1, 1)).rejects.toThrow('only in the browser')
  })

  it('starts no session and sends nothing for a new visitor', async () => {
    const { shop, api } = setup(null)
    await shop.sync()
    expect(api.get).not.toHaveBeenCalled()
  })

  it('shows the lock of another tab and does not read the cart meanwhile', async () => {
    const { shop, page, api } = setup({ ...stored, attempt: { id: 'a', revision: 'c', gateway: 'stripe' } })
    await shop.sync()
    expect(shop.get().checkout.open).toBe(true)
    expect(api.get).not.toHaveBeenCalled()
    page.session = stored
    await shop.sync()
    expect(shop.get().checkout.open).toBe(false)
    expect(shop.get().cart.cart?.revision).toBe('server')
  })

  it('empties the cart after the session ended', async () => {
    const { shop, page } = setup()
    await shop.sync()
    page.session = null
    await shop.sync()
    expect(shop.get().cart.cart).toBeNull()
  })

  it('locks this tab from the click until the order ended', async () => {
    const { shop, checkout, report } = setup()
    let answer: (result: Result<Outcome>) => void = () => {}
    checkout.submit.mockImplementationOnce(() => {
      report('preparing')
      return new Promise((resolve) => { answer = resolve })
    })
    const result = shop.checkout.submit(order())
    expect(shop.get().checkout).toMatchObject({ state: 'preparing', open: true })
    // The customer looks at another window and comes back. The session does not know the order yet.
    await shop.sync()
    expect(shop.get().checkout.open).toBe(true)
    report('error')
    answer(bad('total-changed'))
    await result
    expect(shop.get().checkout.open).toBe(false)
  })

  it('stays locked if the order of another tab refuses this one', async () => {
    const { shop, checkout, report } = setup({ ...stored, attempt: { id: 'a', revision: 'c', gateway: 'stripe' } })
    await shop.sync()
    checkout.submit.mockImplementationOnce(async () => {
      report('preparing')
      report('error')
      return bad('attempt-open')
    })
    const seen: boolean[] = []
    shop.subscribe(() => { seen.push(shop.get().checkout.open) })
    await shop.checkout.submit(order())
    expect(seen).not.toContain(false)
    expect(shop.get().checkout.open).toBe(true)
  })

  it('takes the cart of a conflict and reports the error until the next success', async () => {
    const { shop, api } = setup()
    api.add.mockResolvedValueOnce(bad('sold-out', { cart: cart('conflict') }))
    await shop.cart.add(1, 1)
    expect(shop.get().cart.cart?.revision).toBe('conflict')
    expect(shop.get().cart.error?.code).toBe('sold-out')
    await shop.cart.add(1, 1)
    expect(shop.get().cart.error).toBeNull()
    expect(shop.get().cart.pending).toBe(false)
  })

  it('reads the cart again if nobody knows whether a change arrived', async () => {
    const { shop, api } = setup()
    api.add.mockResolvedValueOnce(bad('network', { kind: 'transport', delivery: 'unknown' }))
    await shop.cart.add(1, 1)
    expect(shop.get().cart).toMatchObject({ cart: { revision: 'server' }, error: { code: 'network' }, pending: false })
    api.add.mockResolvedValueOnce(bad('invalid-product', { delivery: 'not-sent' }))
    await shop.cart.add(1, 1)
    expect(api.get).toHaveBeenCalledOnce()
  })

  it('keeps the failure of an order if recover() finds nothing open', async () => {
    const { shop, checkout } = setup()
    checkout.submit.mockResolvedValueOnce(bad('http-500'))
    await shop.checkout.submit(order())
    await shop.checkout.recover()
    expect(shop.get().checkout.error?.code).toBe('http-500')
    checkout.submit.mockResolvedValueOnce(good({ state: 'failed' } as Outcome))
    await shop.checkout.submit(order())
    await shop.checkout.recover()
    expect(shop.get().checkout).toMatchObject({ outcome: { state: 'failed' }, error: null })
    // An order that was placed is on its own page and not a problem of the next checkout.
    checkout.submit.mockResolvedValueOnce(good({ state: 'awaiting-transfer' } as Outcome))
    await shop.checkout.submit(order())
    await shop.checkout.recover()
    expect(shop.get().checkout).toMatchObject({ outcome: null, error: null })
  })

  it('keeps the result of the first click when a second one is refused', async () => {
    const { shop, checkout } = setup()
    await shop.checkout.submit(order())
    checkout.submit.mockResolvedValueOnce(bad('checkout-active'))
    await shop.checkout.submit(order())
    expect(shop.get().checkout.outcome).toEqual({ state: 'unknown' })
    expect(shop.get().checkout.error).toBeNull()
  })

  it('passes the form to core submit at the moment of the click', async () => {
    const { shop, checkout } = setup()
    const input = order()
    const result = shop.checkout.submit(input)
    expect(checkout.submit).toHaveBeenCalledExactlyOnceWith(input)
    expect(checkout.submit.mock.calls[0]?.[0]).toBe(input)
    await result
  })

  it('remembers an order of another tab before the checkout ends it', async () => {
    const { shop, orders } = setup({ ...stored, attempt: { id: 'a', revision: 'c', gateway: 'stripe', ref: { id: 9, key: 'other' } } })
    await shop.checkout.recover()
    expect(orders.remember).toHaveBeenCalledWith({ id: 9, key: 'other' })
  })

  it('follows the state of the checkout', () => {
    const { shop, report } = setup()
    report('challenging')
    expect(shop.get().checkout.state).toBe('challenging')
  })

  it('recovers an open checkout without a tab reference', async () => {
    const { shop, orders, checkout } = setup({ ...stored, attempt: { id: 'a', revision: 'c', gateway: 'ppcp-gateway' } })
    orders.read.mockReturnValue(null)
    checkout.recover.mockResolvedValueOnce(good({ state: 'unknown' }))
    expect(await shop.order.load()).toEqual(good({ state: 'unknown' }))
    expect(shop.get().order.outcome).toEqual({ state: 'unknown' })
    expect(shop.get().checkout.open).toBe(true)
    expect(checkout.verify).not.toHaveBeenCalled()
  })

  it('keeps a return for another order separate from the open checkout', async () => {
    const ref = { id: 9, key: 'other' }
    const { shop, checkout } = setup({ ...stored, attempt: { id: 'a', revision: 'c', gateway: 'ppcp-gateway', ref } })
    await shop.order.load()
    expect(checkout.verify).toHaveBeenCalledWith({ id: 7, key: 'k' })
    expect(checkout.recover).not.toHaveBeenCalled()
    expect(shop.get().checkout.open).toBe(true)
  })

  it('shows the new order and not an earlier one if the storage is full', async () => {
    const area = () => {
      const entries = new Map<string, string>()
      return {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => { entries.set(key, value) },
        removeItem: (key: string) => { entries.delete(key) },
      }
    }
    const [tab, shared] = [area(), area()]
    const orders = createOrderMemory(() => tab)
    orders.remember({ id: 7, key: 'earlier' })
    const locks = { request: async (_name: string, task: () => unknown) => task() } as unknown as LockManager
    const storage = createBrowserStorage({ ...shared, setItem: (key, value) => {
      if (value.includes('"ref"')) throw new Error('full')
      shared.setItem(key, value)
    } }, locks, orders.remember)
    const session = { ...stored, attempt: { id: 'a', revision: 'c', gateway: 'bacs' } }
    const { checkout } = setup()
    // Core goes on without the saved reference and ends the session after the check.
    checkout.submit.mockImplementationOnce(async () => {
      await storage.compareAndSet(null, session)
      const next = { ...session, revision: '2', attempt: { ...session.attempt, ref: { id: 8, key: 'new' } } }
      await storage.compareAndSet(session, next).catch(() => undefined)
      await storage.compareAndSet(session, null)
      return good({ state: 'check-email' })
    })
    const shop = createStore({ client: { cart: {}, checkout } as unknown as Client, orders, storage })
    await shop.checkout.submit(order())
    await shop.order.load()
    expect(checkout.verify).toHaveBeenCalledExactlyOnceWith({ id: 8, key: 'new' })
  })

  it('asks for the remembered order only', async () => {
    const { shop, orders, checkout } = setup()
    await shop.order.load()
    expect(checkout.verify).toHaveBeenCalledWith({ id: 7, key: 'k' })
    expect(shop.get().order.outcome).toEqual({ state: 'check-email' })
    orders.read.mockReturnValueOnce(null)
    expect(await shop.order.load()).toBeNull()
  })

  it('asks once if two callers load the order at the same time', async () => {
    const { shop, checkout } = setup()
    const [first, second] = await Promise.all([shop.order.load(), shop.order.load()])
    expect(second).toBe(first)
    expect(checkout.verify).toHaveBeenCalledOnce()
    await shop.order.load()
    expect(checkout.verify).toHaveBeenCalledTimes(2)
  })

  it('needs a full address and does nothing on the server', () => {
    expect(() => createShop({ backend: 'wp.example' })).toThrow('full address')
    const shop = createShop({ backend: 'https://wp.example' })
    expect(shop.get()).toBe(INITIAL_STATE)
    expect(() => shop.start()()).not.toThrow()
  })

  it('tells a listener the state at once, after each change and never after it stopped', async () => {
    const { shop } = setup()
    const seen: (string | undefined)[] = []
    const stop = shop.subscribe(({ cart }) => { seen.push(cart.cart?.revision) })
    expect(seen).toEqual([undefined])
    await shop.cart.add(1, 1)
    expect(seen.at(-1)).toBe('added')
    stop()
    const count = seen.length
    await shop.cart.add(1, 1)
    expect(seen).toHaveLength(count)
  })

  it('keeps the parts that did not change', async () => {
    const { shop } = setup()
    const { checkout, order } = shop.get()
    await shop.cart.add(1, 1)
    expect(shop.get().checkout).toBe(checkout)
    expect(shop.get().order).toBe(order)
  })

  it('finishes the order even if the page has a mistake', async () => {
    const { shop } = setup()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    shop.subscribe(() => { throw new Error('mistake') })
    expect(await shop.checkout.submit(order())).toEqual(good({ state: 'unknown' }))
    expect(shop.get().checkout.outcome).toEqual({ state: 'unknown' })
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})
