import type { Cart, Money } from '@tresen/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, shallowRef } from 'vue'
import { useTresenCard } from '../src/runtime/card.ts'
import { useTresenWallet } from '../src/runtime/wallet.ts'

const hooks = vi.hoisted(() => ({
  mount: vi.fn<(load: () => void | Promise<void>) => void>(),
  unmount: vi.fn<(destroy: () => void) => void>(),
  openStripe: vi.fn(),
  useNuxtApp: vi.fn(),
}))
vi.mock('vue', async (importOriginal) => ({
  ...await importOriginal<typeof import('vue')>(),
  onMounted: hooks.mount,
  onBeforeUnmount: hooks.unmount,
}))
vi.mock('nuxt/app', () => ({
  useRuntimeConfig: () => ({ public: { tresen: { stripeKey: '' } } }),
  useNuxtApp: hooks.useNuxtApp,
}))
vi.mock('../src/runtime/stripe.ts', () => ({ openStripe: hooks.openStripe, PATIENCE_MS: 1000 }))

beforeEach(() => { vi.clearAllMocks() })

function mockStripe() {
  const events = new Map<string, (event: unknown) => void | Promise<void>>()
  const field = {
    on: (name: string, handler: (event: unknown) => void | Promise<void>) => events.set(name, handler),
    mount: vi.fn(), unmount: vi.fn(), destroy: vi.fn(),
  }
  const elements = { create: vi.fn(() => field), update: vi.fn(async () => ({})) }
  const stripe = { elements: vi.fn(() => elements) }
  hooks.openStripe.mockResolvedValue(stripe)
  return { field, stripe, elements, fire: (name: string, event?: object) => events.get(name)?.(event) }
}

describe('Stripe composables', () => {
  it('passes card options and only keeps a mounted, complete field complete', async () => {
    const { field, stripe, elements, fire } = mockStripe()
    const target = {} as HTMLElement
    const container = shallowRef<HTMLElement | null>(target)
    const scope = effectScope()
    const card = scope.run(() => useTresenCard(container, { locale: 'de', element: { hidePostalCode: true } }))!
    try {
      expect(card.complete.value).toBe(false)
      await hooks.mount.mock.lastCall?.[0]()
      expect(stripe.elements).toHaveBeenCalledExactlyOnceWith({ locale: 'de' })
      expect(elements.create).toHaveBeenCalledExactlyOnceWith('card', { hidePostalCode: true, disableLink: true })
      expect(field.mount).toHaveBeenCalledWith(target)
      await fire('ready')
      expect(card.complete.value).toBe(false)
      await fire('change', { complete: true, empty: false })
      expect(card.complete.value).toBe(true)
      await fire('change', { complete: false, empty: true })
      expect(card.complete.value).toBe(false)
      await fire('change', { complete: true, empty: false })
      container.value = null
      await nextTick()
      expect(field.unmount).toHaveBeenCalledOnce()
      expect(card.complete.value).toBe(false)
      await fire('change', { complete: true, empty: false })
      expect(card.complete.value).toBe(false)
      container.value = target
      await nextTick()
      await fire('change', { complete: true, empty: false })
      expect(card.complete.value).toBe(true)
    } finally {
      hooks.unmount.mock.lastCall?.[0]()
      scope.stop()
    }
    expect(field.destroy).toHaveBeenCalledOnce()
    expect(card.complete.value).toBe(false)
  })

  it.each([true, { countries: ['DE'] }] as const)('wires express options and cart writes (%j)', async (mode) => {
    const { stripe, elements, fire } = mockStripe()
    const money = (amount: number) => ({ amount, currency: 'EUR', minorUnit: 2 }) as Money
    const cart = shallowRef<Cart>({
      revision: 'r1', total: money(2000), needsShipping: true, packages: ['parcel'],
      rates: [{ packageId: 'parcel', id: 'rate', name: 'Parcel', selected: true, cost: { net: money(500), tax: money(95) } }],
      items: [], coupons: [], needsPayment: true, gateways: [], issues: [], shipping: null,
      subtotal: { net: money(2000), tax: money(0) }, discount: { net: money(0), tax: money(0) },
      fees: { net: money(0), tax: money(0) }, tax: money(0),
    })
    const pending = ref(false)
    const updateCart = async () => {
      pending.value = true
      await nextTick()
      cart.value = { ...cart.value, total: money(2500) }
      pending.value = false
      return { ok: true, value: cart.value }
    }
    const destination = vi.fn(updateCart)
    const shipping = vi.fn(updateCart)
    hooks.useNuxtApp.mockReturnValue({ $tresen: { cart: { cart, pending, destination, shipping }, checkout: { open: ref(false) } } })
    const express = mode === true ? true : { countries: [...mode.countries] }
    const scope = effectScope()
    scope.run(() => useTresenWallet(shallowRef({} as HTMLElement), vi.fn(), { express, locale: 'de', element: { buttonHeight: 40 } }))
    try {
      await hooks.mount.mock.lastCall?.[0]()
      expect(stripe.elements).toHaveBeenCalledWith(expect.objectContaining({ locale: 'de' }))
      expect(elements.create).toHaveBeenCalledWith('expressCheckout', expect.objectContaining({
        buttonHeight: 40, shippingAddressRequired: true, ...(mode !== true && { allowedShippingCountries: ['DE'] }),
      }))
      const event = { resolve: vi.fn(), reject: vi.fn() }
      await fire('click', event)
      await fire('shippingaddresschange', { ...event, address: { country: 'DE', city: 'Town', state: '', postal_code: '12345' } })
      expect(destination).toHaveBeenCalledExactlyOnceWith({ country: 'DE', city: 'Town', state: '', postcode: '12345' })
      expect(elements.update).toHaveBeenCalledExactlyOnceWith({ amount: 2500, currency: 'eur' })
      await fire('shippingratechange', { ...event, shippingRate: { id: 'rate' } })
      expect(shipping).toHaveBeenCalledExactlyOnceWith('parcel', 'rate')
      expect(elements.update).toHaveBeenCalledTimes(2)
      expect(event.reject).not.toHaveBeenCalled()
    } finally {
      hooks.unmount.mock.lastCall?.[0]()
      scope.stop()
    }
  })
})
