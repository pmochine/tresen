import type { Card, Shop, ShopState } from '@tresen/browser'
import { INITIAL_STATE } from '@tresen/browser'
import { beforeEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, shallowRef } from 'vue'
import { useTresenCard } from '../src/runtime/card.ts'
import { createState } from '../src/runtime/state.ts'
import { useTresenWallet } from '../src/runtime/wallet.ts'

const mocks = vi.hoisted(() => ({
  mount: vi.fn<(run: () => void) => void>(),
  unmount: vi.fn<(run: () => void) => void>(),
  createCard: vi.fn(),
  createWallet: vi.fn(),
  shop: {},
}))
vi.mock('vue', async (importOriginal) => ({
  ...await importOriginal<typeof import('vue')>(),
  onMounted: mocks.mount,
  onBeforeUnmount: mocks.unmount,
}))
vi.mock('nuxt/app', () => ({
  useRuntimeConfig: () => ({ public: { tresen: { stripeKey: 'pk_test_example' } } }),
  useNuxtApp: () => ({ $tresen: { shop: mocks.shop } }),
}))
vi.mock('@tresen/browser', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tresen/browser')>(),
  createCard: mocks.createCard,
  createWallet: mocks.createWallet,
}))

beforeEach(() => { vi.clearAllMocks() })
const element = () => ({}) as HTMLElement

it('turns the state of the shop into refs', () => {
  let tell: (state: ShopState) => void = () => {}
  const add = vi.fn()
  const shop = { get: () => INITIAL_STATE, subscribe: (listener: typeof tell) => { tell = listener }, cart: { add }, checkout: {}, order: {} }
  const state = createState(shop as unknown as Shop)
  tell({ ...INITIAL_STATE, checkout: { ...INITIAL_STATE.checkout, open: true, state: 'challenging' } })
  expect(state.checkout.open.value).toBe(true)
  expect(state.checkout.state.value).toBe('challenging')
  expect(state.cart.cart.value).toBeNull()
  expect(state.cart.add).toBe(add)
})

it('follows the element of the card field and throws the field away with the component', async () => {
  let tell: Parameters<Card['subscribe']>[0] = () => {}
  const field = { mount: vi.fn(), destroy: vi.fn(), payment: vi.fn(() => 'payment'), subscribe: (listener: typeof tell) => { tell = listener } }
  mocks.createCard.mockReturnValue(field)
  const first = element()
  const container = shallowRef<HTMLElement | null>(first)
  const scope = effectScope()
  const card = scope.run(() => useTresenCard(container, { locale: 'de' }))!
  expect(card.payment()).toBeNull()
  mocks.mount.mock.lastCall?.[0]()
  expect(mocks.createCard).toHaveBeenCalledExactlyOnceWith('pk_test_example', { locale: 'de' })
  expect(field.mount).toHaveBeenLastCalledWith(first)
  tell({ status: 'ready', message: 'text', complete: true })
  expect([card.status.value, card.message.value, card.complete.value]).toEqual(['ready', 'text', true])
  expect(card.payment()).toBe('payment')
  container.value = null
  await nextTick()
  expect(field.mount).toHaveBeenLastCalledWith(null)
  mocks.unmount.mock.lastCall?.[0]()
  expect(field.destroy).toHaveBeenCalledOnce()
  expect(card.payment()).toBeNull()
  scope.stop()
})

it('creates a new wallet button for a new element', async () => {
  const wallets = [0, 1].map(() => ({ subscribe: vi.fn(), destroy: vi.fn() }))
  mocks.createWallet.mockReturnValueOnce(wallets[0]).mockReturnValueOnce(wallets[1])
  const [first, second, approve] = [element(), element(), vi.fn()]
  const container = shallowRef<HTMLElement | null>(first)
  const scope = effectScope()
  scope.run(() => {
    useTresenWallet(container, approve, { express: true })
    mocks.mount.mock.lastCall?.[0]()
  })
  expect(mocks.createWallet).toHaveBeenCalledExactlyOnceWith(mocks.shop, 'pk_test_example', first, approve, { express: true })
  container.value = second
  await nextTick()
  expect(wallets[0]?.destroy).toHaveBeenCalledOnce()
  expect(mocks.createWallet).toHaveBeenLastCalledWith(mocks.shop, 'pk_test_example', second, approve, { express: true })
  mocks.unmount.mock.lastCall?.[0]()
  expect(wallets[1]?.destroy).toHaveBeenCalledOnce()
  scope.stop()
})
