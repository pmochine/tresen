import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Cart, CartApi, Customer } from '../src/cart.ts'
import { parseContents } from '../src/cart-contents.ts'
import { createClient } from '../src/client.ts'
import type { Result } from '../src/errors.ts'
import { createMemoryStorage, type Session, type SessionStorage } from '../src/session.ts'
import { cartToken } from './tokens.ts'

const currency = { currency_code: 'EUR', currency_minor_unit: 2 }

function cartBody(items: Record<string, number> = {}, overrides: Record<string, unknown> = {}) {
  return {
    items: Object.entries(items).map(([key, quantity]) => ({
      key, id: 7, name: 'Tea', sku: 'tea', images: [{ thumbnail: 'thumb.png', src: 'large.png' }], quantity,
      prices: { ...currency, price: '595' },
      totals: { ...currency, line_subtotal: '1100', line_subtotal_tax: '209', line_total: '1000', line_total_tax: '190' },
    })),
    coupons: [{ code: 'spring' }],
    shipping_rates: [{ package_id: 0, shipping_rates: [
      { ...currency, rate_id: 'flat_rate:1', name: 'Parcel', selected: true, price: '500', taxes: '95' },
    ] }],
    needs_shipping: true, needs_payment: true, payment_methods: ['bacs'], errors: [],
    totals: {
      ...currency, total_items: '1000', total_items_tax: '190', total_discount: '100', total_discount_tax: '19',
      total_fees: '-50', total_fees_tax: '-9', total_shipping: '500', total_shipping_tax: '95',
      total_tax: '257', total_price: '1607',
    },
    ...overrides,
  }
}

interface Call { method: string; path: string; body: unknown; token: string | null }
type Handler = (call: Call) => Response | Promise<Response>
const json = (body: unknown, status = 200, token?: string) =>
  new Response(JSON.stringify(body), { status, headers: token ? { 'Cart-Token': token } : {} })

const session: Session = {
  id: 's', token: cartToken('t_1'), revision: 'r', cartRevision: 'c0',
  cartContents: '{"items":[["a",2]],"coupons":["spring"]}',
}

function setup(handlers: Handler[], stored: Session | null = session, storage: SessionStorage = createMemoryStorage(stored), prefix = 'id') {
  const calls: Call[] = []
  let id = 0
  const fetch = (async (input: string, init: RequestInit) => {
    const call = {
      method: init.method ?? 'GET', path: new URL(input).pathname, token: new Headers(init.headers).get('Cart-Token'),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    }
    calls.push(call)
    const handler = handlers[calls.length - 1]
    if (!handler) throw new Error('unexpected request')
    return handler(call)
  }) as typeof globalThis.fetch
  const { cart } = createClient({ storeApi: new URL('https://shop.example'), verificationApi: new URL('https://shop.example/tresen/v1'), fetch, session: storage, randomId: () => `${prefix}-${++id}` })
  return { cart, calls, storage }
}

afterEach(() => { vi.useRealTimers() })

function value(result: Result<Cart>): Cart {
  if (!result.ok) throw new Error(result.error.code)
  return result.value
}

const eur = (amount: number) => ({ amount, currency: 'EUR', minorUnit: 2 })

describe('parseContents', () => {
  it('returns a complete summary with net amounts and tax', () => {
    expect(parseContents(cartBody({ a: 2 }))).toEqual({ ok: true, value: {
      items: [{ key: 'a', productId: 7, name: 'Tea', sku: 'tea', image: 'thumb.png', quantity: 2, price: eur(595),
        subtotal: { net: eur(1100), tax: eur(209) }, total: { net: eur(1000), tax: eur(190) } }],
      coupons: ['spring'],
      packages: [0],
      rates: [{ packageId: 0, id: 'flat_rate:1', name: 'Parcel', selected: true, cost: { net: eur(500), tax: eur(95) } }],
      needsShipping: true, needsPayment: true, gateways: ['bacs'], issues: [],
      subtotal: { net: eur(1000), tax: eur(190) }, discount: { net: eur(100), tax: eur(19) },
      fees: { net: eur(-50), tax: eur(-9) }, shipping: { net: eur(500), tax: eur(95) },
      tax: eur(257), total: eur(1607),
    } })
  })

  it.each([
    [[], null],
    [[{ thumbnail: '', src: 'large.png' }], 'large.png'],
    [[{ src: '<image>' }, { thumbnail: 'other.png' }], '<image>'],
  ])('reads an empty SKU and picks the first image as plain text (%j)', (images, image) => {
    const [item] = cartBody({ a: 2 }).items
    expect(parseContents(cartBody({}, { items: [{ ...item, sku: '', images }] })))
      .toMatchObject({ ok: true, value: { items: [{ sku: '', image }] } })
  })

  it('separates unknown shipping from free shipping', () => {
    const totals = cartBody().totals
    expect(parseContents(cartBody({}, { totals: { ...totals, total_shipping: null, total_shipping_tax: null } })))
      .toMatchObject({ ok: true, value: { shipping: null } })
    expect(parseContents(cartBody({}, { totals: { ...totals, total_shipping: '0', total_shipping_tax: '0' } })))
      .toMatchObject({ ok: true, value: { shipping: { net: { amount: 0 } } } })
  })

  it('accepts what plugins can add', () => {
    const { totals, shipping_rates: [shipment] } = cartBody()
    expect(parseContents(cartBody({ a: 1 }, {
      totals: { ...totals, total_items: '-5', total_discount: '-5', total_tax: '-5' },
      shipping_rates: [{ ...shipment, package_id: 'fresh' }],
      errors: [{ code: 7, message: 'Sold out' }],
    }))).toMatchObject({ ok: true, value: {
      tax: { amount: -5 }, rates: [{ packageId: 'fresh' }], issues: [{ code: '7', serverMessage: 'Sold out' }],
    } })
  })

  it('accepts a negative line, for example a discount from a plugin', () => {
    const [line] = cartBody({ a: 1 }).items
    expect(parseContents(cartBody({}, { items: [{ ...line, totals: { ...line!.totals, line_total: '-5' } }] })))
      .toMatchObject({ ok: true, value: { items: [{ total: { net: { amount: -5 } } }] } })
  })

  it('accepts a shipping rate without an ID', () => {
    const [shipment] = cartBody().shipping_rates
    expect(parseContents(cartBody({}, { shipping_rates: [{ ...shipment, shipping_rates: [{ ...shipment!.shipping_rates[0], rate_id: '' }] }] })))
      .toMatchObject({ ok: true, value: { rates: [{ id: '' }] } })
  })

  it('skips an item whose product no longer exists', () => {
    const body = cartBody({ a: 1 })
    expect(parseContents({ ...body, items: [[], ...body.items] })).toMatchObject({ ok: true, value: { items: [{ key: 'a' }] } })
  })

  const item = cartBody({ a: 1 }).items[0]!
  it.each([
    ['no object', null],
    ['no items', cartBody({}, { items: undefined })],
    ['a zero quantity', cartBody({}, { items: [{ ...item, quantity: 0 }] })],
    ['a text quantity', cartBody({}, { items: [{ ...item, quantity: '1' }] })],
    ['a mixed currency', cartBody({}, { items: [{ ...item, totals: { ...item.totals, currency_code: 'CHF' } }] })],
    ['a mixed precision', cartBody({}, { items: [{ ...item, totals: { ...item.totals, currency_minor_unit: 0 } }] })],
    ['a missing SKU', cartBody({}, { items: [{ ...item, sku: undefined }] })],
    ['a missing images array', cartBody({}, { items: [{ ...item, images: undefined }] })],
    ['a non-text image', cartBody({}, { items: [{ ...item, images: [{ src: 2 }] }] })],
    ['a missing line subtotal', cartBody({}, { items: [{ ...item, totals: { ...item.totals, line_subtotal: undefined } }] })],
    ['a malformed subtotal tax', cartBody({}, { items: [{ ...item, totals: { ...item.totals, line_subtotal_tax: '0.5' } }] })],
    ['an unsafe unit price', cartBody({}, { items: [{ ...item, prices: { ...item.prices, price: '9007199254740992' } }] })],
    ['a differently denominated unit price', cartBody({}, { items: [{ ...item, prices: { ...item.prices, currency_code: 'CHF' } }] })],
    ['a unit price with different precision', cartBody({}, { items: [{ ...item, prices: { ...item.prices, currency_minor_unit: 0 } }] })],
    ['a missing total', cartBody({}, { totals: { ...cartBody().totals, total_price: undefined } })],
    ['a negative total', cartBody({}, { totals: { ...cartBody().totals, total_price: '-1' } })],
    ['a missing shipping total', cartBody({}, { totals: { ...cartBody().totals, total_shipping: undefined } })],
    ['a gateway without a name', cartBody({}, { payment_methods: [''] })],
  ])('rejects %s', (_name, body) => {
    expect(parseContents(body)).toMatchObject({ ok: false, error: { kind: 'protocol' } })
  })
})

const customer: Customer = {
  billing: { firstName: 'A', lastName: 'B', address1: 'Street 1', city: 'Town', postcode: '12345', country: 'DE', email: 'a@example.com' },
  shipping: { firstName: 'C', lastName: 'D', address1: 'Street 2', address2: 'Door', company: 'E', city: 'Town', postcode: '12345', country: 'DE', state: 'BE', phone: '1' },
}

describe('requests', () => {
  it.each([
    ['add-item', (c) => c.add(7, 2), { id: 7, quantity: 2 }],
    ['select-shipping-rate', (c) => c.shipping(0, 'flat_rate:1'), { package_id: 0, rate_id: 'flat_rate:1' }],
    ['apply-coupon', (c) => c.applyCoupon('spring'), { code: 'spring' }],
    ['remove-coupon', (c) => c.removeCoupon('spring'), { code: 'spring' }],
    ['update-customer', (c) => c.customer(customer), {
      billing_address: { first_name: 'A', last_name: 'B', company: '', address_1: 'Street 1', address_2: '', city: 'Town', state: '', postcode: '12345', country: 'DE', phone: '', email: 'a@example.com' },
      shipping_address: { first_name: 'C', last_name: 'D', company: 'E', address_1: 'Street 2', address_2: 'Door', city: 'Town', state: 'BE', postcode: '12345', country: 'DE', phone: '1' },
    }],
  ] satisfies [string, (cart: ReturnType<typeof setup>['cart']) => Promise<Result<Cart>>, unknown][])(
    'sends %s', async (path, run, body) => {
      const { cart, calls } = setup([() => json(cartBody({ a: 2 }), 201)])
      expect(await run(cart)).toMatchObject({ ok: true })
      expect(calls).toMatchObject([{ method: 'POST', path: `/cart/${path}`, body }])
    },
  )

  it.each([
    { country: 'DE' },
    { country: 'DE', postcode: '12345' },
    { country: 'DE', postcode: '12345', city: 'Town', state: 'BE' },
  ])('sends only the destination fields supplied (%j)', async (address) => {
    const { cart, calls } = setup([() => json(cartBody({ a: 2 }))])
    expect(value(await cart.destination(address)).revision).toBe('c0')
    expect(calls).toMatchObject([{ method: 'POST', path: '/cart/update-customer' }])
    expect(calls[0]?.body).toEqual({ billing_address: address, shipping_address: address })
  })

  it.each([
    [(c) => c.add(0, 1), 'invalid-product'], [(c) => c.add(1.5, 1), 'invalid-product'],
    [(c) => c.add(1, 0), 'invalid-quantity'], [(c) => c.add(1, Number.NaN), 'invalid-quantity'],
    [(c) => c.update({ key: 'a', quantity: 0, previous: 2 }), 'invalid-quantity'],
  ] satisfies [(cart: ReturnType<typeof setup>['cart']) => Promise<Result<Cart>>, string][])(
    'rejects bad input %#', async (run, code) => {
      const { cart, calls } = setup([])
      expect(await run(cart)).toEqual({ ok: false, error: { kind: 'validation', code, delivery: 'not-sent' } })
      expect(calls).toHaveLength(0)
    },
  )
})

describe('reads', () => {
  it('shares one request between equal reads', async () => {
    const { cart, calls } = setup([() => json(cartBody({ a: 2 })), () => json(cartBody({ a: 2 }))])
    const [first, second] = await Promise.all([cart.get(), cart.get()])
    expect(first).toBe(second)
    expect(calls).toHaveLength(1)
    await cart.get()
    expect(calls).toHaveLength(2)
  })

  it('does not reuse a read from before a change', async () => {
    const { cart } = setup([() => json(cartBody({ a: 2 })), () => json(cartBody({ a: 3 })), () => json(cartBody({ a: 3 }))])
    const [, , after] = await Promise.all([cart.get(), cart.add(7, 1), cart.get()])
    expect(value(after).items[0]?.quantity).toBe(3)
  })
})

describe('revision', () => {
  it('stays the same while the contents stay the same', async () => {
    const { cart, storage } = setup([() => json(cartBody({ a: 2 })), () => json(cartBody({ a: 2 }))])
    expect(value(await cart.get()).revision).toBe('c0')
    expect(value(await cart.get()).revision).toBe('c0')
    expect(await storage.read()).toEqual(session)
  })

  it('ignores the order of items and coupons', async () => {
    const { cart } = setup([() => json(cartBody({ b: 1, a: 2 }, { coupons: [{ code: 'spring' }, { code: 'extra' }] }))],
      { ...session, cartContents: '{"items":[["a",2],["b",1]],"coupons":["extra","spring"]}' })
    expect(value(await cart.get()).revision).toBe('c0')
  })

  it('changes when another client changed the items', async () => {
    const { cart } = setup([() => json(cartBody({ a: 5 }))])
    expect(value(await cart.get()).revision).not.toBe('c0')
  })

  it.each([
    (cart: CartApi) => cart.add(7, 1),
    (cart: CartApi) => cart.applyCoupon('extra'),
    (cart: CartApi) => cart.removeCoupon('spring'),
  ])('changes before a mutation, even if its fate stays unknown (%#)', async (change) => {
    let during: Session | null = null
    const { cart, storage } = setup([async () => { during = await storage.read(); throw new TypeError('offline') }])
    expect(await change(cart)).toMatchObject({ ok: false, error: { kind: 'transport', delivery: 'unknown' } })
    expect(during).not.toMatchObject({ cartRevision: 'c0' })
  })

  it('stays unknown and keeps the new revision if a change times out', async () => {
    vi.useFakeTimers()
    const { cart, storage } = setup([() => new Promise<Response>(() => {})])
    const adding = cart.add(7, 1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await adding).toMatchObject({ ok: false, error: { kind: 'transport', code: 'timeout', delivery: 'unknown' } })
    expect(await storage.read()).not.toMatchObject({ cartRevision: 'c0' })
  })

  it.each(['update', 'remove'] as const)('changes before an %s leaves', async (kind) => {
    let during: Session | null = null
    const { cart, storage } = setup([() => json(cartBody({ a: 2 })), async () => {
      during = await storage.read()
      return json(cartBody({ a: 2 }))
    }])
    await (kind === 'update' ? cart.update({ key: 'a', quantity: 4, previous: 2 }) : cart.remove({ key: 'a', previous: 2 }))
    expect(during).not.toMatchObject({ cartRevision: 'c0' })
  })

  it('keeps the first revision of a new session', async () => {
    const { cart, storage } = setup([async () => json(cartBody({ a: 2 }), 200, cartToken('t_1'))], null)
    const { revision } = value(await cart.get())
    // The IDs are the session ID, the storage revision and the cart revision.
    expect(revision).toBe('id-3')
    expect(await storage.read()).toMatchObject({ cartRevision: revision })
  })

  it('sees the changes of a second tab', async () => {
    const storage = createMemoryStorage(session)
    const first = setup([() => json(cartBody({ a: 2 })), () => json(cartBody({ a: 3 }))], null, storage)
    const second = setup([() => json(cartBody({ a: 3 }), 201)], null, storage)
    const before = value(await first.cart.get()).revision
    const changed = value(await second.cart.add(7, 1)).revision
    expect(changed).not.toBe(before)
    expect(value(await first.cart.get()).revision).toBe(changed)
  })

  it('shares coupon additions and removals between tabs without rotating on refresh', async () => {
    const storage = createMemoryStorage(session)
    const added = () => json(cartBody({ a: 2 }, { coupons: [{ code: 'spring' }, { code: 'extra' }] }))
    const removed = () => json(cartBody({ a: 2 }))
    const first = setup([added, removed, removed], null, storage)
    const second = setup([added, removed, removed], null, storage, 'other')

    const applied = value(await second.cart.applyCoupon('extra'))
    expect(applied.revision).not.toBe('c0')
    expect(value(await first.cart.get())).toMatchObject({ revision: applied.revision, coupons: ['spring', 'extra'] })

    const without = value(await first.cart.removeCoupon('extra'))
    expect(without.revision).not.toBe(applied.revision)
    expect(value(await second.cart.get())).toMatchObject({ revision: without.revision, coupons: ['spring'] })
    expect(value(await first.cart.get()).revision).toBe(without.revision)
    expect(value(await second.cart.get()).revision).toBe(without.revision)
  })

  it('returns the current cart after a refused coupon, so the next checkout matches', async () => {
    const current = () => json(cartBody({ a: 2 }))
    const { cart } = setup([() => json({ code: 'woocommerce_rest_cart_coupon_error', message: 'No.' }, 400), current, current])
    const result = await cart.applyCoupon('typo')
    if (result.ok) throw new Error('Expected a refusal.')
    expect(result.error).toMatchObject({ delivery: 'rejected', cart: { coupons: ['spring'] } })
    expect(value(await cart.get()).revision).toBe(result.error.cart?.revision)
  })

  it.each(['applyCoupon', 'removeCoupon'] as const)('observes an external %s without an item change', async (action) => {
    const withCoupon = [{ code: 'spring' }]
    const stored = action === 'applyCoupon' ? { ...session, cartContents: '{"items":[["a",2]],"coupons":[]}' } : session
    const { cart } = setup([() => json(cartBody({ a: 2 }, { coupons: action === 'applyCoupon' ? withCoupon : [] }))], stored)
    expect(value(await cart.get()).revision).not.toBe('c0')
  })

  it('changes when an item is removed and added again', async () => {
    const { cart } = setup([() => json(cartBody({ a: 2 })), () => json(cartBody({})), () => json(cartBody({ a: 2 }))])
    await cart.remove({ key: 'a', previous: 2 })
    expect(value(await cart.add(7, 2)).revision).not.toBe('c0')
  })
})

describe('conflicts', () => {
  it('changes a quantity only after a refresh', async () => {
    const { cart, calls } = setup([() => json(cartBody({ a: 2 })), () => json(cartBody({ a: 4 }))])
    expect(value(await cart.update({ key: 'a', quantity: 4, previous: 2 })).items[0]?.quantity).toBe(4)
    expect(calls).toMatchObject([{ method: 'GET' }, { path: '/cart/update-item', body: { key: 'a', quantity: 4 } }])
  })

  it.each([
    ['update', { a: 3 }, 'quantity-changed'], ['remove', { a: 3 }, 'quantity-changed'],
    ['update', { b: 1 }, 'item-missing'], ['remove', { b: 1 }, 'item-missing'],
  ] satisfies ['update' | 'remove', Record<string, number>, string][])(
    'stops an outdated %s with %j', async (kind, items, code) => {
      const { cart, calls } = setup([() => json(cartBody(items))])
      const result = kind === 'update' ? await cart.update({ key: 'a', quantity: 4, previous: 2 }) : await cart.remove({ key: 'a', previous: 2 })
      expect(result).toMatchObject({ ok: false, error: { kind: 'conflict', code, delivery: 'not-sent', cart: { gateways: ['bacs'] } } })
      expect(calls).toHaveLength(1)
    },
  )

  it('keeps other changes out between the refresh and the write', async () => {
    const { cart, calls } = setup([() => json(cartBody({ a: 2 })), () => json(cartBody({ a: 4 })), () => json(cartBody({ a: 5 }))])
    await Promise.all([cart.update({ key: 'a', quantity: 4, previous: 2 }), cart.add(7, 1)])
    expect(calls.map((call) => call.path)).toEqual(['/cart', '/cart/update-item', '/cart/add-item'])
  })

  it('sends nothing if the quantity stays the same', async () => {
    const { cart, calls } = setup([() => json(cartBody({ a: 2 }))])
    expect(value(await cart.update({ key: 'a', quantity: 2, previous: 2 })).revision).toBe('c0')
    expect(calls).toHaveLength(1)
  })

  it('reports a shipping rate that the server ignored', async () => {
    const { cart } = setup([() => json(cartBody())])
    expect(await cart.shipping(0, 'gone:1')).toMatchObject({ ok: false, error: { code: 'rate-not-selected', cart: { rates: [{ selected: true }] } } })
  })

  it('adopts the cart from a 409', async () => {
    const { cart, storage } = setup([() => json({ code: 'sold-out', message: 'x', data: { cart: cartBody({ a: 1 }) } }, 409)])
    const result = await cart.add(7, 1)
    expect(result).toMatchObject({ ok: false, error: { kind: 'conflict', code: 'sold-out', delivery: 'rejected', cart: { items: [{ quantity: 1 }] } } })
    expect(await storage.read()).toMatchObject({ cartContents: '{"items":[["a",1]],"coupons":["spring"]}' })
  })

  it('ignores a malformed cart in a 409', async () => {
    const { cart } = setup([() => json({ code: 'sold-out', data: { cart: {} } }, 409)])
    const result = await cart.add(7, 1)
    expect(result).toMatchObject({ ok: false, error: { code: 'sold-out' } })
    expect(result).not.toHaveProperty('error.cart')
  })
})

describe('delivery', () => {
  it('knows that a change was not sent after a failed refresh', async () => {
    const offline: Handler = () => { throw new TypeError('offline') }
    const { cart, calls } = setup([offline, offline])
    expect(await cart.remove({ key: 'a', previous: 2 })).toMatchObject({ ok: false, error: { kind: 'transport', delivery: 'not-sent' } })
    expect(calls).toHaveLength(2)
  })

  it('sends nothing if the revision cannot change', async () => {
    const { cart, calls } = setup([], null, { read: async () => session, compareAndSet: async () => { throw new Error('quota') } })
    expect(await cart.add(7, 1)).toMatchObject({ ok: false, error: { code: 'storage-unavailable', delivery: 'not-sent' } })
    expect(calls).toHaveLength(0)
  })

  it('is unknown if storage breaks after a successful change', async () => {
    const memory = createMemoryStorage(session)
    let broken = false
    const { cart } = setup([() => { broken = true; return json(cartBody({ a: 3 }), 201) }], null, {
      read: memory.read,
      compareAndSet: async (previous, next) => {
        if (broken) throw new Error('quota')
        return memory.compareAndSet(previous, next)
      },
    })
    expect(await cart.add(7, 1)).toMatchObject({ ok: false, error: { code: 'storage-unavailable', delivery: 'unknown' } })
  })
})

describe('expired cart', () => {
  const foreign = cartToken('t_2')
  const attempt = { id: 'x', revision: 'c0', gateway: 'bacs' }

  it('starts a new session on a read', async () => {
    const { cart, calls, storage } = setup([() => json(cartBody(), 200, foreign), () => json(cartBody(), 200, foreign)])
    expect(value(await cart.get()).items).toEqual([])
    expect(calls[1]?.token).toBeNull()
    const stored = await storage.read()
    expect(stored).toMatchObject({ token: foreign })
    expect(stored?.id).not.toBe('s')
  })

  it.each([
    ['with a nonce rule', () => json({ code: 'woocommerce_rest_missing_nonce' }, 401, foreign)],
    ['without a nonce rule', () => json(cartBody({ a: 1 }), 201, foreign)],
  ] satisfies [string, Handler][])('reports a lost change %s and lets the next one work', async (_name, handler) => {
    const { cart, calls } = setup([
      handler,
      () => json(cartBody(), 200, foreign), () => json(cartBody({ a: 1 }), 201, foreign),
    ])
    expect(await cart.add(7, 1)).toMatchObject({ ok: false, error: { code: 'cart-token-expired', delivery: 'rejected' } })
    expect(calls).toHaveLength(1)
    expect(await cart.add(7, 1)).toMatchObject({ ok: true })
  })

  it('never drops a session with an open payment attempt', async () => {
    const locked = { ...session, attempt }
    const { cart, calls, storage } = setup([() => json(cartBody(), 200, foreign)], locked)
    expect(await cart.get()).toMatchObject({ ok: false, error: { code: 'cart-token-expired' } })
    expect(calls).toHaveLength(1)
    expect(await storage.read()).toEqual(locked)
  })

  it('sends no change while a payment attempt is open', async () => {
    const locked = { ...session, attempt }
    const { cart, calls, storage } = setup([], locked)
    for (const change of [cart.add(7, 1), cart.applyCoupon('spring'), cart.shipping(0, 'flat_rate:1'), cart.destination({ country: 'DE' })]) {
      expect(await change).toMatchObject({ ok: false, error: { kind: 'busy', code: 'attempt-open', delivery: 'not-sent' } })
    }
    expect(calls).toHaveLength(0)
    expect(await storage.read()).toEqual(locked)
  })

  it.each([
    [(cart: CartApi) => cart.add(7, 1), 'attempt-open'],
    [(cart: CartApi) => cart.customer(customer), 'session-replaced'],
    [(cart: CartApi) => cart.destination({ country: 'DE' }), 'session-replaced'],
  ] as const)('sends no change if another tab starts its checkout at the last moment (%#)', async (change, code) => {
    const storage = createMemoryStorage(session)
    const read = storage.read
    let reads = 0
    // The first look finds no attempt. The next one, right before the write, does.
    storage.read = async () => {
      const current = await read()
      return ++reads > 1 && current ? { ...current, attempt } : current
    }
    const { cart, calls } = setup([], session, storage)
    expect(await change(cart)).toMatchObject({ ok: false, error: { code } })
    expect(calls).toHaveLength(0)
  })
})
