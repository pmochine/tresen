import type { Cart, Money } from '@tresen/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCard } from '../src/card.ts'
import { createObservable } from '../src/observable.ts'
import { INITIAL_STATE, type Shop, type ShopState } from '../src/shop.ts'
import { createWallet } from '../src/wallet.ts'

const { openStripe } = vi.hoisted(() => ({ openStripe: vi.fn() }))
vi.mock('../src/stripe.ts', () => ({ openStripe, PATIENCE_MS: 1000 }))

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { vi.useRealTimers() })

function mockStripe() {
  const events = new Map<string, (event: unknown) => void | Promise<void>>()
  const field = {
    on: (name: string, handler: (event: unknown) => void | Promise<void>) => events.set(name, handler),
    mount: vi.fn(), unmount: vi.fn(), destroy: vi.fn(),
  }
  const elements = { create: vi.fn(() => field), update: vi.fn(async () => ({})) }
  const stripe = { elements: vi.fn(() => elements) }
  openStripe.mockResolvedValue(stripe)
  return { field, stripe, elements, fire: (name: string, event?: object) => events.get(name)?.(event) }
}

/** Lets promises finish that the code under test does not return. */
const settle = () => new Promise((resolve) => { setTimeout(resolve) })
const target = {} as HTMLElement

describe('card', () => {
  it('passes the options and only keeps a mounted, complete field complete', async () => {
    const { field, stripe, elements, fire } = mockStripe()
    const card = createCard('', { locale: 'de', element: { hidePostalCode: true } })
    card.mount(target)
    expect(card.get()).toEqual({ status: 'loading', message: '', complete: false })
    await settle()
    expect(stripe.elements).toHaveBeenCalledExactlyOnceWith({ locale: 'de' })
    expect(elements.create).toHaveBeenCalledExactlyOnceWith('card', { hidePostalCode: true, disableLink: true })
    expect(field.mount).toHaveBeenCalledExactlyOnceWith(target)
    expect(card.payment()).toBeNull()
    await fire('ready')
    expect(card.get()).toMatchObject({ status: 'ready', complete: false })
    expect(card.payment()?.gateway).toBe('stripe')
    await fire('change', { complete: true, empty: false })
    expect(card.get().complete).toBe(true)
    await fire('change', { complete: false, empty: true })
    expect(card.get().complete).toBe(false)
    await fire('change', { complete: true, empty: false })
    card.mount(null)
    expect(field.unmount).toHaveBeenCalledOnce()
    expect(card.get().complete).toBe(false)
    await fire('change', { complete: true, empty: false })
    expect(card.get().complete).toBe(false)
    card.mount(target)
    await fire('change', { complete: true, empty: false })
    expect(card.get().complete).toBe(true)
    card.destroy()
    expect(field.destroy).toHaveBeenCalledOnce()
    expect(card.get().complete).toBe(false)
    expect(card.payment()).toBeNull()
  })

  it('reports a slow Stripe and still becomes ready', async () => {
    vi.useFakeTimers()
    const { fire } = mockStripe()
    const card = createCard('')
    await vi.advanceTimersByTimeAsync(1000)
    expect(card.get().status).toBe('failed')
    await fire('ready')
    expect(card.get().status).toBe('ready')
  })

  it('creates no field after the page threw the card away', async () => {
    const { stripe } = mockStripe()
    createCard('').destroy()
    await settle()
    expect(stripe.elements).not.toHaveBeenCalled()
  })
})

describe('wallet', () => {
  const money = (amount: number) => ({ amount, currency: 'EUR', minorUnit: 2 }) as Money
  const zero = { net: money(0), tax: money(0) }
  const cartOf = (amount: number): Cart => ({
    revision: 'r1', total: money(amount), needsShipping: true, packages: ['parcel'],
    rates: [{ packageId: 'parcel', id: 'rate', name: 'Parcel', selected: true, cost: { net: money(500), tax: money(95) } }],
    items: [], coupons: [], needsPayment: true, gateways: [], issues: [], shipping: null,
    subtotal: { net: money(amount), tax: money(0) }, discount: zero, fees: zero, tax: money(0),
  })

  function mockShop(cart: Cart | null) {
    const store = createObservable<ShopState>({ ...INITIAL_STATE, cart: { cart, error: null, pending: false } })
    const change = (next: Partial<ShopState['cart']>) => store.set({ ...store.get(), cart: { ...store.get().cart, ...next } })
    const write = async () => {
      change({ pending: true })
      await Promise.resolve()
      change({ cart: cartOf(2500) })
      change({ pending: false })
      return { ok: true, value: store.get().cart.cart }
    }
    const actions = { destination: vi.fn(write), shipping: vi.fn(write), customer: vi.fn(write) }
    const shop = { get: store.get, subscribe: store.subscribe, cart: actions } as unknown as Shop
    return { shop, actions, change }
  }

  it.each([true, { countries: ['DE'] }] as const)('wires express options and cart writes (%j)', async (mode) => {
    const { stripe, elements, fire } = mockStripe()
    const { shop, actions } = mockShop(cartOf(2000))
    const express = mode === true ? true : { countries: [...mode.countries] }
    const wallet = createWallet(shop, '', target, vi.fn(), { express, locale: 'de', element: { buttonHeight: 40 } })
    await settle()
    expect(stripe.elements).toHaveBeenCalledWith(expect.objectContaining({ locale: 'de' }))
    expect(elements.create).toHaveBeenCalledWith('expressCheckout', expect.objectContaining({
      buttonHeight: 40, shippingAddressRequired: true, ...(mode !== true && { allowedShippingCountries: ['DE'] }),
    }))
    const event = { resolve: vi.fn(), reject: vi.fn() }
    await fire('click', event)
    await fire('shippingaddresschange', { ...event, address: { country: 'DE', city: 'Town', state: '', postal_code: '12345' } })
    expect(actions.destination).toHaveBeenCalledExactlyOnceWith({ country: 'DE', city: 'Town', state: '', postcode: '12345' })
    expect(elements.update).toHaveBeenCalledExactlyOnceWith({ amount: 2500, currency: 'eur' })
    await fire('shippingratechange', { ...event, shippingRate: { id: 'rate' } })
    expect(actions.shipping).toHaveBeenCalledExactlyOnceWith('parcel', 'rate')
    expect(elements.update).toHaveBeenCalledTimes(2)
    expect(event.reject).not.toHaveBeenCalled()
    wallet.destroy()
  })

  it('waits for the first cart, updates once per action and ends with the page', async () => {
    const { field, elements, fire } = mockStripe()
    const { shop, actions, change } = mockShop(null)
    const wallet = createWallet(shop, '', target, vi.fn())
    await settle()
    expect(elements.create).not.toHaveBeenCalled()
    change({ cart: cartOf(2000) })
    await settle()
    expect(field.mount).toHaveBeenCalledExactlyOnceWith(target)
    await fire('ready', { availablePaymentMethods: { googlePay: true } })
    expect(wallet.get().status).toBe('ready')
    await actions.shipping()
    await settle()
    expect(elements.update).toHaveBeenCalledExactlyOnceWith({ amount: 2500, currency: 'eur' })
    wallet.destroy()
    expect(field.destroy).toHaveBeenCalledOnce()
    change({ cart: cartOf(3000) })
    await settle()
    expect(elements.update).toHaveBeenCalledOnce()
  })
})
