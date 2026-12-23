import { createClient } from '@tresen/core'
import { defineNuxtPlugin, onNuxtReady, useRuntimeConfig } from 'nuxt/app'
import { createOrderMemory, takeReturn } from './order-ref.ts'
import { createState, type Browser, type TresenState } from './state.ts'
import { createBrowserStorage, fingerprint, SESSION_KEY } from './storage.ts'

function openBrowser(backend: string): Browser {
  const orders = createOrderMemory(() => window.sessionStorage)
  const returned = takeReturn(window.location.hash)
  if (returned) {
    orders.remember(returned.ref)
    // The key must be gone before the router or an analytics script reads the address.
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search + returned.rest)
  }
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
  return { client, storage, orders }
}

/** Keeps this tab up to date when another tab changes the cart or the checkout. */
function watchTabs(state: TresenState): void {
  const sync = () => { void state.sync() }
  window.addEventListener('storage', (event) => {
    // A null key means that somebody cleared the whole storage.
    if (event.key !== null && event.key !== SESSION_KEY) return
    if (event.key === null || fingerprint(event.oldValue) !== fingerprint(event.newValue)) sync()
  })
  window.addEventListener('pageshow', (event) => { if (event.persisted) sync() })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync() })
  sync()
}

export default defineNuxtPlugin({
  name: 'tresen',
  // The router copies the address in the group "pre", which is -20. This plugin must remove the key first.
  order: -21,
  setup() {
    const { backend } = useRuntimeConfig().public.tresen as { backend: string }
    if (!URL.canParse(backend)) {
      throw new Error('Set "tresen.backend" in nuxt.config.ts to the full address of your WordPress site.')
    }
    const state = createState(import.meta.client ? openBrowser(backend) : null)
    // Before that, a change could break the hydration of the page.
    if (import.meta.client) onNuxtReady(() => watchTabs(state))
    return { provide: { tresen: state } }
  },
})
