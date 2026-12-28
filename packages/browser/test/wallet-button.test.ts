import type { Stripe } from '@stripe/stripe-js'
import type { Cart, Customer, Money, Outcome, Result } from '@tresen/core'
import { describe, expect, it, vi } from 'vitest'
import { createWalletButton, walletAmount, type WalletApproval, type WalletButtonOptions } from '../src/wallet-button.ts'

const money = (amount: number, currency = 'EUR', minorUnit = 2) => ({ amount, currency, minorUnit }) as Money
const cartOf = (amount: number, revision = 'r1'): Cart => ({
  revision, total: money(amount), needsShipping: true, packages: [0],
  items: [], coupons: [], needsPayment: true, gateways: [], issues: [], shipping: null,
  subtotal: { net: money(amount), tax: money(0) }, discount: { net: money(0), tax: money(0) },
  fees: { net: money(0), tax: money(0) }, tax: money(0),
  rates: [
    { packageId: 0, id: 'other', name: 'Other', selected: false, cost: { net: money(400), tax: money(76) } },
    { packageId: 0, id: 'parcel', name: 'Parcel', selected: true, cost: { net: money(500), tax: money(95) } },
  ],
})
const chosenRate = (id: string) => [expect.objectContaining({ packageId: 0, id, selected: true })]
const paid: Result<Outcome> = { ok: true, value: { state: 'paid', orderId: 7, total: money(1785), extra: {} } }

function setup(
  outcome: Result<Outcome> = paid,
  created: object = { paymentMethod: { id: 'pm_1' } },
  options: Pick<WalletButtonOptions, 'express' | 'locale' | 'element'> = {},
) {
  const page: { cart: Cart | null } = { cart: cartOf(1785) }
  const handlers = new Map<string, (event: unknown) => unknown>()
  const button = { on: (name: string, handler: (event: unknown) => unknown) => { handlers.set(name, handler) }, mount: vi.fn(), destroy: vi.fn() }
  const elements = { create: vi.fn(() => button), update: vi.fn(async (): Promise<{ error?: object }> => ({})), submit: vi.fn(async () => ({})) }
  const stripe = { elements: vi.fn(() => elements), createPaymentMethod: vi.fn(async () => created) }
  const approve = vi.fn(async (_approval: WalletApproval) => outcome)
  const report = vi.fn()
  const wallet = createWalletButton({ stripe: stripe as unknown as Stripe, cart: () => page.cart, approve, report, ...options })
  const fire = async (name: string, event: object = {}) => { await handlers.get(name)?.(event) }
  const click = async () => {
    const event = { resolve: vi.fn(), reject: vi.fn() }
    await fire('click', event)
    return event
  }
  const confirm = async (expressPaymentType = 'google_pay', details: object = {}) => {
    const event = { expressPaymentType, paymentFailed: vi.fn(), ...details }
    await fire('confirm', event)
    return event
  }
  return { page, wallet, elements, stripe, approve, report, fire, click, confirm }
}

describe('wallet button', () => {
  it('submits the cart that the customer approved, not a newer one', async () => {
    const { page, approve, click, confirm } = setup()
    expect((await click()).resolve).toHaveBeenCalled()
    page.cart = cartOf(9999, 'r2')
    expect((await confirm()).paymentFailed).not.toHaveBeenCalled()
    const approval = approve.mock.calls[0]![0]
    expect(approval.customer).toBeNull()
    expect(approval.reviewed).toEqual({ revision: 'r1', total: money(1785), rates: chosenRate('parcel') })
    expect(await approval.payment.prepare({} as Customer, {} as Cart)).toMatchObject({ ok: true, value: { data: expect.arrayContaining([
      { key: 'wc-stripe-payment-method', value: 'pm_1' }, { key: 'express_payment_type', value: 'google_pay' },
    ]) } })
  })

  it('reviews the shipping rate that the page shows at the click', async () => {
    const { page, approve, click, confirm } = setup()
    const cart = cartOf(1785)
    page.cart = { ...cart, rates: cart.rates.map((rate) => ({ ...rate, selected: !rate.selected })) }
    await click()
    page.cart = cart
    await confirm()
    expect(approve.mock.calls[0]?.[0].reviewed.rates).toEqual(chosenRate('other'))
  })

  it('does not open while the customer cannot order', async () => {
    const { page, click } = setup()
    page.cart = null
    const event = await click()
    expect(event.reject).toHaveBeenCalled()
    expect(event.resolve).not.toHaveBeenCalled()
  })

  it('uses every approval once', async () => {
    const { approve, click, confirm, fire } = setup()
    await click()
    await confirm()
    expect((await confirm()).paymentFailed).toHaveBeenCalled()
    await click()
    await fire('cancel')
    expect((await confirm()).paymentFailed).toHaveBeenCalled()
    expect(approve).toHaveBeenCalledTimes(1)
  })

  it.each<[string, Result<Outcome>]>([
    ['a refused order', { ok: false, error: { kind: 'conflict', code: 'cart-changed' } }],
    ['a failed payment', { ok: true, value: { state: 'failed', orderId: 7, total: money(1), extra: {} } }],
    ['a cancelled order', { ok: true, value: { state: 'cancelled', orderId: 7, total: money(1), extra: {} } }],
  ])('tells the wallet about %s', async (_name, outcome) => {
    const { click, confirm } = setup(outcome)
    await click()
    expect((await confirm()).paymentFailed).toHaveBeenCalled()
  })

  it('reports no failure if the shop breaks after the payment', async () => {
    const { approve, click, confirm } = setup()
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    approve.mockRejectedValueOnce(new Error('navigation'))
    await click()
    expect((await confirm()).paymentFailed).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it('sends no order without a payment method or for another button of Stripe', async () => {
    const broken = setup(paid, { error: { type: 'card_error' } })
    await broken.click()
    expect((await broken.confirm()).paymentFailed).toHaveBeenCalled()
    expect(broken.approve).not.toHaveBeenCalled()
    const other = setup()
    await other.click()
    expect((await other.confirm('link')).paymentFailed).toHaveBeenCalled()
    expect(other.approve).not.toHaveBeenCalled()
  })

  it('reports if the browser offers a wallet', async () => {
    const { report, fire } = setup()
    await fire('ready', { availablePaymentMethods: { applePay: false, googlePay: false, link: true } })
    expect(report).toHaveBeenLastCalledWith('unavailable')
    await fire('ready', { availablePaymentMethods: { applePay: false, googlePay: true } })
    expect(report).toHaveBeenLastCalledWith('ready')
  })

  it.each(['apple_pay', 'google_pay'])('blocks %s until Stripe accepts the latest cart', async (type) => {
    const { page, wallet, elements, click, confirm, approve } = setup()
    let finishFirst!: (result: {}) => void
    let finishLast!: (result: {}) => void
    const first = new Promise<{}>((resolve) => { finishFirst = resolve })
    const last = new Promise<{}>((resolve) => { finishLast = resolve })
    elements.update.mockReturnValueOnce(first).mockReturnValueOnce(last)
    page.cart = cartOf(2000)
    expect((await click()).reject).toHaveBeenCalled()
    wallet?.update()
    expect((await click()).reject).toHaveBeenCalled()
    await confirm(type)
    expect(approve).not.toHaveBeenCalled()
    page.cart = cartOf(1785, 'r2')
    wallet?.update()
    expect(elements.update).toHaveBeenCalledTimes(1)
    finishFirst({})
    await first
    expect((await click()).reject).toHaveBeenCalled()
    expect(elements.update).toHaveBeenCalledTimes(2)
    expect(elements.update).toHaveBeenLastCalledWith({ amount: 1785, currency: 'eur' })
    finishLast({})
    await vi.waitFor(async () => expect((await click()).resolve).toHaveBeenCalled())
    await confirm(type)
    expect(approve.mock.calls[0]?.[0].reviewed).toMatchObject({ revision: 'r2', total: money(1785) })
  })

  it.each(['error', 'rejection'])('disables the wallet after an update %s', async (failure) => {
    const { wallet, elements, click, confirm, approve, report } = setup()
    if (failure === 'error') elements.update.mockResolvedValueOnce({ error: {} })
    else elements.update.mockRejectedValueOnce(new Error('offline'))
    wallet?.update()
    await Promise.resolve()
    expect((await click()).reject).toHaveBeenCalled()
    await confirm()
    expect(approve).not.toHaveBeenCalled()
    expect(report).toHaveBeenCalledWith('failed')
  })

  it('follows the total of the cart', () => {
    const { page, wallet, elements } = setup()
    page.cart = cartOf(2000)
    wallet?.update()
    expect(elements.update).toHaveBeenCalledWith({ amount: 2000, currency: 'eur' })
  })

  it('refuses amounts that Stripe can read in another unit', () => {
    expect(walletAmount(money(1785))).toEqual({ amount: 1785, currency: 'eur' })
    expect(walletAmount(money(500, 'JPY', 0))).toEqual({ amount: 500, currency: 'jpy' })
    expect(walletAmount(money(500000, 'HUF', 2))).toEqual({ amount: 500000, currency: 'huf' })
    expect(walletAmount(money(500, 'MGA', 0))).toEqual({ amount: 500, currency: 'mga' })
    for (const total of [money(0), money(5000, 'HUF', 0), money(500, 'MGA', 2), money(500, 'COP', 0), money(18, 'EUR', 0), money(50000, 'JPY', 2), money(500, 'ISK', 0), money(1000, 'KWD', 3), money(500, 'UGX', 0), money(50000, 'UGX', 2)]) {
      expect(walletAmount(total)).toBeNull()
    }
  })
})

const good = (value: Cart): Result<Cart> => ({ ok: true, value })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
const details = {
  billingDetails: {
    email: 'test@example.com', name: '  A   B  C  ',
    address: { line1: 'Billing line', line2: 'Suite', city: 'Town', state: 'BE', postal_code: '12345', country: 'DE' },
  },
  shippingAddress: {
    name: 'D E',
    address: { line1: 'Shipping line', line2: null, city: 'Town', state: '', postal_code: '12345', country: 'DE' },
  },
}

function expressSetup() {
  const destination = vi.fn<NonNullable<WalletButtonOptions['express']>['destination']>().mockResolvedValue(good(cartOf(2000)))
  const customer = vi.fn<(input: Customer) => Promise<Result<Cart>>>().mockResolvedValue(good(cartOf(1785)))
  const chosen = cartOf(1900)
  const choose = vi.fn<NonNullable<WalletButtonOptions['express']>['choose']>().mockResolvedValue(good({
    ...chosen, rates: chosen.rates.map((rate) => ({ ...rate, selected: rate.id === 'other' })),
  }))
  const mocks = setup(paid, undefined, {
    locale: 'de', element: { paymentMethods: { link: 'auto', googlePay: 'always' } },
    express: { countries: ['DE'], destination, choose, customer },
  })
  const confirm = (fields: object = details) => mocks.confirm('apple_pay', fields)
  const change = (name = 'shippingaddresschange', address: object = {}) => {
    const event = {
      address: { ...details.shippingAddress.address, ...address },
      shippingRate: { id: 'other' },
      resolve: vi.fn(),
      reject: vi.fn(),
    }
    return { event, done: mocks.fire(name, event) }
  }
  return { ...mocks, confirm, change, destination, choose, customer }
}

describe('express wallet', () => {
  it('sets the locale and requests contact details and countries when it creates the element', async () => {
    const { click, elements, stripe } = expressSetup()
    expect(stripe.elements).toHaveBeenCalledWith(expect.objectContaining({ locale: 'de' }))
    expect(elements.create).toHaveBeenCalledWith('expressCheckout', expect.objectContaining({
      emailRequired: true, billingAddressRequired: true, shippingAddressRequired: true, allowedShippingCountries: ['DE'],
      paymentMethods: { googlePay: 'always', link: 'never', paypal: 'never', klarna: 'never', amazonPay: 'never' },
    }))
    expect((await click()).resolve).toHaveBeenCalledExactlyOnceWith({ shippingRates: [
      { id: 'parcel', displayName: 'Parcel', amount: 595 },
      { id: 'other', displayName: 'Other', amount: 476 },
    ] })
  })

  it('drops a state or postcode that WooCommerce does not know', async () => {
    const refused: Result<Cart> = { ok: false, error: { kind: 'validation', code: 'rest_invalid_param' } }
    const { change, click, confirm, destination, approve } = expressSetup()
    await click()
    destination.mockResolvedValueOnce(refused)
    const first = change('shippingaddresschange', { state: 'BE' })
    await first.done
    expect(destination.mock.calls.map(([input]) => input)).toEqual([
      { country: 'DE', city: 'Town', state: 'BE', postcode: '12345' }, { country: 'DE', city: 'Town', postcode: '12345' },
    ])
    expect(first.event.resolve).toHaveBeenCalledOnce()
    destination.mockReset().mockResolvedValueOnce(refused).mockResolvedValue(good(cartOf(2000)))
    const second = change('shippingaddresschange', { postal_code: '123' })
    await second.done
    expect(destination).toHaveBeenLastCalledWith({ country: 'DE' })
    expect(second.event.resolve).toHaveBeenCalledOnce()
    await confirm()
    expect(approve.mock.calls[0]?.[0].customer?.billing).toHaveProperty('state', 'BE')
  })

  it('reports a cart without a shipping rate as unavailable until it has one', async () => {
    const { page, wallet, report, fire } = expressSetup()
    page.cart = { ...cartOf(1785), rates: [] }
    await fire('ready', { availablePaymentMethods: { googlePay: true } })
    expect(report).toHaveBeenLastCalledWith('unavailable')
    page.cart = cartOf(1785)
    wallet?.update()
    expect(report).toHaveBeenLastCalledWith('ready')
  })

  it.each([
    ['another unit', money(1785, 'JPY')], ['nothing to pay', money(0)],
  ])('is unavailable while the cart has %s and works again later', async (_name, total) => {
    for (const { page, wallet, report, fire, click } of [setup(), expressSetup()]) {
      await fire('ready', { availablePaymentMethods: { googlePay: true } })
      page.cart = { ...cartOf(1785), total }
      wallet?.update()
      expect(report).toHaveBeenLastCalledWith('unavailable')
      expect((await click()).reject).toHaveBeenCalled()
      page.cart = cartOf(1785)
      wallet?.update()
      await vi.waitFor(async () => expect((await click()).resolve).toHaveBeenCalled())
      expect(report).toHaveBeenLastCalledWith('ready')
    }
  })

  it.each(['cancel', 'confirm'])('stays ready while the wallet is open and reports a useless cart after %s', async (end) => {
    for (const { page, wallet, report, fire, click } of [setup(), expressSetup()]) {
      await fire('ready', { availablePaymentMethods: { googlePay: true } })
      await click()
      page.cart = cartOf(0)
      wallet?.update()
      // A shop can remove the button now, and that would close the wallet.
      expect(report).toHaveBeenLastCalledWith('ready')
      await fire(end, { paymentFailed: vi.fn() })
      expect(report).toHaveBeenLastCalledWith('unavailable')
    }
  })

  it('opens again if Stripe never reported that the wallet closed', async () => {
    const { click, confirm, approve } = expressSetup()
    await click()
    expect((await click()).resolve).toHaveBeenCalledOnce()
    await confirm()
    expect(approve).toHaveBeenCalledOnce()
  })

  it('shows the new total after a lost close event and a changed cart', async () => {
    const { page, wallet, click, elements } = expressSetup()
    await click()
    page.cart = cartOf(2500, 'r2')
    wallet?.update()
    expect((await click()).reject).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(elements.update).toHaveBeenCalledWith({ amount: 2500, currency: 'eur' }))
    expect((await click()).resolve).toHaveBeenCalledOnce()
  })

  it('keeps a state again after WooCommerce accepted one', async () => {
    const { change, click, confirm, destination, approve } = expressSetup()
    await click()
    destination.mockResolvedValueOnce({ ok: false, error: { kind: 'validation', code: 'rest_invalid_param' } })
    await change('shippingaddresschange', { state: 'BE' }).done
    await change('shippingaddresschange', { state: 'DE-BE' }).done
    await confirm()
    expect(approve.mock.calls[0]?.[0].customer?.billing).toHaveProperty('state')
  })

  it.each([
    ['refused', 'DE-BE', 'BE'], ['accepted', 'BE', 'DE-BE'],
  ])('ignores an outdated address that WooCommerce %s when it drops states', async (answer, current, outdated) => {
    const refused: Result<Cart> = { ok: false, error: { kind: 'validation', code: 'rest_invalid_param' } }
    const { change, click, confirm, destination, approve } = expressSetup()
    const slow = deferred<Result<Cart>>()
    destination.mockImplementation(async ({ state }) => state === outdated ? slow.promise : state === 'BE' ? refused : good(cartOf(2000)))
    await click()
    const older = change('shippingaddresschange', { state: outdated })
    const newer = change('shippingaddresschange', { state: current })
    await newer.done
    expect(newer.event.resolve).toHaveBeenCalledOnce()
    const questions = destination.mock.calls.length
    slow.resolve(answer === 'refused' ? refused : good(cartOf(2000)))
    await older.done
    await confirm({ ...details, shippingAddress: { ...details.shippingAddress, address: { ...details.shippingAddress.address, state: current } } })
    expect(approve.mock.calls[0]?.[0].customer?.shipping.state).toBe(answer === 'refused' ? 'DE-BE' : undefined)
    // A second request for the old address would also quote the wrong place.
    expect(destination).toHaveBeenCalledTimes(questions)
  })

  it.each([{ needsShipping: false }, { packages: [] }, { packages: [0, 1] }, { rates: [] }])(
    'rejects a click for a cart without a usable shipping option (%j)', async (override) => {
      const { page, click, confirm, approve } = expressSetup()
      page.cart = { ...cartOf(1785), ...override }
      const event = await click()
      expect(event.reject).toHaveBeenCalled()
      expect(event.resolve).not.toHaveBeenCalled()
      expect((await confirm()).paymentFailed).toHaveBeenCalledWith({ reason: 'fail' })
      expect(approve).not.toHaveBeenCalled()
    },
  )

  it.each(['shippingaddresschange', 'shippingratechange'])('waits for Stripe after %s and submits its customer and reviewed cart', async (name) => {
    const { change, click, confirm, destination, choose, elements, approve, page, wallet } = expressSetup()
    await click()
    const update = deferred<{}>()
    elements.update.mockReturnValueOnce(update.promise)
    const changed = change(name)
    // The Nuxt watcher also runs while a write hides the cart and again when it returns.
    page.cart = null
    wallet?.update()
    await vi.waitFor(() => expect(elements.update).toHaveBeenCalledTimes(1))
    const amount = name === 'shippingaddresschange' ? 2000 : 1900
    page.cart = cartOf(amount)
    wallet?.update()
    expect(elements.update).toHaveBeenCalledExactlyOnceWith({ amount, currency: 'eur' })
    expect(changed.event.resolve).not.toHaveBeenCalled()
    update.resolve({})
    await changed.done
    expect(changed.event.resolve).toHaveBeenCalledOnce()
    if (name === 'shippingaddresschange') {
      expect(destination).toHaveBeenCalledExactlyOnceWith({ country: 'DE', city: 'Town', state: '', postcode: '12345' })
      expect(changed.event.resolve.mock.calls[0]?.[0].shippingRates[0].id).toBe('parcel')
    } else {
      expect(choose).toHaveBeenCalledExactlyOnceWith(0, 'other')
      expect(changed.event.resolve.mock.calls[0]?.[0].shippingRates[0].id).toBe('other')
    }
    expect((await confirm()).paymentFailed).not.toHaveBeenCalled()
    expect(approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      reviewed: { revision: 'r1', total: money(amount), rates: chosenRate(name === 'shippingaddresschange' ? 'parcel' : 'other') },
      customer: {
        billing: { firstName: 'A B', lastName: 'C', email: 'test@example.com',
          address1: 'Billing line', address2: 'Suite', city: 'Town', state: 'BE', postcode: '12345', country: 'DE' },
        shipping: { firstName: 'D', lastName: 'E', address1: 'Shipping line', city: 'Town', postcode: '12345', country: 'DE' },
      },
    }))
  })

  it('keeps the newest WooCommerce response when events complete out of order', async () => {
    const { change, click, confirm, destination, approve, elements } = expressSetup()
    const slow = deferred<Result<Cart>>()
    destination.mockReturnValueOnce(slow.promise)
    await click()
    const older = change()
    const newer = change('shippingratechange')
    await newer.done
    slow.resolve(good(cartOf(2500)))
    await older.done
    expect(older.event.reject).toHaveBeenCalledOnce()
    expect(older.event.resolve).not.toHaveBeenCalled()
    expect(newer.event.resolve).toHaveBeenCalledOnce()
    expect(elements.update).toHaveBeenCalledExactlyOnceWith({ amount: 1900, currency: 'eur' })
    await confirm()
    expect(approve.mock.calls[0]?.[0].reviewed.total).toEqual(money(1900))
  })

  it('serializes overlapping Stripe updates and reviews only the latest accepted total', async () => {
    const { change, click, confirm, elements, approve } = expressSetup()
    const first = deferred<{}>()
    elements.update.mockReturnValueOnce(first.promise)
    await click()
    const older = change()
    await vi.waitFor(() => expect(elements.update).toHaveBeenCalledWith({ amount: 2000, currency: 'eur' }))
    const newer = change('shippingratechange')
    await Promise.resolve()
    expect(elements.update).toHaveBeenCalledTimes(1)
    first.resolve({})
    await Promise.all([older.done, newer.done])
    expect(older.event.reject).toHaveBeenCalledOnce()
    expect(older.event.resolve).not.toHaveBeenCalled()
    expect(newer.event.resolve).toHaveBeenCalledOnce()
    expect(elements.update).toHaveBeenLastCalledWith({ amount: 1900, currency: 'eur' })
    await confirm()
    expect(approve.mock.calls[0]?.[0].reviewed.total).toEqual(money(1900))
  })

  it.each(['no rate', 'multiple packages', 'WooCommerce error', 'changed revision', 'rejected update'])(
    'sends no order after %s', async (failure) => {
      const { change, click, confirm, destination, elements, approve } = expressSetup()
      if (failure === 'no rate') destination.mockResolvedValueOnce(good({ ...cartOf(2000), rates: [] }))
      if (failure === 'multiple packages') destination.mockResolvedValueOnce(good({ ...cartOf(2000), packages: [0, 1] }))
      if (failure === 'WooCommerce error') destination.mockResolvedValueOnce({ ok: false, error: { code: 'offline', kind: 'transport' } })
      if (failure === 'changed revision') destination.mockResolvedValueOnce(good(cartOf(2000, 'r2')))
      if (failure === 'rejected update') elements.update.mockRejectedValueOnce(new Error('offline'))
      await click()
      const { done, event } = change()
      await done
      expect(event.reject).toHaveBeenCalledOnce()
      expect(event.resolve).not.toHaveBeenCalled()
      expect((await confirm()).paymentFailed).toHaveBeenCalledWith({ reason: 'fail' })
      expect(approve).not.toHaveBeenCalled()
    },
  )

  it('rejects a shipping change after 20 seconds and ignores the late reply', async () => {
    vi.useFakeTimers()
    try {
      const { change, click, confirm, destination, elements, approve } = expressSetup()
      const slow = deferred<Result<Cart>>()
      destination.mockReturnValueOnce(slow.promise)
      await click()
      const { event, done } = change()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(event.reject).toHaveBeenCalledOnce()
      slow.resolve(good(cartOf(2500)))
      await done
      expect(event.resolve).not.toHaveBeenCalled()
      expect(elements.update).not.toHaveBeenCalled()
      expect((await confirm()).paymentFailed).toHaveBeenCalledWith({ reason: 'fail' })
      expect(approve).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends no order if Stripe refuses the shipping rates', async () => {
    const { click, fire, confirm, approve } = expressSetup()
    await click()
    const reject = vi.fn()
    await fire('shippingaddresschange', {
      address: details.shippingAddress.address,
      resolve: () => { throw new Error('Stripe rejected the rates') },
      reject,
    })
    expect(reject).toHaveBeenCalledOnce()
    expect((await confirm()).paymentFailed).toHaveBeenCalledWith({ reason: 'fail' })
    expect(approve).not.toHaveBeenCalled()
  })

  it.each([cartOf(2000), cartOf(1785, 'r2')])('passes the reviewed cart to submit after an outside change (%j)', async (cart) => {
    const { click, confirm, page, wallet, approve, elements, customer } = expressSetup()
    customer.mockResolvedValueOnce(good(cart))
    approve.mockImplementationOnce(async ({ reviewed }) => reviewed.revision === page.cart?.revision
      && reviewed.total.amount === page.cart.total.amount
      ? paid : { ok: false, error: { code: 'cart-changed', kind: 'conflict' } })
    await click()
    page.cart = cart
    wallet?.update()
    expect(elements.update).not.toHaveBeenCalled()
    expect((await confirm()).paymentFailed).toHaveBeenCalledWith({ reason: 'fail' })
    expect(approve.mock.calls[0]?.[0].reviewed).toEqual({ revision: 'r1', total: money(1785), rates: chosenRate('parcel') })
  })

  it.each(['line1', 'country'])('rejects missing %s in either address', async (field) => {
    for (const [side, reason] of [['billingDetails', 'invalid_billing_address'], ['shippingAddress', 'invalid_shipping_address']] as const) {
      const { click, confirm, approve, stripe } = expressSetup()
      const missing = { ...details[side], address: { ...details[side].address, [field]: ' ' } }
      await click()
      expect((await confirm({ ...details, [side]: missing })).paymentFailed).toHaveBeenCalledWith({ reason })
      expect(stripe.createPaymentMethod).not.toHaveBeenCalled()
      expect(approve).not.toHaveBeenCalled()
    }
  })

  it.each(['billingDetails', 'shippingAddress'] as const)('reports a one-word name in %s before saving or making a payment method', async (side) => {
    const { click, confirm, approve, elements, customer } = expressSetup()
    await click()
    const event = await confirm({ ...details, [side]: { ...details[side], name: ' A ' } })
    expect(event.paymentFailed).toHaveBeenCalledWith({ reason: side === 'billingDetails' ? 'invalid_billing_address' : 'invalid_shipping_address' })
    expect(customer).not.toHaveBeenCalled()
    expect(elements.submit).not.toHaveBeenCalled()
    expect(approve).not.toHaveBeenCalled()
  })

  it.each(['DE', 'AT'])('retries an unknown billing state once before preparing payment with shipping in %s', async (country) => {
    const { click, confirm, customer, stripe, approve } = expressSetup()
    const saved = deferred<Result<Cart>>()
    customer.mockResolvedValueOnce({ ok: false, error: {
      kind: 'validation', code: 'rest_invalid_param', fields: { billing_address: 'Invalid state' },
    } }).mockReturnValueOnce(saved.promise)
    await click()
    const result = confirm({ ...details, shippingAddress: {
      ...details.shippingAddress, address: { ...details.shippingAddress.address, country, state: 'known' },
    } })
    expect(customer.mock.calls[0]?.[0].billing.state).toBe('BE')
    await Promise.resolve()
    expect(customer).toHaveBeenCalledTimes(2)
    expect(stripe.createPaymentMethod).not.toHaveBeenCalled()
    saved.resolve(good(cartOf(1785)))
    expect((await result).paymentFailed).not.toHaveBeenCalled()
    expect(customer).toHaveBeenCalledTimes(2)
    const retried = customer.mock.calls[1]?.[0]
    expect(retried?.billing).not.toHaveProperty('state')
    expect(retried?.shipping.state).toBe('known')
    expect(approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      customer: retried, reviewed: { revision: 'r1', total: money(1785), rates: chosenRate('parcel') },
    }))
  })

  it.each(['validation', 'transport'] as const)('stops before payment if saving the customer fails (%s)', async (kind) => {
    const { click, confirm, customer, stripe, approve } = expressSetup()
    customer.mockResolvedValue({ ok: false, error: { kind, code: 'test', fields: { billing_address: 'Invalid address' } } })
    await click()
    expect((await confirm()).paymentFailed).toHaveBeenCalledWith({ reason: kind === 'validation' ? 'invalid_billing_address' : 'fail' })
    expect(customer).toHaveBeenCalledTimes(kind === 'validation' ? 2 : 1)
    expect(stripe.createPaymentMethod).not.toHaveBeenCalled()
    expect(approve).not.toHaveBeenCalled()
  })

  it.each(['billing_address', 'shipping_address'] as const)('leaves city and postcode to WooCommerce and reports a refusal for %s', async (field) => {
    const { click, confirm, approve, customer } = expressSetup()
    const missing = { city: null, postal_code: null }
    const input = {
      billingDetails: { ...details.billingDetails, address: { ...details.billingDetails.address, ...missing } },
      shippingAddress: { ...details.shippingAddress, address: { ...details.shippingAddress.address, ...missing } },
    }
    await click()
    expect((await confirm(input)).paymentFailed).not.toHaveBeenCalled()
    expect(customer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      billing: expect.objectContaining({ state: 'BE', city: '', postcode: '' }),
      shipping: expect.objectContaining({ city: '', postcode: '' }),
    }))

    await click()
    approve.mockResolvedValueOnce({
      ok: false, error: { kind: 'validation', code: 'woocommerce_rest_invalid_address', fields: { [field]: 'Required' } },
    })
    const reason = field === 'billing_address' ? 'invalid_billing_address' : 'invalid_shipping_address'
    expect((await confirm(input)).paymentFailed).toHaveBeenCalledWith({ reason })
  })

  it('rejects missing email before preparing payment', async () => {
    const { click, confirm, approve, elements } = expressSetup()
    await click()
    const withoutEmail = { ...details, billingDetails: { ...details.billingDetails, email: undefined } }
    expect((await confirm(withoutEmail)).paymentFailed).toHaveBeenCalledWith({ reason: 'invalid_billing_address' })
    expect(elements.submit).not.toHaveBeenCalled()
    expect(approve).not.toHaveBeenCalled()
  })
})
