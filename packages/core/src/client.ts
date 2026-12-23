import { createCart, type CartApi } from './cart.ts'
import { createSessionStore, type SessionStorage } from './session.ts'
import { createTransport } from './transport.ts'

export interface ClientOptions {
  /** Absolute URL of the Store API, for example https://shop.example/wp-json/wc/store/v1 */
  storeApi: URL
  fetch: typeof fetch
  session: SessionStorage
  /** Must return a new unique ID on every call, for example `crypto.randomUUID()`. */
  randomId: () => string
}

export interface Client {
  cart: CartApi
}

export function createClient(options: ClientOptions): Client {
  const sessions = createSessionStore(options.session, options.randomId)
  const transport = createTransport({ storeApi: options.storeApi, fetch: options.fetch, sessions })
  return { cart: createCart(transport, sessions) }
}
