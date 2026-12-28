import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import plugin from '../../wp/package.json' with { type: 'json' }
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
const rate = (id: string, selected = true) => ({ ...currency, rate_id: id, name: 'Parcel', selected, price: '500', taxes: '0' })
const card: PaymentAdapter = { gateway: 'card', prepare: async () => ok({ data: [{ key: 'token', value: 'pm_1' }], extensions: { shop: { a: 1 } } }) }

type Reply = Response | Promise<Response>
const json = (body: unknown, status = 200, token = 't_1') =>
  new Response(JSON.stringify(body), { status, headers: { 'Cart-Token': cartToken(token) } })
const failure = (code: string, status: number, data: object = {}) => json({ code, message: 'Server text', data: { status, ...data } }, status)

/** A small WooCommerce. Tests replace single routes. */
function shop() {
  const server = {
    version: '11.4.1' as unknown,
    protocol: 1 as unknown,
    quantity: 2,
    total: '1500',
    cart: {} as Record<string, unknown>,
    order: { status: 'on-hold', gateway: 'bacs', needs_payment: false, has_payment_date: false } as Record<string, unknown>,
    posts: [] as Record<string, unknown>[],
    lookups: [] as unknown[],
    /** What the attempt registry of the plugin answers. */
    known: { state: 'closed', order: null } as { state: string; order: { id: number; key: string } | null },
    gatewayCalls: [] as string[],
    routes: {} as Record<string, () => Reply>,
    body: () => ({
      items: server.quantity === 0 ? [] : [{
        key: 'a', id: 7, name: 'Tea', sku: '', images: [], quantity: server.quantity,
        prices: { ...currency, price: '1000' },
        totals: { ...currency, line_subtotal: '1000', line_subtotal_tax: '0', line_total: '1000', line_total_tax: '0' },
      }],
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
      server.known = { state: 'finished', order: ref }
      return json({ order_id: ref.id, order_key: ref.key, status: 'on-hold', payment_result: { payment_status: 'success' } })
    },
  }
  const fetch = (async (input: string, init: RequestInit) => {
    const { pathname } = new URL(input)
    const route = `${init.method} ${pathname}`
    if (route === 'POST /store/checkout') server.posts.push(JSON.parse(String(init.body)))
    if (route === 'POST /tresen/order') server.lookups.push(JSON.parse(String(init.body)))
    if (route.startsWith('POST /tresen/order/')) server.gatewayCalls.push(route.slice('POST /tresen/order/'.length))
    const replaced = server.routes[route]
    if (replaced) return replaced()
    switch (route) {
      case 'GET /tresen/version': return json({ woocommerce: server.version, protocol: server.protocol, plugin: plugin.version })
      case 'POST /tresen/attempt': return json(server.known)
      case 'POST /tresen/order/confirm':
      case 'POST /tresen/order/cancel':
      case 'POST /tresen/order': return json({ id: ref.id, totals: { ...currency, total_price: '1500' }, extra: { number: 'R-42' }, ...server.order })
      case 'POST /store/checkout': return server.place()
      default: return json(server.body())
    }
  }) as typeof globalThis.fetch
  return { server, fetch }
}

const session: Session = {
  id: 's', token: cartToken('t_1'), revision: 'r', cartRevision: 'c0', cartContents: '{"items":[["a",2]],"coupons":[]}',
}

function setup(stored: Session | null = session, weakIds = false) {
  const { server, fetch } = shop()
  const storage = createMemoryStorage(stored)
  let id = 0
  const open = () => createClient({
    storeApi: new URL('https://wp.example/store'), verificationApi: new URL('https://wp.example/tresen'),
    fetch, session: storage, randomId: () => (weakIds ? `id-${++id}` : `id-${String(++id).padStart(32, '0')}`),
  })
  const client = open()
  const states: CheckoutState[] = []
  client.checkout.subscribe((state) => states.push(state))
  const review = async (): Promise<Cart> => {
    const cart = await client.cart.get()
    if (!cart.ok) throw new Error(cart.error.code)
    return cart.value
  }
  const submit = async (payment = bankTransfer(), reviewed?: Pick<Cart, 'revision' | 'total' | 'rates'>) =>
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

const lost = (): Promise<Response> => Promise.reject(new TypeError('offline'))

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('submit', () => {
  it('places one order and verifies it', async () => {
    const { submit, server, states, storage } = setup()
    expect(await submit()).toEqual({ ok: true, value: {
      state: 'awaiting-transfer', orderId: 42, total: { amount: 1500, currency: 'EUR', minorUnit: 2 }, extra: { number: 'R-42' },
    } })
    expect(server.posts).toEqual([{
      billing_address: expect.objectContaining({ first_name: 'A', email: 'a@example.com' }),
      shipping_address: expect.objectContaining({ first_name: 'A' }),
      expected_total: '1500', payment_method: 'bacs', payment_data: [],
      tresen_attempt: expect.any(String),
    }])
    expect(server.lookups).toEqual([ref])
    expect(states).toEqual(['idle', 'preparing', 'submitting', 'verifying', 'awaiting-transfer'])
    // The cart became an order, so the next one starts with a new session.
    expect(await storage.read()).toBeNull()
  })

  it.each(['same cart', 'coupon change', 'total change'] as const)('checks the destination quote against the full customer (%s)', async (change) => {
    const { cart, open, server, submit } = setup()
    const reviewed = await cart.destination({ country: address.country, postcode: address.postcode })
    if (!reviewed.ok) throw new Error(reviewed.error.code)
    if (change === 'coupon change') {
      server.cart = { coupons: [{ code: 'spring' }] }
      expect(await open().cart.applyCoupon('spring')).toMatchObject({ ok: true })
    }
    if (change === 'total change') server.total = '1700'

    const result = await submit(bankTransfer(), reviewed.value)
    if (change === 'same cart') {
      expect(result).toMatchObject({ ok: true, value: { state: 'awaiting-transfer' } })
      expect(server.posts).toMatchObject([{
        billing_address: { address_1: address.address1, city: address.city, email: customer.billing.email },
        shipping_address: { address_1: address.address1, city: address.city },
      }])
    } else {
      expect(result).toMatchObject({ ok: false, error: {
        code: change === 'coupon change' ? 'cart-changed' : 'total-changed', delivery: 'not-sent',
      } })
      expect(server.posts).toHaveLength(0)
    }
  })

  it('sends the payment data of the adapter', async () => {
    const { submit, server } = setup()
    server.order = { status: 'processing', gateway: 'card', needs_payment: false, has_payment_date: true }
    expect(await submit(card)).toMatchObject({ ok: true, value: { state: 'paid' } })
    expect(server.posts[0]).toMatchObject({ payment_method: 'card', payment_data: [{ key: 'token', value: 'pm_1' }], extensions: { shop: { a: 1 } } })
  })

  it.each([[true, false], [false, true]])('asks again if the order needs a payment %s, then %s at the same total', async (before, after) => {
    const { submit, server, attempt } = setup()
    server.cart = { needs_payment: before }
    server.order = { status: 'processing', gateway: '', needs_payment: false, has_payment_date: true }
    server.routes['POST /store/cart/update-customer'] = () => {
      const reply = json(server.body())
      server.cart = { needs_payment: after }
      return reply
    }
    expect(await submit()).toMatchObject({ ok: false, error: { kind: 'conflict', code: 'cart-changed', delivery: 'not-sent', cart: { needsPayment: after } } })
    expect(server.posts).toEqual([])
    expect(await attempt()).toBeUndefined()
  })

  it('refuses a review without rates and sends nothing', async () => {
    const { checkout, review, server, attempt } = setup()
    const { revision, total } = await review()
    for (const rates of [undefined, null, {}]) {
      const reviewed = { revision, total, rates } as unknown as Cart
      expect(await finished(checkout.submit({ customer, payment: bankTransfer(), reviewed }))).toEqual({
        ok: false, error: { kind: 'validation', code: 'reviewed-rates-missing', delivery: 'not-sent' },
      })
    }
    expect(server.posts).toEqual([])
    expect(await attempt()).toBeUndefined()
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
    server.known = { state: 'started', order: null }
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
    input.customer.billing = new Proxy(input.customer.billing, {})
    input.customer.shipping = new Proxy(input.customer.shipping, {})
    Object.assign(input.customer.billing, { company: 'Company', address2: 'Suite', state: 'BE', phone: '' })
    Object.defineProperty(input.customer.billing, 'other', { enumerable: true, get() { throw new Error('Unknown field') } })
    const result = checkout.submit(input)
    input.customer.billing.firstName = 'Changed'
    input.reviewed.total.amount = 1 as Cart['total']['amount']
    Object.assign(input.reviewed.rates[0]!, { id: 'changed' })
    expect(await finished(result)).toMatchObject({ ok: true })
    expect(server.posts[0]).toMatchObject({
      billing_address: { first_name: 'A', company: 'Company', address_2: 'Suite', state: 'BE', phone: '' }, expected_total: '1500',
    })
  })

  it.each([
    ['another quantity', (s) => { s.quantity = 3 }, 'cart-changed'],
    ['a higher total', (s) => { s.total = '1501' }, 'total-changed'],
    ['a lower total', (s) => { s.total = '1499' }, 'total-changed'],
    ['an empty cart', (s) => { s.quantity = 0 }, 'cart-empty'],
    ['a problem in the cart', (s) => { s.cart = { errors: [{ code: 'x', message: 'Sold out' }] } }, 'cart-has-issues'],
    ['no shipping rate', (s) => { s.cart = { shipping_rates: [] } }, 'shipping-not-selected'],
    ['a parcel without a rate', (s) => { s.cart = { shipping_rates: [...s.body().shipping_rates, { package_id: 1, shipping_rates: [] }] } }, 'shipping-not-selected'],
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
    ['another currency', '"currency_code":"EUR"', '"currency_code":"CHF"'],
    ['other decimals', '"currency_minor_unit":2', '"currency_minor_unit":0'],
  ])('orders nothing if the same number has %s', async (_name, before, after) => {
    const { submit, review, server, attempt } = setup()
    const reviewed = await review()
    server.cart = JSON.parse(JSON.stringify(server.body()).replaceAll(before, after)) as Record<string, unknown>
    const prepare = vi.fn(card.prepare)
    const result = await submit({ ...card, prepare }, reviewed)
    expect(result).toMatchObject({ ok: false, error: { kind: 'conflict', code: 'total-changed', delivery: 'not-sent', cart: { total: { amount: 1500 } } } })
    expect(prepare).not.toHaveBeenCalled()
    expect(server.posts).toHaveLength(0)
    expect(await attempt()).toBeUndefined()
  })

  const pickup = [{ package_id: 0, shipping_rates: [rate('flat', false), rate('pickup')] }]

  it('asks again if another tab chose another rate with the same price', async () => {
    const { submit, review, server, attempt } = setup()
    const reviewed = await review()
    server.cart = { shipping_rates: pickup }
    const prepare = vi.fn(card.prepare)
    const result = await submit({ ...card, prepare }, reviewed)
    expect(result).toMatchObject({ ok: false, error: { kind: 'conflict', code: 'cart-changed', delivery: 'not-sent', cart: { revision: reviewed.revision, total: reviewed.total } } })
    expect(prepare).not.toHaveBeenCalled()
    expect(server.posts).toHaveLength(0)
    expect(await attempt()).toBeUndefined()
    // The customer confirms the new rate.
    expect(await submit(bankTransfer(), result.ok ? undefined : result.error.cart)).toMatchObject({ ok: true })
  })

  it('compares the rate of every parcel but not their order', async () => {
    const parcels = (...rates: [string | number, string][]) => ({ shipping_rates: rates.map(([id, chosen]) => ({ package_id: id, shipping_rates: ['a', 'b'].map((name) => rate(name, name === chosen)) })) })
    const { submit, review, server } = setup()
    server.cart = parcels([0, 'a'], [1, 'b'])
    const reviewed = await review()
    server.cart = parcels([0, 'b'], [1, 'a'])
    expect(await submit(bankTransfer(), reviewed)).toMatchObject({ ok: false, error: { code: 'cart-changed' } })
    server.cart = parcels(['1', 'b'], ['0', 'a'])
    expect(await submit(bankTransfer(), reviewed)).toMatchObject({ ok: true })
  })

  it.each([
    ['the rate', (s) => { s.cart = { shipping_rates: pickup } }, 'cart-changed'],
    ['the total', (s) => { s.total = '1400' }, 'total-changed'],
    ['the connection', (s) => { s.routes['GET /store/cart'] = lost }, 'network'],
  ] satisfies [string, (server: ReturnType<typeof shop>['server']) => void, string][])(
    'sends nothing if %s changed during the preparation of the payment', async (_name, change, code) => {
      const { submit, review, server, attempt, cart } = setup()
      const reviewed = await review()
      const prepare = async () => { change(server); return ok({ data: [] }) }
      expect(await submit({ ...card, prepare }, reviewed)).toMatchObject({ ok: false, error: { code, delivery: 'not-sent' } })
      expect(server.posts).toHaveLength(0)
      expect(await attempt()).toBeUndefined()
      expect(await cart.add(7, 1)).toMatchObject({ ok: true })
    },
  )

  it('reads the cart again only after the other tabs are locked out', async () => {
    const { submit, review, open, server } = setup()
    const reviewed = await review()
    let other: Promise<Result<Cart>> | undefined
    server.routes['GET /store/cart'] = () => { other ??= open().cart.shipping(0, 'pickup'); return json(server.body()) }
    expect(await submit(bankTransfer(), reviewed)).toMatchObject({ ok: true })
    expect(await other).toMatchObject({ ok: false, error: { code: 'attempt-open', delivery: 'not-sent' } })
  })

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

  it('orders nothing with an ID that others can guess', async () => {
    const { submit, server, attempt } = setup(session, true)
    expect(await submit()).toMatchObject({ ok: false, error: { code: 'invalid-random-id', delivery: 'not-sent' } })
    expect(server.posts).toHaveLength(0)
    expect(await attempt()).toBeUndefined()
  })

  it.each([
    [undefined, 'plugin-too-old'], [null, 'plugin-too-old'], [true, 'plugin-too-old'],
    ['1', 'plugin-too-old'], [1.5, 'plugin-too-old'], [0, 'plugin-too-old'], [2, 'plugin-too-new'],
  ])('orders nothing with plugin protocol %s', async (protocol, code) => {
    const { submit, server } = setup()
    server.protocol = protocol
    expect(await submit()).toMatchObject({ ok: false, error: { kind: 'protocol', code, delivery: 'not-sent' } })
    expect(server.posts).toHaveLength(0)
  })

  it('orders nothing if WooCommerce is missing', async () => {
    const { submit, server } = setup()
    server.routes['GET /tresen/version'] = () => failure('tresen_woocommerce_missing', 503)
    expect(await submit()).toMatchObject({ ok: false, error: { kind: 'protocol', code: 'woocommerce-missing', delivery: 'not-sent' } })
    expect(server.posts).toHaveLength(0)
  })

  it('never sends the order with the cart of another session', async () => {
    const { checkout, review, server, storage } = setup()
    const reviewed = await review()
    const { compareAndSet } = storage
    storage.compareAndSet = async (previous, next) => {
      const written = await compareAndSet(previous, next)
      // Another tab replaces the session right after the reservation.
      if (next?.attempt) await compareAndSet(next, { ...session, id: 'other' })
      return written
    }
    expect(await finished(checkout.submit({ customer, payment: bankTransfer(), reviewed }))).toMatchObject({
      ok: false, error: { code: 'session-replaced', delivery: 'not-sent' },
    })
    expect(server.posts).toHaveLength(0)
    expect((await storage.read())?.id).toBe('other')
  })

  it('orders nothing if the payment cannot start', async () => {
    const { submit, server, attempt } = setup()
    const broken: PaymentAdapter = { gateway: 'card', prepare: () => Promise.reject(new Error('blocked')) }
    expect(await submit(broken)).toMatchObject({ ok: false, error: { kind: 'gateway', code: 'payment-preparation-failed', delivery: 'not-sent' } })
    expect(server.posts).toHaveLength(0)
    expect(await attempt()).toBeUndefined()
  })

  it('lets the cart continue after two minutes and ignores a late preparation', async () => {
    const { checkout, review, server, attempt, cart } = setup()
    let prepared!: (result: Awaited<ReturnType<PaymentAdapter['prepare']>>) => void
    const prepare = vi.fn(() => new Promise<Awaited<ReturnType<PaymentAdapter['prepare']>>>((resolve) => { prepared = resolve }))
    const order = checkout.submit({ customer, reviewed: await review(), payment: { ...card, prepare } })
    const done = vi.fn()
    void order.then(done)
    await vi.advanceTimersByTimeAsync(0)
    expect(prepare).toHaveBeenCalledOnce()
    const change = cart.add(7, 1)
    await vi.advanceTimersByTimeAsync(119_999)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalledWith({ ok: false, error: {
      kind: 'gateway', code: 'payment-preparation-failed', delivery: 'not-sent',
    } })
    expect(await change).toMatchObject({ ok: true })
    prepared(ok({ data: [] }))
    await vi.advanceTimersByTimeAsync(0)
    expect(server.posts).toHaveLength(0)
    expect(await attempt()).toBeUndefined()
  })
})

describe('failed orders', () => {
  const rejected = { state: 'finished', order: null }

  it('allows another try after a rejection and shows the new cart', async () => {
    const { submit, server, attempt } = setup()
    server.known = rejected
    server.routes['POST /store/checkout'] = () => failure('woocommerce_rest_checkout_total_mismatch', 409, { cart: { ...server.body(), totals: { ...server.body().totals, total_price: '1600' } } })
    expect(await submit()).toMatchObject({ ok: false, error: { kind: 'conflict', delivery: 'rejected', cart: { total: { amount: 1600 } } } })
    expect(await attempt()).toBeUndefined()
    delete server.routes['POST /store/checkout']
    expect(await submit()).toMatchObject({ ok: true })
  })

  it.each([
    ['a known code', () => failure('woocommerce_product_not_enough_stock', 403), 'woocommerce_product_not_enough_stock'],
    ['the code of a plugin', () => failure('my_plugin', 400), 'my_plugin'],
    ['a server error', () => new Response('<html>', { status: 502 }), 'http-502'],
    ['a lost reply', lost, 'network'],
  ] satisfies [string, () => Reply, string][])('opens the cart if the registry proves that no order exists after %s', async (_name, reply, code) => {
    const { submit, server, attempt } = setup()
    server.known = rejected
    server.routes['POST /store/checkout'] = reply
    expect(await submit(card)).toMatchObject({ ok: false, error: { code, delivery: 'rejected' } })
    expect(await attempt()).toBeUndefined()
  })

  it('opens the cart if the request never arrived', async () => {
    const { submit, server, attempt } = setup()
    server.routes['POST /store/checkout'] = lost
    expect(await submit(card)).toMatchObject({ ok: false, error: { kind: 'transport', code: 'network', delivery: 'not-sent' } })
    expect(await attempt()).toBeUndefined()
  })

  it.each([
    ['the request still runs', { state: 'started', order: null }],
    ['the registry sends an unknown state', { state: 'maybe', order: null }],
    ['the registry sends a damaged order', { state: 'finished', order: { id: 42 } }],
  ])('stays locked if %s', async (_name, known) => {
    const { submit, server, attempt, states } = setup()
    server.known = known as typeof server.known
    server.routes['POST /store/checkout'] = lost
    expect(await submit()).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(await attempt()).toMatchObject({ gateway: 'bacs' })
    expect(states.at(-1)).toBe('unknown')
    expect(await submit()).toMatchObject({ ok: false, error: { kind: 'busy', code: 'attempt-open' } })
    expect(server.posts).toHaveLength(1)
  })

  it('stays locked if the registry does not answer', async () => {
    const { submit, server, attempt } = setup()
    server.routes['POST /store/checkout'] = lost
    server.routes['POST /tresen/attempt'] = lost
    expect(await submit()).toEqual({ ok: true, value: { state: 'unknown' } })
    expect(await attempt()).toBeDefined()
  })

  it.each([
    ['is lost', lost], ['is damaged', () => new Response('{"order_id":', { status: 200 })], ['has no key', () => json({ order_id: 42, order_key: '' })],
  ] satisfies [string, () => Reply][])('finds the order if the reply %s', async (_name, reply) => {
    const { submit, server, storage } = setup()
    server.routes['POST /store/checkout'] = () => { server.place(); return reply() }
    expect(await submit()).toMatchObject({ ok: true, value: { state: 'awaiting-transfer', orderId: 42 } })
    expect(await storage.read()).toBeNull()
  })

  it('finds the first order if a successful reply carries the token of another cart', async () => {
    const { submit, server, storage } = setup()
    const ask = vi.fn(() => json(server.known))
    server.routes['POST /tresen/attempt'] = ask
    server.routes['POST /store/checkout'] = () => {
      server.place()
      return json({ order_id: 99, order_key: 'wc_order_other', payment_result: { payment_status: 'success' } }, 200, 't_2')
    }
    expect(await submit()).toMatchObject({ ok: true, value: { state: 'awaiting-transfer', orderId: 42 } })
    expect(server.posts).toHaveLength(1)
    expect(ask).toHaveBeenCalledOnce()
    expect(server.lookups).toEqual([ref])
    expect(await storage.read()).toBeNull()
  })

  it('reports why the gateway refused an order without a failed payment', async () => {
    const { submit, server, attempt } = setup()
    server.order = { status: 'cancelled', gateway: 'card', needs_payment: false, has_payment_date: false }
    server.known = { state: 'finished', order: ref }
    server.routes['POST /store/checkout'] = () => failure('woocommerce_rest_checkout_process_payment_error', 400)
    expect(await submit(card)).toMatchObject({ ok: true, value: { state: 'cancelled', orderId: 42, serverMessage: 'Server text' } })
    expect(await attempt()).toBeUndefined()
  })

  it('reports why the bank declined the card', async () => {
    const { submit, server, attempt } = setup()
    server.order = { status: 'failed', gateway: 'card', needs_payment: true, has_payment_date: false }
    server.known = { state: 'finished', order: ref }
    server.routes['POST /store/checkout'] = () => failure('woocommerce_rest_checkout_process_payment_error', 400)
    expect(await submit(card)).toMatchObject({ ok: true, value: { state: 'failed', orderId: 42, serverMessage: 'Server text' } })
    expect(await attempt()).toBeUndefined()
  })

  it('ends an open payment after an error', async () => {
    const { submit, server, attempt } = setup()
    server.order = { status: 'pending', gateway: 'card', needs_payment: true, has_payment_date: false }
    server.known = { state: 'finished', order: ref }
    server.routes['POST /store/checkout'] = () => failure('woocommerce_rest_checkout_process_payment_error', 400)
    server.routes['POST /tresen/order/cancel'] = () => {
      server.order = { ...server.order, status: 'cancelled', needs_payment: false }
      return json({ id: 42, totals: { ...currency, total_price: '1500' }, extra: {}, ...server.order })
    }
    expect(await submit(card)).toMatchObject({ ok: true, value: { state: 'cancelled' } })
    expect(server.gatewayCalls).toEqual(['cancel'])
    expect(await attempt()).toBeUndefined()
  })

  it('keeps the order of a reply that arrives after the timeout', async () => {
    const { submit, server, attempt, checkout } = setup()
    server.known = { state: 'started', order: null }
    server.routes['POST /store/checkout'] = () => new Promise((resolve) => { setTimeout(() => resolve(server.place()), 50_000) })
    expect(await submit()).toEqual({ ok: true, value: { state: 'unknown' } })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await attempt()).toMatchObject({ ref })
    expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: 'awaiting-transfer' } })
  })
})

describe('3D Secure', () => {
  const waiting = { status: 'pending', gateway: 'card', needs_payment: true, has_payment_date: false }
  const paid = { status: 'processing', gateway: 'card', needs_payment: false, has_payment_date: true }
  const secured = (run: () => Promise<'completed' | 'declined'>): PaymentAdapter => ({ ...card, interpret: () => ({ kind: 'challenge', run }) })
  const answer = (order: object) => json({ id: 42, totals: { ...currency, total_price: '1500' }, extra: {}, ...order })

  function secure() {
    const context = setup()
    const { server } = context
    server.order = waiting
    server.routes['POST /tresen/order/confirm'] = () => answer(server.order = paid)
    server.routes['POST /tresen/order/cancel'] = () => answer(server.order = { ...waiting, status: 'cancelled', needs_payment: false })
    return context
  }

  it('stores the order before the dialog and confirms the payment after it', async () => {
    const { submit, states, attempt, storage, server } = secure()
    let during: unknown
    expect(await submit(secured(async () => { during = await attempt(); return 'completed' }))).toMatchObject({ ok: true, value: { state: 'paid' } })
    expect(during).toMatchObject({ ref })
    expect(states).toEqual(['idle', 'preparing', 'submitting', 'challenging', 'verifying', 'paid'])
    expect(server.gatewayCalls).toEqual(['confirm'])
    expect(await storage.read()).toBeNull()
  })

  it('keeps the cart locked while the customer pays on another website', async () => {
    const { submit, attempt, server } = secure()
    const url = 'https://pay.example/42'
    expect(await submit({ ...card, interpret: () => ({ kind: 'redirect', url }) })).toEqual({ ok: true, value: { state: 'redirect', orderId: 42, url } })
    expect(await attempt()).toMatchObject({ ref })
    expect(server.gatewayCalls).toEqual([])
  })

  it('keeps a cancelled order locked until the provider confirms', async () => {
    const { checkout, server, attempt } = setup({ ...session, attempt: { id: 'x', revision: 'c0', gateway: 'ppcp-gateway', ref } })
    server.order = { ...waiting, gateway: 'ppcp-gateway', status: 'cancelled', needs_payment: false }
    server.routes['POST /tresen/order/confirm'] = () => failure('tresen_payment_unclear', 503)
    expect(await finished(checkout.recover())).toMatchObject({ value: { state: 'unknown' } })
    expect(await attempt()).toMatchObject({ ref })
    server.routes['POST /tresen/order/confirm'] = () => answer({ ...paid, gateway: 'ppcp-gateway' })
    expect(await finished(checkout.recover())).toMatchObject({ value: { state: 'paid' } })
    expect(await attempt()).toBeUndefined()
  })

  it('asks again if the merchant cancels the order while a payment starts', async () => {
    const { checkout, server, attempt } = setup({ ...session, attempt: { id: 'x', revision: 'c0', gateway: 'ppcp-gateway', ref } })
    server.order = { ...waiting, gateway: 'ppcp-gateway' }
    let questions = 0
    server.routes['POST /tresen/order/confirm'] = () => ++questions === 1
      ? answer(server.order = { ...waiting, gateway: 'ppcp-gateway', status: 'cancelled', needs_payment: false })
      : failure('tresen_payment_unclear', 503)
    expect(await finished(checkout.recover())).toMatchObject({ value: { state: 'unknown' } })
    expect(await attempt()).toMatchObject({ ref })
  })

  it('asks the provider before it believes in a failed payment', async () => {
    const { submit, storage, server } = secure()
    server.order = { ...waiting, status: 'failed' }
    expect(await submit(card)).toMatchObject({ ok: true, value: { state: 'paid' } })
    expect(server.gatewayCalls).toEqual(['confirm'])
    expect(await storage.read()).toBeNull()
  })

  it('stays locked if nobody can say whether a failed payment took money', async () => {
    const { submit, attempt, server } = secure()
    server.order = { ...waiting, status: 'failed' }
    server.routes['POST /tresen/order/confirm'] = () => failure('tresen_payment_unclear', 503)
    expect(await submit(card)).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
    expect(await attempt()).toMatchObject({ ref })
  })

  it('asks again if another request holds the payment', async () => {
    const { submit, server } = secure()
    let question = 0
    server.routes['POST /tresen/order/confirm'] = () =>
      question++ === 0 ? failure('tresen_payment_unclear', 503) : answer(server.order = paid)
    expect(await submit(card)).toMatchObject({ ok: true, value: { state: 'paid' } })
    expect(server.gatewayCalls).toEqual(['confirm', 'confirm'])
  })

  it('confirms the payment on a page without the session', async () => {
    const { checkout, storage } = secure()
    expect(await finished(checkout.verify(ref))).toMatchObject({ ok: true, value: { state: 'paid' } })
    expect(await storage.read()).not.toBeNull()
  })

  it('lets the customer stop a failed order with an unclear payment', async () => {
    const { submit, server, checkout, attempt } = secure()
    server.order = { ...waiting, status: 'failed' }
    server.routes['POST /tresen/order/confirm'] = () => failure('tresen_payment_unclear', 503)
    expect(await submit(card)).toMatchObject({ value: { state: 'unknown' } })
    expect(await finished(checkout.cancel())).toMatchObject({ ok: true, value: { state: 'cancelled' } })
    expect(await attempt()).toBeUndefined()
  })

  it('ends the session if the shop must capture the payment', async () => {
    const { submit, storage, server } = secure()
    server.order = { ...waiting, status: 'on-hold', needs_payment: false }
    expect(await submit(card)).toMatchObject({ ok: true, value: { state: 'on-hold' } })
    expect(await storage.read()).toBeNull()
  })

  it('ends the payment if the customer declines', async () => {
    const { submit, attempt, server } = secure()
    expect(await submit(secured(async () => 'declined'))).toMatchObject({ ok: true, value: { state: 'cancelled' } })
    expect(server.gatewayCalls).toEqual(['cancel'])
    expect(await attempt()).toBeUndefined()
  })

  it('asks the server if the dialog fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { submit, server } = secure()
    expect(await submit(secured(() => Promise.reject(new Error('offline'))))).toMatchObject({ ok: true, value: { state: 'paid' } })
    expect(server.gatewayCalls).toEqual(['confirm'])
    log.mockRestore()
  })

  it('stays locked until the customer stops an open payment', async () => {
    const { submit, attempt, server, checkout } = secure()
    server.routes['POST /tresen/order/confirm'] = () => answer(waiting)
    expect(await submit(secured(async () => 'completed'))).toMatchObject({ ok: true, value: { state: 'pending' } })
    expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: 'pending' } })
    expect(await attempt()).toMatchObject({ ref })
    expect(server.gatewayCalls).not.toContain('cancel')
    expect(await finished(checkout.cancel())).toMatchObject({ ok: true, value: { state: 'cancelled' } })
    expect(await attempt()).toBeUndefined()
  })

  it('stays locked if the provider does not end the payment', async () => {
    const { submit, attempt, server, checkout } = secure()
    server.routes['POST /tresen/order/confirm'] = server.routes['POST /tresen/order/cancel'] = () => answer(waiting)
    await submit(secured(async () => 'completed'))
    expect(await finished(checkout.cancel())).toMatchObject({ ok: true, value: { state: 'pending' } })
    expect(await attempt()).toBeDefined()
  })
})

describe('recover', () => {
  const locked = (gateway: string, known = false): Session =>
    ({ ...session, attempt: { id: 'x', revision: 'c0', gateway, ...(known ? { ref } : {}) } })

  it('has nothing to do without an attempt', async () => {
    const { checkout, states } = setup()
    expect(await checkout.recover()).toEqual({ ok: true, value: null })
    expect(await checkout.cancel()).toEqual({ ok: true, value: null })
    expect(states.at(-1)).toBe('idle')
  })

  it.each(['recover', 'cancel'] as const)('opens the cart on %s once the provider clears the trashed order', async (action) => {
    const { checkout, server, attempt, cart } = setup(locked('card', true))
    server.order = { status: 'cancelled', gateway: 'card', needs_payment: false, has_payment_date: false }
    server.routes['POST /tresen/order'] = () => failure('tresen_payment_unclear', 503)
    expect(await finished(checkout[action]())).toMatchObject({ ok: true, value: { state: 'unknown' } })
    expect(await attempt()).toBeDefined()
    expect(await cart.add(7, 1)).toMatchObject({ ok: false, error: { code: 'attempt-open' } })
    delete server.routes['POST /tresen/order']
    expect(await finished(checkout[action]())).toMatchObject({ ok: true, value: { state: 'cancelled' } })
    expect(await attempt()).toBeUndefined()
    expect(await cart.add(7, 1)).toMatchObject({ ok: true })
  })

  it.each(['stripe', 'ppcp-gateway'].flatMap((gateway) => ['bacs', ''].flatMap((now) => ['failed', 'cancelled'].map((status) => [gateway, now, status] as const))))(
    'stays locked if the order of a %s payment now names "%s" and is %s', async (gateway, now, status) => {
      const { checkout, server, attempt } = setup(locked(gateway, true))
      server.order = { status, gateway: now, needs_payment: status === 'failed', has_payment_date: false }
      for (const action of ['recover', 'cancel'] as const) {
        expect(await finished(checkout[action]())).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
        expect(await attempt()).toMatchObject({ ref })
      }
      // The merchant names the first gateway again, so its provider can answer.
      server.order = { ...server.order, gateway }
      expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: status } })
      expect(server.gatewayCalls).toEqual(['confirm'])
      expect(await attempt()).toBeUndefined()
    },
  )

  it.each([['recover', 'confirm', 'pending'], ['cancel', 'cancel', 'pending'], ['recover', 'confirm', 'failed']] as const)(
    'stays locked on %s if the answer to %s names another gateway than the %s order before', async (action, question, status) => {
      const { checkout, server, attempt } = setup(locked('stripe', true))
      server.order = { status, gateway: 'stripe', needs_payment: true, has_payment_date: false }
      server.routes[`POST /tresen/order/${question}`] = () => {
        server.order = { status: 'cancelled', gateway: 'bacs', needs_payment: false, has_payment_date: false }
        return json({ id: 42, totals: { ...currency, total_price: '1500' }, extra: {}, ...server.order })
      }
      expect(await finished(checkout[action]())).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
      expect(server.gatewayCalls).toEqual([question])
      expect(await attempt()).toMatchObject({ ref })
    },
  )

  it.each([['stripe', 'refunded'], ['', 'failed'], ['', 'cancelled'], ['bacs', 'failed'], ['bacs', 'cancelled']])(
    'ends a checkout with the gateway "%s" if the order names another one and is %s', async (gateway, status) => {
      const { checkout, server, attempt } = setup(locked(gateway, true))
      server.order = { status, gateway: gateway === '' ? 'bacs' : '', needs_payment: false, has_payment_date: false }
      expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: status } })
      expect(await attempt()).toBeUndefined()
    },
  )

  it('verifies a known order', async () => {
    const { checkout, storage, server } = setup(locked('bacs', true))
    expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: 'awaiting-transfer' } })
    expect(server.posts).toHaveLength(0)
    expect(await storage.read()).toBeNull()
  })

  it('finds the order in the registry', async () => {
    const { checkout, server } = setup(locked('card'))
    server.order = { status: 'failed', gateway: 'card', needs_payment: true, has_payment_date: false }
    server.known = { state: 'started', order: ref }
    expect(await finished(checkout.recover())).toMatchObject({ ok: true, value: { state: 'failed' } })
    expect(server.lookups[0]).toEqual(ref)
  })

  it.each([['card', 'closed', 'not-sent'], ['bacs', 'closed', 'not-sent'], ['card', 'finished', 'rejected']])(
    'opens the cart of a %s checkout that is %s without an order', async (gateway, state, delivery) => {
      const { checkout, server, attempt } = setup(locked(gateway))
      server.known = { state, order: null }
      expect(await finished(checkout.recover())).toEqual({ ok: false, error: { kind: 'transport', code: 'order-not-placed', delivery } })
      expect(await attempt()).toBeUndefined()
    },
  )

  it.each([['missing', 'check-email'], ['mixed', 'unknown']])('handles a registered order that is %s', async (answers, state) => {
    const { checkout, server, attempt } = setup(locked('card'))
    let question = 0
    server.routes['POST /tresen/attempt'] = () =>
      answers === 'mixed' && question++ < 2 ? lost() : json({ state: 'missing', order: null })
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state } })
    expect((await attempt()) === undefined).toBe(state === 'check-email')
  })

  it('does not believe a single answer that the order is gone', async () => {
    const { checkout, server, attempt } = setup(locked('card', true))
    let question = 0
    server.routes['POST /tresen/order'] = () => question++ === 0 ? failure('tresen_order_not_found', 404) : lost()
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
    expect(await attempt()).toBeDefined()
  })

  it('points to the email if the shop deleted the order', async () => {
    const { checkout, server, attempt } = setup(locked('card', true))
    server.routes['POST /tresen/order'] = () => failure('tresen_order_not_found', 404)
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'check-email' } })
    expect(await attempt()).toBeUndefined()
  })

  it.each([
    ['wrong', { state: 'finished', order: { id: 42, key: 'wc_order_right' } }], ['slow', { state: 'started', order: null }],
  ])('stays locked if the order exists and the reference is %s', async (_name, known) => {
    const { checkout, server, attempt } = setup(locked('card', true))
    server.routes['POST /tresen/order'] = () => failure('tresen_order_not_found', 404)
    server.known = known
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
    expect((await attempt())?.ref).toEqual(known.order ?? ref)
  })

  it('stays locked if a free order appears instead of a bank transfer', async () => {
    const { checkout, server, attempt } = setup(locked('bacs', true))
    server.order = { status: 'pending', gateway: '', needs_payment: true, has_payment_date: false }
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
    expect(await attempt()).toBeDefined()
  })

  it.each([0, 1, 2])('asks to end the payment although %i answers get lost', async (losses) => {
    const { checkout, server } = setup(locked('card', true))
    server.order = { status: 'pending', gateway: 'card', needs_payment: true, has_payment_date: false }
    let question = 0
    const answer = () => question++ < losses ? lost() : json({ id: 42, totals: { ...currency, total_price: '1500' }, extra: {}, ...server.order })
    server.routes['POST /tresen/order'] = answer
    server.routes['POST /tresen/order/cancel'] = answer
    await finished(checkout.cancel())
    expect(server.gatewayCalls).toContain('cancel')
  })

  it('stays locked if the plugin is missing', async () => {
    const { checkout, server, attempt } = setup(locked('card', true))
    server.routes['POST /tresen/order'] = () => failure('rest_no_route', 404)
    expect(await finished(checkout.recover())).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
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
    [status('processing', 'card', true), 'unknown'], [status('processing', 'cod'), 'unknown'],
    [status('on-hold', 'bacs'), 'awaiting-transfer'], [status('on-hold', 'card'), 'on-hold'],
    [status('on-hold', 'bacs', false, true), 'on-hold'],
    [status('pending', 'card', true), 'pending'], [status('checkout-draft', 'card'), 'unknown'],
    [status('failed', 'card', true), 'failed'], [status('failed', 'card', true, true), 'unknown'],
    [status('cancelled', 'card'), 'cancelled'], [status('cancelled', 'card', false, true), 'unknown'],
    [status('refunded', 'card', false, true), 'refunded'], [status('trash', 'card'), 'unknown'], [status('trash', 'card', false, true), 'unknown'],
    [status('shipped', 'card', false, true), 'paid'], [status('shipped', 'card', true, true), 'unknown'],
    [status('shipped', 'card', false, false), 'unknown'], [status('shipped', 'card', true, false), 'unknown'],
    [status('checkout-draft', 'card', false, true), 'unknown'],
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

  describe('while the open attempt does not know its order', () => {
    const stored: Session = { ...session, attempt: { id: 'x', revision: 'c0', gateway: 'card' } }
    const look = async (known: () => Reply) => {
      const { checkout, server, attempt } = setup(stored)
      server.order = status('on-hold', 'bacs')
      server.routes['POST /tresen/attempt'] = known
      return { result: await finished(checkout.verify(ref)), attempt: await attempt() }
    }

    it('asks for no transfer if it is this order', async () => {
      const { result, attempt } = await look(() => json({ state: 'finished', order: ref }))
      expect(result).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
      expect(attempt).toEqual({ ...stored.attempt, ref })
    })

    it('asks for no transfer if the registry does not answer', async () => {
      const { result, attempt } = await look(lost)
      expect(result).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
      expect(attempt).toEqual(stored.attempt)
    })

    it('asks for no transfer if the registry cannot read the order', async () => {
      const { result, attempt } = await look(() => json({ state: 'missing', order: null }))
      expect(result).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
      expect(attempt).toEqual(stored.attempt)
    })

    it('asks for no transfer if nobody can read the session', async () => {
      const { checkout, server, storage } = setup(stored)
      server.order = status('on-hold', 'bacs')
      storage.read = async () => { throw new Error('blocked') }
      expect(await finished(checkout.verify(ref))).toEqual({ ok: true, value: { state: 'unknown', orderId: 42 } })
    })

    it('shows the order if the attempt never placed one', async () => {
      const { result } = await look(() => json({ state: 'closed', order: null }))
      expect(result).toMatchObject({ ok: true, value: { state: 'awaiting-transfer' } })
    })

    it('shows another order as usual', async () => {
      const { result, attempt } = await look(() => json({ state: 'finished', order: { id: 43, key: 'k' } }))
      expect(result).toMatchObject({ ok: true, value: { state: 'awaiting-transfer' } })
      expect(attempt).toEqual(stored.attempt)
    })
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
