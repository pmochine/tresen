import type { Outcome, Result } from '@tresen/core'
import { createObservable, type Observable } from './observable.ts'
import type { Shop } from './shop.ts'
import { openStripe, PATIENCE_MS } from './stripe.ts'
import { createWalletButton, type WalletApproval, type WalletButton, type WalletButtonOptions, type WalletStatus } from './wallet-button.ts'

export interface WalletOptions extends Pick<WalletButtonOptions, 'locale' | 'element'> {
  express?: true | { countries?: string[] }
}

export interface WalletState {
  readonly status: WalletStatus
}

export interface Wallet extends Observable<WalletState> {
  destroy(): void
}

export const INITIAL_WALLET: WalletState = { status: 'loading' }

/**
 * Shows Apple Pay and Google Pay in `element`. Express mode collects the address and shipping
 * method in the wallet. `approve` must return the result of `submit()`.
 */
export function createWallet(
  shop: Pick<Shop, 'get' | 'subscribe' | 'cart'>,
  stripeKey: string,
  element: HTMLElement,
  approve: (approval: WalletApproval) => Promise<Result<Outcome>>,
  options: WalletOptions = {},
): Wallet {
  const store = createObservable<WalletState>(INITIAL_WALLET)
  const { customer, destination, shipping } = shop.cart
  let stripe: Awaited<ReturnType<typeof openStripe>> = null
  let button: WalletButton | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let queued = false
  let gone = false

  function current() {
    const { cart: { cart, pending }, checkout: { open } } = shop.get()
    return open || pending ? null : cart
  }

  function report(status: WalletStatus): void {
    clearTimeout(timer)
    if (!gone) store.set({ status })
  }

  function startTimer(): void {
    clearTimeout(timer)
    timer = setTimeout(() => report('failed'), PATIENCE_MS)
  }

  // While the cart is locked, this waits for the next change.
  function show(): void {
    if (button || gone || !stripe || !current()) return
    startTimer()
    try {
      button = createWalletButton({
        stripe, approve, report,
        ...(options.element && { element: options.element }),
        ...(options.locale && { locale: options.locale }),
        ...(options.express && { express: {
          ...(options.express === true ? {} : options.express),
          customer,
          destination,
          choose: shipping,
        } }),
        cart: current,
      })
      if (button) button.mount(element)
      else report('unavailable')
    } catch (error) {
      report('failed')
      console.error(error)
    }
  }

  async function load(): Promise<void> {
    startTimer()
    try {
      stripe = await openStripe(stripeKey)
      if (gone) return
      if (stripe && !current()) clearTimeout(timer)
      show()
    } catch (error) {
      report('failed')
      console.error(error)
    }
  }

  let seen = shop.get()
  // One action changes the state several times. The button needs only the last one.
  const stop = shop.subscribe((state) => {
    if (state.cart === seen.cart && state.checkout.open === seen.checkout.open) return
    seen = state
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (gone) return
      if (button) button.update()
      else show()
    })
  })
  void load()

  return {
    get: store.get,
    subscribe: store.subscribe,
    destroy() {
      gone = true
      stop()
      clearTimeout(timer)
      button?.destroy()
      button = null
    },
  }
}
