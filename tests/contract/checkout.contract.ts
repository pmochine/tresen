import { beforeEach, describe, expect, it } from 'vitest'
import plugin from '../../packages/wp/package.json' with { type: 'json' }
import { bankTransfer } from '../../packages/core/src/payments/bacs.ts'
import { control, filled, fixture, fixtureState, isCheckout, ORIGIN, SHOP, value, visitor } from './shop.ts'

beforeEach(async () => { await control({ fault: '' }) })

describe('cart', () => {
  it('handles items, coupons and shipping rates', async () => {
    const { cart, reviewed, open } = await filled()
    expect(reviewed).toMatchObject({ needsShipping: true, needsPayment: true, gateways: expect.arrayContaining(['bacs', 'stripe']), issues: [], total: { amount: 2975, currency: 'EUR', minorUnit: 2 } })
    expect(reviewed.rates).toHaveLength(2)

    const other = reviewed.rates.find((rate) => !rate.selected)!
    expect(value(await cart.shipping(other.packageId, other.id)).total.amount).toBe(3808)
    const tab = open()
    const applied = value(await cart.applyCoupon('spring'))
    expect(applied).toMatchObject({ coupons: ['spring'], total: { amount: 3570 } })
    expect(applied.revision).not.toBe(reviewed.revision)
    expect(value(await tab.cart.get()).revision).toBe(applied.revision)
    const removed = value(await tab.cart.removeCoupon('spring'))
    expect(removed.coupons).toEqual([])
    expect(removed.revision).not.toBe(applied.revision)
    expect(value(await cart.get()).revision).toBe(removed.revision)

    const { key } = reviewed.items[0]!
    expect(value(await cart.update({ key, previous: 2, quantity: 3 })).items[0]?.quantity).toBe(3)
    expect(await cart.update({ key, previous: 2, quantity: 5 })).toMatchObject({ ok: false, error: { code: 'quantity-changed' } })
    expect(value(await cart.remove({ key, previous: 3 })).items).toEqual([])
  })

  it('exposes the Store API SKU, first image, subtotal and unit price', async () => {
    const { cart, network } = await filled()
    let firstImage: { thumbnail: string; src: string } | undefined
    let unitPrice: string | undefined
    network.intercept = async (_method, _path, send) => {
      const response = await send()
      const { items: [line] } = await response.clone().json()
      firstImage = line.images[0]
      unitPrice = line.prices.price
      return response
    }
    const discounted = value(await cart.applyCoupon('spring'))
    expect(discounted.items[0]).toMatchObject({
      sku: '', image: firstImage?.thumbnail || firstImage?.src || null,
      subtotal: { net: { amount: 2000, currency: 'EUR', minorUnit: 2 }, tax: { amount: 380, currency: 'EUR', minorUnit: 2 } },
      price: { amount: Number(unitPrice), currency: 'EUR', minorUnit: 2 },
    })
    expect(discounted.items[0]!.total.net.amount).toBeLessThan(discounted.items[0]!.subtotal.net.amount)
  })

  it.each([{ country: 'DE' }, { country: 'DE', postcode: '10115' }])('quotes shipping for the partial destination %j', async (destination) => {
    const { cart } = visitor()
    const before = value(await cart.add(fixture.tea, 2))
    const quoted = value(await cart.destination(destination))
    expect(quoted.revision).toBe(before.revision)
    expect(quoted.packages).toHaveLength(1)
    expect(quoted.rates).toHaveLength(2)
    expect(quoted.rates.some((rate) => rate.selected)).toBe(true)
  })

  it('keeps the carts of two guests apart', async () => {
    const [first, second] = [await filled(fixture.tea, 1), await filled(fixture.tea, 4)]
    expect(value(await first.cart.get()).items[0]?.quantity).toBe(1)
    expect(value(await second.cart.get()).items[0]?.quantity).toBe(4)
  })
})

describe('bank transfer', () => {
  it('submits the full customer after reviewing a destination quote', async () => {
    const { cart, checkout } = visitor()
    const destination = { country: 'DE', postcode: '10115' }
    const shipping = { ...destination, firstName: 'A', lastName: 'B', address1: 'Street 1', city: 'Town' }
    const customer = { billing: { ...shipping, email: 'test@example.com' }, shipping }
    value(await cart.add(fixture.tea, 2))
    const reviewed = value(await cart.destination(destination))
    expect(value(await checkout.submit({ customer, reviewed, payment: bankTransfer() }))).toMatchObject({
      state: 'awaiting-transfer', total: reviewed.total,
    })
  })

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

  it('accepts a known billing state and an address saved without an unknown state', async () => {
    const { cart, checkout, customer } = await filled()
    const withState = (state: string) => ({ ...customer, billing: { ...customer.billing, state } })
    expect(await cart.customer(withState('DE-BE'))).toMatchObject({ ok: true })
    expect(await cart.customer(withState('BE'))).toMatchObject({
      ok: false, error: { kind: 'validation', fields: { billing_address: expect.any(String) } },
    })
    const reviewed = value(await cart.customer(customer))
    expect(value(await checkout.submit({ customer, reviewed, payment: bankTransfer() })).state).toBe('awaiting-transfer')
  })

  it.each([{ country: 'HK', state: 'KOWLOON', postcode: '' }, { country: 'SG', city: '', postcode: '018956' }])(
    'lets WooCommerce accept an optional billing address field for $country', async (address) => {
      const { cart, checkout, customer } = await filled()
      const billing = { ...customer.billing, ...address }
      const reviewed = value(await cart.customer({ ...customer, billing }))
      expect(value(await checkout.submit({ customer: { ...customer, billing }, reviewed, payment: bankTransfer() })).state).toBe('awaiting-transfer')
    },
  )

  it.each(['shipping', 'billing'] as const)('reports which address needs a postcode (%s)', async (side) => {
    const { checkout, customer, reviewed } = await filled()
    const withoutPostcode = { ...customer, [side]: { ...customer[side], postcode: '' } }
    expect(await checkout.submit({ customer: withoutPostcode, reviewed, payment: bankTransfer() })).toMatchObject({
      ok: false, error: { kind: 'validation', fields: { [`${side}_address`]: expect.any(String) } },
    })
  })

  it('reports that somebody else bought the last piece', async () => {
    const { submit, storage } = await filled(fixture.last, 1)
    await control({ fault: 'sold-meanwhile' })
    expect(await submit()).toMatchObject({ ok: false, error: { code: 'woocommerce_product_out_of_stock', delivery: 'rejected' } })
    expect((await storage.read())?.attempt).toBeUndefined()
  })

  it('sells the last piece to only one of two guests', async () => {
    for (let round = 0; round < 5; round++) {
      await control({ stock: { id: fixture.last, value: 1 } })
      const before = await control()
      const guests = [await filled(fixture.last, 1), await filled(fixture.last, 1)]
      // Both requests leave at the same moment.
      let waiting = guests.length
      let go = () => {}
      const together = new Promise<void>((resolve) => { go = resolve })
      for (const { network } of guests) {
        network.intercept = async (method, path, send) => {
          if (isCheckout(method, path)) {
            if (--waiting === 0) go()
            await together
          }
          return send()
        }
      }
      const results = await Promise.all(guests.map(({ submit }) => submit()))
      const state = await fixtureState({ stockOf: fixture.last })
      expect(state.stock).toBe(0)
      expect(state.orders).toHaveLength(before.length + 1)
      expect(results.filter((result) => result.ok)).toHaveLength(1)

      const refused = results.findIndex((result) => !result.ok)
      expect(results[refused]).toMatchObject({ error: { code: expect.stringMatching(/^woocommerce_.*stock$/), delivery: 'rejected' } })
      const { cart, submit, storage, network } = guests[refused]!
      network.intercept = (_method, _path, send) => send()
      expect((await storage.read())?.attempt).toBeUndefined()
      const [line] = value(await cart.get()).items
      if (line) value(await cart.remove({ key: line.key, previous: 1 }))
      expect(value(await submit(value(await cart.add(fixture.tea, 1)))).state).toBe('awaiting-transfer')
    }
  })

  it.each([
    { moment: 'before the checkout', code: 'cart-changed' },
    { moment: 'before the request arrives', code: 'woocommerce_rest_cart_coupon_error' },
    { moment: 'after the cart check', code: 'woocommerce_rest_coupon_reserve_failed' },
  ])('asks for a new review if another guest used the last coupon $moment', async ({ moment, code }) => {
    const coupon = `last-${crypto.randomUUID()}`
    await control({ coupon })
    const { submit, cart, storage, network, reviewed } = await filled()
    const discounted = value(await cart.applyCoupon(coupon))
    expect(discounted.total.amount).toBeLessThan(reviewed.total.amount)
    const other = await filled()
    const last = value(await other.cart.applyCoupon(coupon))
    const useCoupon = async () => expect(value(await other.submit(last)).state).toBe('awaiting-transfer')
    if (moment === 'before the checkout') await useCoupon()
    if (moment === 'after the cart check') await control({ fault: 'coupon-meanwhile' })
    network.intercept = async (method, path, send) => {
      if (isCheckout(method, path) && moment === 'before the request arrives') await useCoupon()
      return send()
    }
    const before = await control()
    expect(await submit(discounted)).toMatchObject({ ok: false, error: { code } })
    network.intercept = (_method, _path, send) => send()
    expect(await control({ fault: '' })).toHaveLength(before.length + (moment === 'before the request arrives' ? 1 : 0))
    expect((await storage.read())?.attempt).toBeUndefined()

    // The old review does not cover the higher price.
    expect(await submit(discounted)).toMatchObject({ ok: false, error: { code: 'cart-changed', delivery: 'not-sent' } })
    const full = value(await cart.get())
    expect(full).toMatchObject({ coupons: [], total: reviewed.total })
    expect(value(await submit(full))).toMatchObject({ state: 'awaiting-transfer', total: reviewed.total })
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

  it('keeps the cart locked while the request of a lost reply still runs', async () => {
    const before = await control()
    const { submit, network, open, customer, reviewed, storage } = await filled()
    let first: Promise<Response> | undefined
    network.intercept = async (method, path, send) => {
      if (!isCheckout(method, path) || first) return send()
      await control({ fault: 'slow-payment' })
      first = send()
      while ((await fixtureState()).fault !== 'holding') await new Promise((resolve) => setTimeout(resolve, 100))
      throw new TypeError('reply lost')
    }
    const retry = () => open().checkout.submit({ customer, reviewed, payment: bankTransfer() })
    const locked = { ok: false, error: { code: 'attempt-open', delivery: 'not-sent' } }

    expect(value(await submit()).state).toBe('unknown')
    expect(await retry()).toMatchObject(locked)
    // After a reload, two requests at the same moment.
    for (const result of await Promise.all([open().checkout.recover(), open().checkout.cancel()])) {
      expect(value(result)?.state).toBe('unknown')
    }
    for (const result of await Promise.all([retry(), retry()])) expect(result).toMatchObject(locked)
    expect((await storage.read())?.attempt).toBeDefined()

    await control({ fault: '' })
    expect((await first!).status).toBe(200)
    expect(value(await open().checkout.recover())?.state).toBe('awaiting-transfer')
    expect(await control()).toHaveLength(before.length + 1)
  })

  it('never orders twice while a reply hangs', async () => {
    const before = await control()
    const { submit, network, open, customer, reviewed } = await filled()
    let arrived: (() => void) | undefined
    const placed = new Promise<void>((resolve) => { arrived = resolve })
    network.intercept = async (method, path, send) => {
      const response = await send()
      if (!isCheckout(method, path)) return response
      arrived!()
      return new Promise<Response>(() => undefined)
    }
    const hanging = submit()
    await placed
    const retry = () => open().checkout.submit({ customer, reviewed, payment: bankTransfer() })
    for (const result of await Promise.all([retry(), retry()])) {
      expect(result).toMatchObject({ ok: false, error: { code: 'attempt-open', delivery: 'not-sent' } })
    }
    // A reload finds the order. The first tab learns it after its time limit of 30 seconds.
    network.intercept = (_method, _path, send) => send()
    expect(value(await open().checkout.recover())?.state).toBe('awaiting-transfer')
    expect(value(await hanging).state).toBe('awaiting-transfer')
    expect(await control()).toHaveLength(before.length + 1)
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

  it('sends only the new order to an address that changed after a stopped attempt', async () => {
    const before = await control()
    const { submit, checkout, cart, customer, reviewed } = await filled()
    await control({ fault: 'before-payment' })
    expect(await submit()).toMatchObject({ ok: false, error: { code: 'payment-not-started' } })
    await control({ fault: '' })
    const [stopped] = (await control()).filter((id) => !before.includes(id))

    const moved = { ...customer, shipping: { ...customer.shipping, city: 'Other town', postcode: '80331' } }
    const again = value(await cart.customer(moved))
    // The rate and the total are the same, so only the address tells the two orders apart.
    expect(again.total).toEqual(reviewed.total)
    expect(value(await checkout.submit({ customer: moved, reviewed: again, payment: bankTransfer() })).state).toBe('awaiting-transfer')
    const placed = (await control()).filter((id) => !before.includes(id) && id !== stopped)
    expect(placed).toHaveLength(1)
    expect(await fixtureState({ statusOf: placed[0] })).toMatchObject({ orderStatus: 'on-hold', shipsTo: '80331 Other town' })
    expect(await fixtureState({ statusOf: stopped })).toMatchObject({ orderStatus: 'pending', paid: false, shipsTo: '10115 Town' })
  })

  it.each(['hook-error', 'hook-death'])('finds the one order after a PHP error in a hook for its new status (%s)', async (fault) => {
    const before = await control()
    const { submit, open, storage, network } = await filled()
    await control({ fault })
    let arrived = () => {}
    const placed = new Promise<void>((resolve) => { arrived = resolve })
    network.intercept = async (method, path, send) => {
      if (!isCheckout(method, path)) return send()
      await send().catch(() => undefined)
      arrived()
      return new Promise<Response>(() => undefined)
    }
    void submit()
    await placed
    expect((await fixtureState()).fault).toBe(`${fault}-reached`)
    // The customer reloads the page before the reply arrives.
    network.intercept = (_method, _path, send) => send()
    await control({ fault: '' })
    const reloaded = open()
    expect(value(await reloaded.checkout.recover())?.state).toBe('awaiting-transfer')
    expect((await storage.read())?.attempt).toBeUndefined()
    expect(value(await reloaded.cart.get()).items).toEqual([])
    expect(await reloaded.checkout.recover()).toEqual({ ok: true, value: null })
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
