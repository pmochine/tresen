import type {
  Cart, CartApi, CheckoutInput, CheckoutState, Client, Outcome, Result, SessionStorage, TresenError,
} from '@tresen/core'
import { computed, ref, shallowRef } from 'vue'
import type { OrderMemory } from './order-ref.ts'

/** The browser part. The server has none, because a cart belongs to one visitor. */
export interface Browser {
  client: Client
  storage: SessionStorage
  orders: OrderMemory
}

export function createState(browser: Browser | null) {
  const cart = shallowRef<Cart | null>(null)
  const cartError = shallowRef<TresenError | null>(null)
  const writes = ref(0)
  const state = ref<CheckoutState>('idle')
  const open = ref(false)
  const outcome = shallowRef<Outcome | null>(null)
  const checkoutError = shallowRef<TresenError | null>(null)
  const orderOutcome = shallowRef<Outcome | null>(null)
  const orderError = shallowRef<TresenError | null>(null)
  browser?.client.checkout.subscribe((next) => { state.value = next })

  function need(): Browser {
    if (!browser) throw new Error('Tresen works only in the browser. Call this in onMounted() or in an event handler.')
    return browser
  }

  async function track(task: (api: CartApi) => Promise<Result<Cart>>): Promise<Result<Cart>> {
    const { cart: api } = need().client
    writes.value += 1
    try {
      const result = await task(api)
      cartError.value = result.ok ? null : result.error
      const latest = result.ok ? result.value : result.error.cart
      if (latest) cart.value = latest
      return result
    } finally {
      writes.value -= 1
    }
  }

  /** Reads the shared session again, for example after another tab changed it. */
  async function sync(): Promise<void> {
    const session = await need().storage.read().catch(() => undefined)
    if (session === undefined) return
    open.value = session?.attempt !== undefined
    if (!session) {
      cart.value = null
      cartError.value = null
    }
    else if (!session.attempt) await track((api) => api.get())
  }

  async function run<T extends Outcome | null>(task: () => Promise<Result<T>>): Promise<Result<T>> {
    const { storage, orders } = need()
    // Another tab can have placed this order. After this task, the session no longer names it.
    const before = await storage.read().catch(() => null)
    if (before?.attempt?.ref) orders.remember(before.attempt.ref)
    const result = await task()
    // A second click must not replace the result of the first one.
    if (!result.ok && result.error.code === 'checkout-active') return result
    outcome.value = result.ok ? result.value : null
    checkoutError.value = result.ok ? null : result.error
    await sync()
    return result
  }

  return {
    sync,
    cart: {
      cart, error: cartError, pending: computed(() => writes.value > 0),
      refresh: () => track((api) => api.get()),
      add: (...input: Parameters<CartApi['add']>) => track((api) => api.add(...input)),
      update: (...input: Parameters<CartApi['update']>) => track((api) => api.update(...input)),
      remove: (...input: Parameters<CartApi['remove']>) => track((api) => api.remove(...input)),
      customer: (...input: Parameters<CartApi['customer']>) => track((api) => api.customer(...input)),
      destination: (...input: Parameters<CartApi['destination']>) => track((api) => api.destination(...input)),
      shipping: (...input: Parameters<CartApi['shipping']>) => track((api) => api.shipping(...input)),
      applyCoupon: (...input: Parameters<CartApi['applyCoupon']>) => track((api) => api.applyCoupon(...input)),
      removeCoupon: (...input: Parameters<CartApi['removeCoupon']>) => track((api) => api.removeCoupon(...input)),
    },
    checkout: {
      state, open, outcome, error: checkoutError,
      submit: ({ customer, payment, reviewed }: CheckoutInput) => {
        // The page can change these objects while `run` reads the storage. Copies also work for reactive objects.
        const input = {
          customer: { billing: { ...customer.billing }, shipping: { ...customer.shipping } }, payment,
          reviewed: { revision: reviewed.revision, total: { ...reviewed.total } },
        }
        return run(() => need().client.checkout.submit(input))
      },
      recover: () => run(() => need().client.checkout.recover()),
      cancel: () => run(() => need().client.checkout.cancel()),
    },
    order: {
      outcome: orderOutcome, error: orderError,
      /** Checks the order of this tab or recovers an open checkout if the reference is missing. */
      async load(): Promise<Result<Outcome> | null> {
        const { client, orders, storage } = need()
        const ref = orders.read()
        if (!ref && !(await storage.read().catch(() => null))?.attempt) return null
        const result = ref ? await client.checkout.verify(ref) : await run(() => client.checkout.recover())
        if (!result.ok && result.error.code === 'checkout-active') return result
        orderOutcome.value = result.ok ? result.value : null
        orderError.value = result.ok ? null : result.error
        if (ref) await sync()
        if (!result.ok) return result
        return result.value === null ? null : { ok: true, value: result.value }
      },
    },
  }
}

export type TresenState = ReturnType<typeof createState>
