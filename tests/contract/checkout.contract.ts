import { beforeEach, describe, expect, it } from 'vitest'
import plugin from '../../packages/wp/package.json' with { type: 'json' }
import { bankTransfer } from '../../packages/core/src/payments/bacs.ts'
import { control, filled, fixture, fixtureState, isCheckout, ORIGIN, SHOP, value } from './shop.ts'

beforeEach(async () => { await control({ fault: '' }) })

describe('cart', () => {
  it('handles items, coupons and shipping rates', async () => {
    const { cart, reviewed } = await filled()
    expect(reviewed).toMatchObject({ needsShipping: true, needsPayment: true, gateways: expect.arrayContaining(['bacs', 'stripe']), issues: [], total: { amount: 2975, currency: 'EUR', minorUnit: 2 } })
    expect(reviewed.rates).toHaveLength(2)

    const other = reviewed.rates.find((rate) => !rate.selected)!
    expect(value(await cart.shipping(other.packageId, other.id)).total.amount).toBe(3808)
    expect(value(await cart.applyCoupon('spring'))).toMatchObject({ coupons: ['spring'], total: { amount: 3570 } })
    expect(value(await cart.removeCoupon('spring')).coupons).toEqual([])

    const { key } = reviewed.items[0]!
    expect(value(await cart.update({ key, previous: 2, quantity: 3 })).items[0]?.quantity).toBe(3)
    expect(await cart.update({ key, previous: 2, quantity: 5 })).toMatchObject({ ok: false, error: { code: 'quantity-changed' } })
    expect(value(await cart.remove({ key, previous: 3 })).items).toEqual([])
  })

  it('keeps the carts of two guests apart', async () => {
    const [first, second] = [await filled(fixture.tea, 1), await filled(fixture.tea, 4)]
    expect(value(await first.cart.get()).items[0]?.quantity).toBe(1)
    expect(value(await second.cart.get()).items[0]?.quantity).toBe(4)
  })
})

describe('bank transfer', () => {
  it('places one order, verifies it and empties the cart', async () => {
    const before = await control()
    const { submit, reviewed, cart, checkout, storage } = await filled()
    const outcome = value(await submit())
    expect(outcome).toMatchObject({ state: 'awaiting-transfer', total: reviewed.total, extra: {} })
    expect(await control()).toHaveLength(before.length + 1)
    expect(value(await cart.get()).items).toEqual([])
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(await checkout.recover()).toEqual({ ok: true, value: null })
  })

  it('places a free order without a payment', async () => {
    const { cart, submit } = await filled(fixture.voucher, 1)
    const free = value(await cart.applyCoupon('free'))
    expect(free).toMatchObject({ needsPayment: false, needsShipping: false, total: { amount: 0 } })
    expect(value(await submit(free))).toMatchObject({ state: 'paid', total: { amount: 0 } })
  })

  it('stops if the price changed after the review', async () => {
    await control({ price: { id: fixture.changing, value: '11.90' } })
    const before = await control()
    const { submit } = await filled(fixture.changing)
    await control({ price: { id: fixture.changing, value: '10.00' } })
    expect(await submit()).toMatchObject({ ok: false, error: { code: 'total-changed', delivery: 'not-sent' } })
    expect(await control()).toHaveLength(before.length)
  })

  it('lets the server reject a price that rises at the last moment', async () => {
    await control({ price: { id: fixture.changing, value: '11.90' } })
    const before = await control()
    const { submit, network, storage } = await filled(fixture.changing)
    network.intercept = async (method, path, send) => {
      if (isCheckout(method, path)) await control({ price: { id: fixture.changing, value: '20.00' } })
      return send()
    }
    const result = await submit()
    expect(result).toMatchObject({ ok: false, error: { code: 'woocommerce_rest_checkout_total_mismatch', delivery: 'rejected' } })
    if (result.ok || !result.error.cart) throw new Error('the conflict has no cart')
    expect(result.error.cart.total.amount).toBeGreaterThan(2975)
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(await control()).toHaveLength(before.length)

    network.intercept = (_method, _path, send) => send()
    expect(value(await submit(result.error.cart))).toMatchObject({ state: 'awaiting-transfer', total: result.error.cart.total })
  })

  it('reports that somebody else bought the last piece', async () => {
    const { submit, storage } = await filled(fixture.last, 1)
    await control({ fault: 'sold-meanwhile' })
    expect(await submit()).toMatchObject({ ok: false, error: { code: 'woocommerce_product_out_of_stock', delivery: 'rejected' } })
    expect((await storage.read())?.attempt).toBeUndefined()
  })

  it('names the wrong field and allows another try', async () => {
    const { checkout, customer, reviewed, submit } = await filled()
    const wrong = { ...customer, billing: { ...customer.billing, email: 'no email' } }
    expect(await checkout.submit({ customer: wrong, payment: bankTransfer(), reviewed })).toMatchObject({
      ok: false, error: { kind: 'validation', fields: { billing_address: expect.any(String) } },
    })
    expect(value(await submit()).state).toBe('awaiting-transfer')
  })

  it('lets only one of two tabs order', async () => {
    const before = await control()
    const { open, customer, reviewed } = await filled()
    const results = await Promise.all([open(), open()].map(({ checkout }) =>
      checkout.submit({ customer, payment: bankTransfer(), reviewed })))
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    expect(await control()).toHaveLength(before.length + 1)
  })
})

describe('recovery', () => {
  it('never orders twice after a lost reply', async () => {
    const before = await control()
    const { submit, network, checkout, cart } = await filled()
    network.intercept = async (method, path, send) => {
      const response = await send()
      if (isCheckout(method, path)) throw new TypeError('reply lost')
      return response
    }
    expect(value(await submit()).state).toBe('awaiting-transfer')
    expect(await checkout.recover()).toEqual({ ok: true, value: null })
    expect(value(await cart.get()).items).toEqual([])
    expect(await control()).toHaveLength(before.length + 1)
  })

  it('refuses an order that arrives after the cart opened again', async () => {
    const before = await control()
    const { submit, network } = await filled()
    let late: (() => Promise<Response>) | undefined
    network.intercept = (method, path, send) => {
      if (!isCheckout(method, path)) return send()
      late = send
      return Promise.reject(new TypeError('offline'))
    }
    expect(await submit()).toMatchObject({ ok: false, error: { code: 'network', delivery: 'not-sent' } })
    network.intercept = (_method, _path, send) => send()
    const refused = await late!()
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'tresen_attempt_closed' })
    expect(await control()).toHaveLength(before.length)
    expect(value(await submit()).state).toBe('awaiting-transfer')
  })

  it('refuses a repeated order', async () => {
    const before = await control()
    const { submit, network } = await filled()
    network.intercept = async (method, path, send) => {
      if (!isCheckout(method, path)) return send()
      const [first, second] = await Promise.all([send(), send()])
      expect([first.status, second.status].sort()).toEqual([200, 409])
      return first.ok ? first : second
    }
    expect(value(await submit()).state).toBe('awaiting-transfer')
    expect(await control()).toHaveLength(before.length + 1)
  })

  it('finds an order that stopped before the payment and uses it again', async () => {
    const before = await control()
    const { submit } = await filled()
    await control({ fault: 'before-payment' })
    expect(await submit()).toMatchObject({ ok: false, error: { code: 'payment-not-started' } })
    await control({ fault: '' })
    expect(value(await submit()).state).toBe('awaiting-transfer')
    expect(await control()).toHaveLength(before.length + 1)
  })

  it('forgets old attempts', async () => {
    const id = crypto.randomUUID()
    const { attempts } = await fixtureState()
    await fetch(`${SHOP}/wp-json/tresen/v1/attempt`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
    })
    expect((await fixtureState()).attempts).toBe(attempts + 1)
    expect((await fixtureState({ cleanup: id })).attempts).toBe(attempts)
  })
})

describe('order status', () => {
  const placed = async () => {
    const shopper = await filled()
    let ref = { id: 0, key: '' }
    let url = ''
    shopper.network.intercept = async (method, path, send) => {
      const response = await send()
      if (isCheckout(method, path)) {
        const body = await response.clone().json()
        ref = { id: body.order_id, key: body.order_key }
        url = body.payment_result.redirect_url
      }
      return response
    }
    value(await shopper.submit())
    return { ...shopper, ref, url }
  }

  it('follows the order and protects it', async () => {
    const { checkout, ref } = await placed()
    for (const [status, state] of [['processing', 'paid'], ['completed', 'paid'], ['refunded', 'refunded']]) {
      await control({ status: { id: ref.id, value: status } })
      expect(value(await checkout.verify(ref)).state).toBe(state)
    }
    for (const wrong of [{ ...ref, key: 'wc_order_wrong' }, { ...ref, id: 999_999 }]) {
      expect(await checkout.verify(wrong)).toMatchObject({ ok: false, error: { kind: 'invalid-reference', code: 'order-not-found' } })
    }
  })

  it('reports the installed version', async () => {
    const response = await fetch(`${SHOP}/wp-json/tresen/v1/version`)
    expect(await response.json()).toEqual({ woocommerce: process.env.WOO_VERSION, protocol: 1, plugin: plugin.version })
    expect(response.headers.get('Cache-Control')).toContain('no-store')
  })

  it('returns customers of the shop with the reference in the fragment', async () => {
    const { url, ref } = await placed()
    const response = await fetch(url, { redirect: 'manual' })
    expect(response.status).toBe(303)
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(response.headers.get('Location')).toBe(`${ORIGIN}/checkout/complete#tresen_order=${ref.id}&tresen_key=${ref.key}`)

    const wrong = await fetch(url.replace(ref.key, 'wc_order_wrong'), { redirect: 'manual' })
    expect(wrong.headers.get('Location') ?? '').not.toContain(ORIGIN)
  })

  it('allows the requests that a browser sends', async () => {
    for (const [path, names] of [['wc/store/v1/checkout', ['cart-token', 'content-type']], ['tresen/v1/order', ['content-type']]] as const) {
      const preflight = await fetch(`${SHOP}/wp-json/${path}`, {
        method: 'OPTIONS',
        headers: { 'Origin': ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': names.join(', ') },
      })
      expect(preflight.ok).toBe(true)
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN)
      expect(preflight.headers.get('Access-Control-Allow-Methods')).toContain('POST')
      const allowed = preflight.headers.get('Access-Control-Allow-Headers')?.toLowerCase().split(/,\s*/)
      expect(allowed).toEqual(expect.arrayContaining([...names]))
    }
    const cart = await fetch(`${SHOP}/wp-json/wc/store/v1/cart`, { headers: { Origin: ORIGIN } })
    expect(cart.headers.get('Access-Control-Expose-Headers')?.toLowerCase()).toContain('cart-token')
  })

  it('answers no foreign website', async () => {
    const response = await fetch(`${SHOP}/wp-json/wc/store/v1/cart`, { headers: { Origin: 'https://foreign.example' } })
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
  })
})
