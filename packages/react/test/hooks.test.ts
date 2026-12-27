// @vitest-environment happy-dom
import { act, createElement, StrictMode, useInsertionEffect, type ReactNode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TresenProvider, useTresenCard, useTresenCart, useTresenCheckout, useTresenOrder, useTresenWallet } from '../src/index.ts'

const { openCard, openWallet } = vi.hoisted(() => ({ openCard: vi.fn(), openWallet: vi.fn() }))
vi.mock('@tresen/browser', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tresen/browser')>(),
  createCard: openCard,
  createWallet: openWallet,
}))

const SESSION = JSON.stringify({ id: 's', token: 't', revision: '1', cartRevision: 'c', attempt: { id: 'a', revision: 'c', gateway: 'bacs' } })
let page: HTMLElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  page = document.body.appendChild(document.createElement('div'))
})
afterEach(() => {
  page.remove()
  vi.unstubAllGlobals()
})

const wrap = (child: ReactNode, backend = 'https://wp.example') =>
  createElement(StrictMode, null, createElement(TresenProvider, { backend, stripeKey: 'pk_test_example' }, child))

it('needs the provider', () => {
  const Lost = () => { useTresenCart(); return null }
  expect(() => renderToString(createElement(Lost))).toThrow('<TresenProvider>')
})

it('hydrates the page of the server first and then shows the open payment', async () => {
  const seen: boolean[] = []
  function Status() {
    const { open } = useTresenCheckout()
    seen.push(open)
    return createElement('p', null, open ? 'open' : 'free')
  }
  page.innerHTML = renderToString(wrap(createElement(Status)))
  expect(page.textContent).toBe('free')
  localStorage.setItem('tresen:session', SESSION)
  seen.length = 0
  const problem = vi.fn()
  const root = await act(async () => hydrateRoot(page, wrap(createElement(Status)), { onRecoverableError: problem }))
  expect(seen[0]).toBe(false)
  expect(page.textContent).toBe('open')
  expect(problem).not.toHaveBeenCalled()
  await act(async () => root.unmount())
})

it.each(['dirty', 'clean'])('tells the router that the key left the address, also if the router shows a %s one', async (when) => {
  const dirty = '/checkout/complete#tresen_order=7&tresen_key=wc_order_secret'
  history.replaceState({ __NA: true, kept: 1 }, '', dirty)
  const root = createRoot(page)
  function Router() {
    // Next.js writes the address that it read at the start, with the key.
    if (when === 'dirty') useInsertionEffect(() => { history.replaceState({ __NA: true, kept: 1 }, '', dirty) }, [])
    return null
  }
  const replace = vi.spyOn(history, 'replaceState')
  await act(async () => root.render(wrap(createElement(Router), `https://${when}.example`)))
  expect(location.href).not.toContain('tresen_key')
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 5) }) })
  const [state, , address] = replace.mock.lastCall!
  expect(state).toEqual({ kept: 1 })
  expect(String(address)).toMatch(/\/checkout\/complete$/)
  expect(sessionStorage.getItem('tresen:order')).toContain('wc_order_secret')
  replace.mockRestore()
  await act(async () => root.unmount())
})

it('keeps one shop when React creates the provider again', async () => {
  const actions = new Set<unknown>()
  function Collect() { actions.add(useTresenCheckout().submit); return null }
  for (let round = 0; round < 2; round += 1) {
    const root = createRoot(page)
    await act(async () => root.render(wrap(createElement(Collect))))
    await act(async () => root.unmount())
  }
  expect(actions.size).toBe(1)
})

it('renders only what uses the changed part', async () => {
  const renders = { cart: 0, order: 0 }
  function CartPart() { useTresenCart(); renders.cart += 1; return null }
  function OrderPart() {
    const { load } = useTresenOrder()
    renders.order += 1
    return createElement('button', { onClick: () => { void load() } })
  }
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
  const root = createRoot(page)
  await act(async () => root.render(wrap([createElement(CartPart, { key: 1 }), createElement(OrderPart, { key: 2 })], 'https://parts.example')))
  const before = { ...renders }
  localStorage.setItem('tresen:session', SESSION)
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: null })) })
  expect(renders).toEqual(before)
  await act(async () => root.unmount())
})

it('creates one living card field per element and passes on its payment', async () => {
  const cards: { mount: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }[] = []
  openCard.mockImplementation(() => {
    const card = {
      mount: vi.fn(), destroy: vi.fn(), payment: () => 'payment',
      subscribe: (listener: (state: object) => void) => { listener({ status: 'ready', message: '', complete: true }); return () => {} },
    }
    cards.push(card)
    return card
  })
  let hook: ReturnType<typeof useTresenCard> | undefined
  function Field() {
    hook = useTresenCard({ locale: 'de' })
    return createElement('div', { ref: hook.ref }, hook.status)
  }
  const root = createRoot(page)
  await act(async () => root.render(wrap(createElement(Field))))
  expect(openCard).toHaveBeenLastCalledWith('pk_test_example', { locale: 'de' })
  expect(cards.filter(({ destroy }) => !destroy.mock.calls.length)).toHaveLength(1)
  expect(cards.at(-1)?.mount).toHaveBeenCalledExactlyOnceWith(page.firstChild)
  expect(page.textContent).toBe('ready')
  expect(hook?.payment()).toBe('payment')
  await act(async () => root.unmount())
  expect(cards.every(({ destroy }) => destroy.mock.calls.length === 1)).toBe(true)
  expect(hook?.payment()).toBeNull()
})

it('asks the newest page to approve a wallet payment', async () => {
  openWallet.mockReturnValue({ subscribe: () => () => {}, destroy: vi.fn() })
  const approve = [vi.fn(), vi.fn()]
  function Button({ round }: { round: 0 | 1 }) {
    const { ref } = useTresenWallet(approve[round]!)
    return createElement('div', { ref })
  }
  const root = createRoot(page)
  await act(async () => root.render(wrap(createElement(Button, { round: 0 }))))
  const created = openWallet.mock.calls.length
  await act(async () => root.render(wrap(createElement(Button, { round: 1 }))))
  expect(openWallet).toHaveBeenCalledTimes(created)
  openWallet.mock.lastCall?.[3]({ payment: 'x' })
  expect(approve[0]).not.toHaveBeenCalled()
  expect(approve[1]).toHaveBeenCalledExactlyOnceWith({ payment: 'x' })
  await act(async () => root.unmount())
})
