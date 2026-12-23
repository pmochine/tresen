import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Cart, Customer } from '../src/cart.ts'
import type { CheckoutState, PaymentAdapter } from '../src/checkout/checkout.ts'
import { createClient } from '../src/client.ts'
import { ok, type Result } from '../src/errors.ts'
import { bankTransfer } from '../src/payments/bacs.ts'
import { createMemoryStorage, type Session } from '../src/session.ts'
import { cartToken } from './tokens.ts'

const currency = { currency_code: 'EUR', currency_minor_unit: 2 }
const address = { firstName: 'A', lastName: 'B', address1: 'Street 1', city: 'Town', postcode: '12345', country: 'DE' }
const customer: Customer = { billing: { ...address, email: 'a@example.com' }, shipping: address }
const ref = { id: 42, key: 'wc_order_x' }
const card: PaymentAdapter = { gateway: 'card', prepare: async () => ok({ data: [{ key: 'token', value: 'pm_1' }], extensions: { shop: { a: 1 } } }) }

type Reply = Response | Promise<Response>
const json = (body: unknown, status = 200, token = 't_1') =>
  new Response(JSON.stringify(body), { status, headers: { 'Cart-Token': cartToken(token) } })
const failure = (code: string, status: number, data: object = {}) => json({ code, message: 'Server text', data: { status, ...data } }, status)

/** A small WooCommerce. Tests replace single routes. */
function shop() {
  const server = {
    version: '11.4.1' as unknown,
    quantity: 2,
    total: '1500',
    cart: {} as Record<string, unknown>,
    order: { status: 'on-hold', gateway: 'bacs', needs_payment: false, has_payment_date: false } as Record<string, unknown>,
    posts: [] as Record<string, unknown>[],
    lookups: [] as unknown[],
    routes: {} as Record<string, () => Reply>,
    body: () => ({
      items: server.quantity === 0 ? [] : [{ key: 'a', id: 7, name: 'Tea', quantity: server.quantity, totals: { ...currency, line_total: '1000', line_total_tax: '0' } }],
      coupons: [], needs_shipping: true, needs_payment: true, payment_methods: ['bacs', 'card'], errors: [],
      shipping_rates: [{ package_id: 0, shipping_rates: [{ ...currency, rate_id: 'flat', name: 'Parcel', selected: true, price: '500', taxes: '0' }] }],
      totals: {
        ...currency, total_items: '1000', total_items_tax: '0', total_discount: '0', total_discount_tax: '0',
        total_fees: '0', total_fees_tax: '0', total_shipping: '500', total_shipping_tax: '0', total_tax: '0', total_price: server.total,
      },
      ...server.cart,
    }),
    place(): Response {
      server.quantity = 0
      return json({ order_id: ref.id, order_key: ref.key, status: 'on-hold', payment_result: { payment_status: 'success' } })
    },
  }
  const fetch = (async (input: string, init: RequestInit) => {
    const { pathname } = new URL(input)
    const route = `${init.method} ${pathname}`
    if (route === 'POST /store/checkout') server.posts.push(JSON.parse(String(init.body)))
    if (route === 'POST /tresen/order') server.lookups.push(JSON.parse(String(init.body)))
    const replaced = server.routes[route]
    if (replaced) return replaced()
    switch (route) {
      case 'GET /tresen/version': return json({ woocommerce: server.version })
      case 'POST /tresen/order': return json({ id: ref.id, totals: { ...currency, total_price: '1500' }, extra: { number: 'R-42' }, ...server.order })
      case 'POST /store/checkout': return server.place()
      case 'GET /store/checkout': return json({ order_id: 0, order_key: '' })
      default: return json(server.body())
    }
  }) as typeof globalThis.fetch
  return { server, fetch }
}

const session: Session = { id: 's', token: cartToken('t_1'), revision: 'r', cartRevision: 'c0', cartItems: '[["a",2]]' }

function setup(stored: Session | null = session) {
  const { server, fetch } = shop()
  const storage = createMemoryStorage(stored)
  let id = 0
  const open = () => createClient({
    storeApi: new URL('https://wp.example/store'), verificationApi: new URL('https://wp.example/tresen'),
    fetch, session: storage, randomId: () => `id-${++id}`,
  })
  const client = open()
  const states: CheckoutState[] = []
  client.checkout.subscribe((state) => states.push(state))
  const review = async (): Promise<Cart> => {
    const cart = await client.cart.get()
    if (!cart.ok) throw new Error(cart.error.code)
    return cart.value
  }
  const submit = async (payment = bankTransfer(), reviewed?: Pick<Cart, 'revision' | 'total'>) =>
    finished(client.checkout.submit({ customer, payment, reviewed: reviewed ?? await review() }))
  const attempt = async () => (await storage.read())?.attempt
  return { ...client, open, server, storage, states, review, submit, attempt }
}

/** Lets all waiting periods of the checkout pass. */
async function finished<T>(work: Promise<T>): Promise<T> {
  let done = false
  void work.then(() => { done = true }, () => { done = true })
  for (let round = 0; round < 100 && !done; round++) await vi.advanceTimersByTimeAsync(1_000)
  return work
}

const lost = () => Promise.reject(new TypeError('offline'))

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('submit', () => {
  it('places one order and verifies it', async () => {
    const { submit, server, states, attempt, storage } = setup()
    expect(await submit()).toEqual({ ok: true, value: {
      state: 'awaiting-transfer', orderId: 42, total: { amount: 1500, currency: 'EUR', minorUnit: 2 }, extra: { number: 'R-42' },
    } })
    expect(server.posts).toEqual([{
      billing_address: expect.objectContaining({ first_name: 'A', email: 'a@example.com' }),
      shipping_address: expect.objectContaining({ first_name: 'A' }),
      expected_total: '1500', payment_method: 'bacs', payment_data: [],
    }])
    expect(server.lookups).toEqual([ref])
    expect(states).toEqual(['idle', 'preparing', 'submitting', 'verifying', 'awaiting-transfer'])
    expect(await attempt()).toBeUndefined()
    // The background refresh sees the empty cart, so the revision is new.
    expect(await storage.read()).toMatchObject({ cartItems: '[]' })
  })

  it('sends the payment data of the adapter', async () => {
    const { submit, server } = setup()
    server.order = { status: 'processing', gateway: 'card', needs_payment: false, has_payment_date: true }
    expect(await submit(card)).toMatchObject({ ok: true, value: { state: 'paid' } })
    expect(server.posts[0]).toMatchObject({ payment_method: 'card', payment_data: [{ key: 'token', value: 'pm_1' }], extensions: { shop: { a: 1 } } })
  })

  it('needs no gateway for a free order', async () => {
    const { submit, server } = setup()
    server.cart = { needs_payment: false, payment_methods: [] }
    server.order = { status: 'processing', gateway: '', needs_payment: false, has_payment_date: true }
    expect(await submit()).toMatchObject({ ok: true, value: { state: 'paid' } })
    expect(server.posts[0]).not.toHaveProperty('payment_method')
  })

  it('stores the attempt before the order leaves and blocks the cart', async () => {
    const { submit, server, attempt, cart } = setup()
    let during: unknown
    let change: Promise<Result<Cart>> | undefined
    server.routes['POST /store/checkout'] = async () => {
      during = await attempt()
      change = cart.add(9, 1)
      return lost()
    }
    expect(await submit()).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(during).toEqual({ id: expect.any(String), revision: 'c0', gateway: 'bacs' })
    expect(await change).toMatchObject({ ok: false, error: { code: 'attempt-open' } })
  })

  it('survives a listener that throws', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { checkout, review, server } = setup()
    let broken = false
    checkout.subscribe(() => { if (broken) throw new Error('display') })
    const later: CheckoutState[] = []
    checkout.subscribe((state) => later.push(state))
    broken = true
    const result = await finished(checkout.submit({ customer, payment: bankTransfer(), reviewed: await review() }))
    expect(result).toMatchObject({ ok: true, value: { state: 'awaiting-transfer' } })
    expect(server.posts).toHaveLength(1)
    expect(later.at(-1)).toBe('awaiting-transfer')
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it('ignores a second click', async () => {
    const { checkout, review, server } = setup()
    const reviewed = await review()
    const both = Promise.all([1, 2].map(() => checkout.submit({ customer, payment: bankTransfer(), reviewed })))
    const [first, second] = await finished(both)
    expect(first).toMatchObject({ ok: true })
    expect(second).toEqual({ ok: false, error: { kind: 'busy', code: 'checkout-active', delivery: 'not-sent' } })
    expect(server.posts).toHaveLength(1)
  })

  it('lets only one of two tabs order', async () => {
    const { open, review, server } = setup()
    const reviewed = await review()
    const results = await finished(Promise.all([open(), open()].map(({ checkout }) =>
      checkout.submit({ customer, payment: bankTransfer(), reviewed }))))
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    expect(server.posts).toHaveLength(1)
  })

  it('uses the data from the moment of the click', async () => {
    const { checkout, review, server } = setup()
    const input = { customer: structuredClone(customer), payment: bankTransfer(), reviewed: structuredClone(await review()) }
    const result = checkout.submit(input)
    input.customer.billing.firstName = 'Changed'
    input.reviewed.total.amount = 1 as Cart['total']['amount']
    expect(await finished(result)).toMatchObject({ ok: true })
    expect(server.posts[0]).toMatchObject({ billing_address: { first_name: 'A' }, expected_total: '1500' })
  })

  it.each([
    ['another quantity', (s) => { s.quantity = 3 }, 'cart-changed'],
    ['a higher total', (s) => { s.total = '1501' }, 'total-changed'],
    ['a lower total', (s) => { s.total = '1499' }, 'total-changed'],
    ['an empty cart', (s) => { s.quantity = 0 }, 'cart-empty'],
    ['a problem in the cart', (s) => { s.cart = { errors: [{ code: 'x', message: 'Sold out' }] } }, 'cart-has-issues'],
    ['no shipping rate', (s) => { s.cart = { shipping_rates: [] } }, 'shipping-not-selected'],
    ['no selected rate', (s) => { s.cart = { shipping_rates: [{ package_id: 0, shipping_rates: [{ ...currency, rate_id: 'f', name: 'P', selected: false, price: '0', taxes: '0' }] }] } }, 'shipping-not-selected'],
    ['a missing gateway', (s) => { s.cart = { payment_methods: ['card'] } }, 'gateway-unavailable'],
  ] satisfies [string, (server: ReturnType<typeof shop>['server']) => void, string][])(
    'orders nothing with %s', async (_name, change, code) => {
      const { submit, review, server, attempt, states } = setup()
      const reviewed = await review()
      change(server)
      expect(await submit(bankTransfer(), reviewed)).toMatchObject({ ok: false, error: { code, delivery: 'not-sent', cart: expect.anything() } })
      expect(server.posts).toHaveLength(0)
      expect(await attempt()).toBeUndefined()
      expect(states.at(-1)).toBe('error')
    },
  )

  it.each([
    ['11.3.0', 'woocommerce-too-old'], ['10.9.9', 'woocommerce-too-old'], ['11.3', 'woocommerce-too-old'],
    ['latest', 'woocommerce-version-unknown'], [undefined, 'woocommerce-version-unknown'],
  ])('orders nothing on WooCommerce %s', async (version, code) => {
    const { submit, server } = setup()
    server.version = version
    expect(await submit()).toMatchObject({ ok: false, error: { kind: 'protocol', code, delivery: 'not-sent' } })
    expect(server.posts).toHaveLength(0)
  })

  it.each(['11.3.1', '11.10', '12.0.0'])('accepts WooCommerce %s', async (version) => {
    const { submit, server } = setup()
    server.version = version
    expect(await submit()).toMatchObject({ ok: true })
  })

  it('orders nothing if the payment cannot start', async () => {
    const { submit, server, attempt } = setup()
    const broken: PaymentAdapter = { gateway: 'card', prepare: () => Promise.reject(new Error('blocked')) }
    expect(await submit(broken)).toMatchObject({ ok: false, error: { kind: 'gateway', code: 'payment-preparation-failed', delivery: 'not-sent' } })
    expect(server.posts).toHaveLength(0)
    expect(await attempt()).toBeUndefined()
  })
})

describe('failed orders', () => {
  it('allows another try after a rejection and shows the new cart', async () => {
    const { submit, server, attempt } = setup()
    server.routes['POST /store/checkout'] = () => failure('woocommerce_rest_checkout_total_mismatch', 409, { cart: { ...server.body(), totals: { ...server.body().totals, total_price: '1600' } } })
    expect(await submit()).toMatchObject({ ok: false, error: { kind: 'conflict', delivery: 'rejected', cart: { total: { amount: 1600 } } } })
    expect(await attempt()).toBeUndefined()
    delete server.routes['POST /store/checkout']
    expect(await submit()).toMatchObject({ ok: true })
  })

  it.each([
    ['another request holds the order', () => failure('woocommerce_rest_checkout_order_locked', 409)],
    ['the session changed', () => failure('woocommerce_rest_checkout_session_changed', 409)],
    ['the payment failed for an unclear reason', () => failure('woocommerce_rest_checkout_process_payment_error', 400)],
    ['the cart is suddenly empty', () => failure('woocommerce_rest_cart_empty', 400)],
    ['a plugin sends its own code', () => failure('my_plugin', 400)],
    ['the server fails with a known code', () => failure('rest_invalid_param', 500)],
    ['the server fails', () => new Response('<html>', { status: 502 })],
    ['the reply is damaged', () => new Response('{"order_id":', { status: 200 })],
    ['the reply has no key', () => json({ order_id: 42, order_key: '' })],
    ['the reply is lost', lost],
  ] satisfies [string, () => Reply][])('stays locked if %s', async (_name, reply) => {
    const { submit, server, attempt, states } = setup()
    server.routes['POST /store/checkout'] = reply
    expect(await submit()).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(await attempt()).toMatchObject({ gateway: 'bacs' })
    expect(states.at(-1)).toBe('unknown')
    expect(await submit()).toMatchObject({ ok: false, error: { kind: 'busy', code: 'attempt-open' } })
    expect(server.posts).toHaveLength(1)
  })

  it('reads the order from a reply with an error status', async () => {
    const { submit, server } = setup()
    server.order = { status: 'failed', gateway: 'card', needs_payment: true, has_payment_date: false }
    server.routes['POST /store/checkout'] = () => json({ order_id: 42, order_key: ref.key, payment_result: { payment_status: 'failure' } }, 400)
    expect(await submit(card)).toMatchObject({ ok: true, value: { state: 'failed', orderId: 42 } })
  })

  it.each(['woocommerce_product_not_enough_stock', 'woocommerce_product_out_of_stock'])('reports %s', async (code) => {
    const { submit, server, attempt } = setup()
    server.routes['POST /store/checkout'] = () => failure(code, 403)
    expect(await submit(card)).toMatchObject({ ok: false, error: { code, delivery: 'rejected' } })
    expect(await attempt()).toBeUndefined()
  })

  it('uses a late reply if the recovery already waits for it', async () => {
    const { submit, server, attempt, checkout } = setup()
    server.routes['POST /store/checkout'] = () => new Promise((resolve) => { setTimeout(() => resolve(server.place()), 40_000) })
    expect(await submit()).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: 'awaiting-transfer', orderId: 42 } })
    expect(await attempt()).toBeUndefined()
  })

  it('has nothing to recover after a late rejection', async () => {
    const { submit, server, attempt, checkout } = setup()
    server.routes['POST /store/checkout'] = () => new Promise((resolve) => {
      setTimeout(() => resolve(failure('woocommerce_rest_invalid_address', 400)), 40_000)
    })
    expect(await submit(card)).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: null })
    expect(await attempt()).toBeUndefined()
  })

  it('keeps a reply that arrives after the timeout', async () => {
    const { submit, server, attempt, checkout } = setup()
    server.routes['POST /store/checkout'] = () => new Promise((resolve) => { setTimeout(() => resolve(server.place()), 40_000) })
    expect(await submit()).toEqual({ ok: true, value: { state: 'unknown' } })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await attempt()).toMatchObject({ ref })
    expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: 'awaiting-transfer' } })
  })
})

describe('recover', () => {
  const locked = (gateway: string, known = false): Session =>
    ({ ...session, attempt: { id: 'x', revision: 'c0', gateway, ...(known ? { ref } : {}) } })

  it('has nothing to do without an attempt', async () => {
    const { checkout, states } = setup()
    expect(await checkout.recover()).toEqual({ ok: true, value: null })
    expect(states.at(-1)).toBe('idle')
  })

  it('verifies a known order', async () => {
    const { checkout, attempt, server } = setup(locked('bacs', true))
    expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: 'awaiting-transfer' } })
    expect(server.posts).toHaveLength(0)
    expect(await attempt()).toBeUndefined()
  })

  it('finds the order in the session', async () => {
    const { checkout, server } = setup(locked('card'))
    server.order = { status: 'failed', gateway: 'card', needs_payment: true, has_payment_date: false }
    server.routes['GET /store/checkout'] = () => json({ order_id: 42, order_key: ref.key })
    expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: 'failed' } })
    expect(server.lookups[0]).toEqual(ref)
  })

  it.each(['bacs', 'card'])('points to the email if only the cart is empty (%s)', async (gateway) => {
    const { checkout, server, attempt } = setup(locked(gateway))
    server.quantity = 0
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'check-email' } })
    expect(await attempt()).toBeUndefined()
  })

  it('points to the email if the session expired', async () => {
    const { checkout, server, attempt } = setup(locked('card'))
    server.routes['GET /store/checkout'] = () => json({ order_id: 0, order_key: '' }, 200, 't_2')
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'check-email' } })
    expect(await attempt()).toBeUndefined()
  })

  it.each(['bacs', ''])('unlocks an order without a possible charge that never arrived (%j)', async (gateway) => {
    const { checkout, attempt } = setup(locked(gateway))
    expect(await finished(checkout.recover())).toMatchObject({ ok: false, error: { kind: 'gateway', code: 'order-not-placed' } })
    expect(await attempt()).toBeUndefined()
  })

  it('never unlocks a card payment without proof', async () => {
    const { checkout, attempt } = setup(locked('card'))
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(await attempt()).toBeDefined()
  })

  it.each(['GET /store/checkout', 'GET /store/cart'])('stays locked if %s fails', async (route) => {
    const { checkout, server, attempt } = setup(locked('bacs'))
    server.routes[route] = lost
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(await attempt()).toBeDefined()
  })

  it.each([0, 1, 2, 3])('needs four clean checks for a missing order (failure in check %i)', async (broken) => {
    const { checkout, server, attempt } = setup(locked('bacs'))
    let check = 0
    server.routes['GET /store/checkout'] = () => check++ === broken
      ? failure('woocommerce_rest_checkout_order_locked', 409) : json({ order_id: 0, order_key: '' })
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(await attempt()).toBeDefined()
  })

  it('needs four clean checks for a payment that never started', async () => {
    const { checkout, server, attempt } = setup(locked('bacs', true))
    const pending = { id: 42, status: 'pending', gateway: 'bacs', needs_payment: true, has_payment_date: false, totals: { ...currency, total_price: '1500' }, extra: {} }
    let check = 0
    server.routes['POST /tresen/order'] = () => check++ === 0 ? json(pending) : lost()
    expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: 'pending' } })
    expect(await attempt()).toBeDefined()
  })

  it('stays locked if the open order belongs to a gateway that can charge', async () => {
    const { checkout, server, attempt } = setup(locked('bacs', true))
    server.order = { status: 'pending', gateway: 'card', needs_payment: true, has_payment_date: false }
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
    expect(await attempt()).toBeDefined()
  })

  it.each([['checkout-draft', false], ['pending', true]])('unlocks a bank transfer that stopped as %s', async (status, needsPayment) => {
    const { checkout, server, attempt } = setup(locked('bacs', true))
    server.order = { status, gateway: 'bacs', needs_payment: needsPayment, has_payment_date: false }
    expect(await finished(checkout.recover())).toMatchObject({ ok: false, error: { code: 'payment-not-started' } })
    expect(server.lookups).toHaveLength(4)
    expect(await attempt()).toBeUndefined()
  })
})

describe('verify', () => {
  const read = async (order: Record<string, unknown>, stored = session) => {
    const context = setup(stored)
    context.server.order = order
    return { ...context, result: await finished(context.checkout.verify(ref)) }
  }
  const status = (status: string, gateway: string, needsPayment = false, hasPaymentDate = false) =>
    ({ status, gateway, needs_payment: needsPayment, has_payment_date: hasPaymentDate })

  it.each([
    [status('processing', 'card', false, true), 'paid'], [status('completed', 'card', false, true), 'paid'],
    [status('processing', 'card', true), 'unknown'],
    [status('on-hold', 'bacs'), 'awaiting-transfer'], [status('on-hold', 'card'), 'pending'],
    [status('pending', 'card', true), 'pending'], [status('checkout-draft', 'card'), 'unknown'],
    [status('failed', 'card', true), 'failed'], [status('failed', 'card', true, true), 'unknown'],
    [status('cancelled', 'card'), 'cancelled'], [status('cancelled', 'card', false, true), 'unknown'],
    [status('refunded', 'card', false, true), 'refunded'], [status('trash', 'card'), 'unknown'],
  ])('reads %j as %s', async (order, state) => {
    expect((await read(order)).result).toMatchObject({ ok: true, value: { state, orderId: 42 } })
  })

  it('waits for a payment that arrives a little later', async () => {
    const { checkout, server } = setup()
    server.order = status('pending', 'card', true)
    const result = checkout.verify(ref)
    await vi.advanceTimersByTimeAsync(500)
    server.order = status('processing', 'card', false, true)
    expect(await finished(result)).toMatchObject({ ok: true, value: { state: 'paid' } })
  })

  it('does not trust an order with another gateway', async () => {
    const stored: Session = { ...session, attempt: { id: 'x', revision: 'c0', gateway: 'card', ref } }
    const { result, attempt } = await read(status('on-hold', 'bacs'), stored)
    expect(result).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
    expect(await attempt()).toBeDefined()
  })

  it('leaves the attempt of another order alone', async () => {
    const stored: Session = { ...session, attempt: { id: 'x', revision: 'c0', gateway: 'card', ref: { id: 43, key: 'k' } } }
    const { result, attempt } = await read(status('on-hold', 'bacs'), stored)
    expect(result).toMatchObject({ ok: true, value: { state: 'awaiting-transfer' } })
    expect(await attempt()).toMatchObject({ id: 'x' })
  })

  it('reports a wrong reference', async () => {
    const { checkout, server } = setup()
    server.routes['POST /tresen/order'] = () => failure('tresen_order_not_found', 404)
    expect(await finished(checkout.verify(ref))).toEqual({ ok: false, error: { kind: 'invalid-reference', code: 'order-not-found', status: 404 } })
  })

  it.each([
    ['another order', { id: 43 }], ['a broken total', { totals: {} }], ['no status', { status: undefined }],
    ['a text flag', { needs_payment: 'no' }], ['no extra fields', { extra: null }],
  ])('stays unknown with %s', async (_name, change) => {
    const { result } = await read({ ...status('on-hold', 'bacs'), ...change })
    expect(result).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
  })
})
