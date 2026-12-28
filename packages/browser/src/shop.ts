import {
  createClient, type Cart, type CartApi, type CheckoutInput, type CheckoutState, type Client, type Outcome, type Result,
  type SessionStorage, type TresenError,
} from '@tresen/core'
import { createObservable, type Observable } from './observable.ts'
import { createOrderMemory, takeReturn, type OrderMemory } from './order-ref.ts'
import { createBrowserStorage, fingerprint, SESSION_KEY } from './storage.ts'

/** The browser part. The server has none, because a cart belongs to one visitor. */
export interface Browser {
  client: Client
  storage: SessionStorage
  orders: OrderMemory
}

export interface ShopState {
  /** `cart` is null on the server and until the first item is in it. */
  readonly cart: { readonly cart: Cart | null; readonly error: TresenError | null; readonly pending: boolean }
  /**
   * `open` is true from the click on `submit()` until the payment is finished, also if it belongs to
   * another tab or if the page was reloaded.
   */
  readonly checkout: {
    readonly state: CheckoutState
    readonly open: boolean
    readonly outcome: Outcome | null
    readonly error: TresenError | null
  }
  /** The last order of this tab. It is null until `order.load()` finishes. */
  readonly order: { readonly outcome: Outcome | null; readonly error: TresenError | null }
}

/** What every page shows before the browser knows more. The server always shows this. */
export const INITIAL_STATE: ShopState = {
  cart: { cart: null, error: null, pending: false },
  checkout: { state: 'idle', open: false, outcome: null, error: null },
  order: { outcome: null, error: null },
}

/** Tells if the last try ended without an order. The customer can have left the page before that. */
const failedBefore = ({ outcome, error }: ShopState['checkout']): boolean =>
  error !== null || (outcome !== null && ['failed', 'cancelled', 'check-email'].includes(outcome.state))

export function createStore(browser: Browser | null) {
  const store = createObservable<ShopState>(INITIAL_STATE)
  let writes = 0
  let loading: Promise<Result<Outcome> | null> | null = null

  /** Keeps a part of the state that did not change, so a page draws only what is new. */
  function change<K extends keyof ShopState>(part: K, next: Partial<ShopState[K]>): void {
    const state = store.get()
    const before = state[part]
    if (Object.entries(next).every(([key, value]) => Object.is(before[key as keyof ShopState[K]], value))) return
    store.set({ ...state, [part]: { ...before, ...next } })
  }

  let openBefore = false
  browser?.client.checkout.subscribe((state) => {
    const before = store.get().checkout
    if (state === 'preparing') openBefore = before.open
    // An order locks the cart from the click on, but the session names it only shortly before it leaves.
    // An error until then means that nothing was sent. The payment of another tab can still be open.
    const starting = state === 'preparing' || before.state === 'preparing'
    change('checkout', { state, ...(starting && { open: state !== 'error' || openBefore }) })
  })

  function need(): Browser {
    if (!browser) throw new Error('Tresen works only in the browser. Call this after the page is shown or in an event handler.')
    return browser
  }

  async function track(task: (api: CartApi) => Promise<Result<Cart>>): Promise<Result<Cart>> {
    const { cart: api } = need().client
    writes += 1
    change('cart', { pending: true })
    try {
      const result = await task(api)
      const latest = result.ok ? result.value : result.error.cart
      change('cart', { error: result.ok ? null : result.error, ...(latest && { cart: latest }) })
      if (!result.ok && result.error.delivery === 'unknown') {
        // The server may have applied the change. This read waits for a late reply, so the page shows the truth.
        const reread = await api.get()
        if (reread.ok) change('cart', { cart: reread.value })
      }
      return result
    } finally {
      writes -= 1
      change('cart', { pending: writes > 0 })
    }
  }

  /** Reads the shared session again, for example after another tab changed it. */
  async function sync(): Promise<void> {
    const session = await need().storage.read().catch(() => undefined)
    if (session === undefined) return
    change('checkout', { open: session?.attempt !== undefined || store.get().checkout.state === 'preparing' })
    if (!session) change('cart', { cart: null, error: null })
    else if (!session.attempt) await track((api) => api.get())
  }

  async function run<T extends Outcome | null>(task: () => Promise<Result<T>>): Promise<Result<T>> {
    const { storage, orders } = need()
    // Another tab can have placed this order. After this task, the session no longer names it.
    const remember = storage.read().catch(() => null).then((before) => {
      if (before?.attempt?.ref) orders.remember(before.attempt.ref)
    })
    // Let core snapshot the input before the page can change it.
    const [, result] = await Promise.all([remember, task()])
    // A second click must not replace the result of the first one.
    if (!result.ok && result.error.code === 'checkout-active') return result
    // If nothing is open, recover() has no news, so an earlier failure must stay visible.
    if (!result.ok || result.value !== null || !failedBefore(store.get().checkout)) {
      change('checkout', { outcome: result.ok ? result.value : null, error: result.ok ? null : result.error })
    }
    await sync()
    return result
  }

  async function loadOrder(): Promise<Result<Outcome> | null> {
    const { client, orders, storage } = need()
    const ref = orders.read()
    if (!ref && !(await storage.read().catch(() => null))?.attempt) return null
    const result = ref ? await client.checkout.verify(ref) : await run(() => client.checkout.recover())
    if (!result.ok && result.error.code === 'checkout-active') return result
    change('order', { outcome: result.ok ? result.value : null, error: result.ok ? null : result.error })
    if (ref) await sync()
    if (!result.ok) return result
    return result.value === null ? null : { ok: true, value: result.value }
  }

  return {
    get: store.get,
    subscribe: store.subscribe,
    sync,
    cart: {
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
      submit: (input: CheckoutInput) => run(() => need().client.checkout.submit(input)),
      /**
       * Continues a payment that a reload interrupted. Do not call it because another tab changed
       * `open`, because this can stop the order that the other tab just sends.
       */
      recover: () => run(() => need().client.checkout.recover()),
      cancel: () => run(() => need().client.checkout.cancel()),
    },
    order: {
      /**
       * Checks the order of this tab or recovers an open checkout if the reference is missing. A second
       * call waits for the first one, because React runs effects twice in development.
       */
      load: (): Promise<Result<Outcome> | null> => {
        loading ??= loadOrder().finally(() => { loading = null })
        return loading
      },
    },
  }
}

type Store = ReturnType<typeof createStore>

export interface Shop extends Observable<ShopState> {
  readonly cart: Store['cart']
  readonly checkout: Store['checkout']
  readonly order: Store['order']
  /**
   * Reads the saved cart and follows the other tabs. Returns a function that stops this. If the server
   * rendered the page, call it after the hydration, because it can change what the page shows.
   */
  start(): () => void
}

export interface ShopOptions {
  /** Full address of your WordPress site, for example https://wp.example */
  backend: string
}

/** Moves the order key from the address into the memory of this tab. Returns whether there was one. */
function takeKey(orders: OrderMemory): boolean {
  const returned = takeReturn(window.location.hash)
  if (!returned) return false
  orders.remember(returned.ref)
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + returned.rest)
  return true
}

/**
 * Next.js reads the address before this code runs and writes its own copy back, with the key. So this
 * removes the key again and then tells Next.js the clean address. Next.js listens only after its first
 * effects, and only to changes without its mark `__NA`.
 */
function removeRouterCopy(orders: OrderMemory): void {
  takeKey(orders)
  setTimeout(() => {
    takeKey(orders)
    const { __NA: _mark, ...state } = (window.history.state ?? {}) as Record<string, unknown>
    window.history.replaceState(state, '', window.location.href)
  })
}

interface OpenBrowser extends Browser {
  /** Tells the router of the page that the order key left the address, if there was one. */
  informRouter(): void
}

function openBrowser(backend: string): OpenBrowser {
  const orders = createOrderMemory(() => window.sessionStorage)
  // The key must be gone before a router or an analytics script reads the address.
  let taken = takeKey(orders)
  // A browser can refuse the storage itself, so ask for it only when it is needed.
  const area = {
    getItem: (key: string) => window.localStorage.getItem(key),
    setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
    removeItem: (key: string) => window.localStorage.removeItem(key),
  }
  const storage = createBrowserStorage(area, window.navigator.locks, orders.remember)
  const base = backend.endsWith('/') ? backend : `${backend}/`
  const client = createClient({
    storeApi: new URL('wp-json/wc/store/v1', base),
    verificationApi: new URL('wp-json/tresen/v1', base),
    fetch: window.fetch.bind(window),
    session: storage,
    randomId: () => window.crypto.randomUUID(),
  })
  return {
    client, storage, orders,
    informRouter() {
      if (!taken) return
      taken = false
      removeRouterCopy(orders)
    },
  }
}

/** Keeps this tab up to date when another tab changes the cart or the checkout. */
function watchTabs(refresh: () => Promise<void>): () => void {
  const stopped = new AbortController()
  const { signal } = stopped
  const sync = () => { void refresh() }
  window.addEventListener('storage', (event) => {
    // A null key means that somebody cleared the whole storage.
    if (event.key !== null && event.key !== SESSION_KEY) return
    if (event.key === null || fingerprint(event.oldValue) !== fingerprint(event.newValue)) sync()
  }, { signal })
  window.addEventListener('pageshow', (event) => { if (event.persisted) sync() }, { signal })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync() }, { signal })
  sync()
  return () => stopped.abort()
}

/**
 * Connects the page to WooCommerce. Create one shop per page and keep it. On the server, the shop has
 * only the initial state, and its actions throw.
 */
export function createShop({ backend }: ShopOptions): Shop {
  if (!URL.canParse(backend)) throw new Error('Set the backend of Tresen to the full address of your WordPress site.')
  const browser = typeof document === 'undefined' ? null : openBrowser(backend)
  const { sync, ...store } = createStore(browser)
  return {
    ...store,
    start() {
      if (!browser) return () => {}
      browser.informRouter()
      return watchTabs(sync)
    },
  }
}
