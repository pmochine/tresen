import { createCart, type CartApi } from './cart.ts'
import { createCheckout, type CheckoutApi } from './checkout/checkout.ts'
import { createOrders } from './checkout/orders.ts'
import { createSessionStore, type SessionStorage } from './session.ts'
import { createTransport } from './transport.ts'

export interface ClientOptions {
  /** Absolute URL of the Store API, for example https://shop.example/wp-json/wc/store/v1 */
  storeApi: URL
  /** Absolute URL of the WordPress plugin, for example https://shop.example/wp-json/tresen/v1 */
  verificationApi: URL
  fetch: typeof fetch
  session: SessionStorage
  /**
   * Must return a new ID from a cryptographic random source on every call, for example `crypto.randomUUID()`.
   * The ID of a checkout attempt gives access to its order, so nobody must be able to guess it.
   */
  randomId: () => string
}

export interface Client {
  cart: CartApi
  checkout: CheckoutApi
}

export function createClient(options: ClientOptions): Client {
  const sessions = createSessionStore(options.session, options.randomId)
  const transport = createTransport({ storeApi: options.storeApi, fetch: options.fetch, sessions })
  const { api, tasks } = createCart(transport, sessions)
  const orders = createOrders(options.verificationApi, options.fetch)
  return { cart: api, checkout: createCheckout(transport, sessions, tasks, orders, options.randomId) }
}
