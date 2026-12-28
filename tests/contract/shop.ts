import type { Cart, Customer } from '../../packages/core/src/cart.ts'
import { createClient, createMemoryStorage, type PaymentAdapter, type Result } from '../../packages/core/src/index.ts'
import { bankTransfer } from '../../packages/core/src/payments/bacs.ts'

export const SHOP = 'http://localhost:8787'
export const ORIGIN = 'http://localhost:3000'
export const fixture = JSON.parse(process.env.FIXTURE ?? '') as { tea: number; voucher: number; changing: number; last: number }
const address = { firstName: 'Test', lastName: 'Customer', address1: 'Street 1', city: 'Town', postcode: '10115', country: 'DE' }
const baseCustomer: Customer = { billing: { ...address, email: 'customer@example.com' }, shipping: address }

type Intercept = (method: string, path: string, send: () => Promise<Response>) => Promise<Response>

/** A browser on the shop domain. `intercept` can lose requests and replies. */
export function visitor() {
  const storage = createMemoryStorage()
  const network: { intercept: Intercept } = { intercept: (_method, _path, send) => send() }
  const browser = (async (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    headers.set('Origin', ORIGIN)
    const path = new URL(input).pathname.replace('/wp-json', '')
    return network.intercept(init.method ?? 'GET', path, async () => {
      const response = await fetch(input, { ...init, headers })
      // A browser hides the reply unless the server allows this origin.
      if (response.headers.get('Access-Control-Allow-Origin') !== ORIGIN) throw new TypeError(`CORS blocked ${path}`)
      return response
    })
  }) as typeof fetch
  const open = () => createClient({
    storeApi: new URL(`${SHOP}/wp-json/wc/store/v1`), verificationApi: new URL(`${SHOP}/wp-json/tresen/v1`),
    fetch: browser, session: storage, randomId: () => crypto.randomUUID(),
  })
  return { ...open(), open, storage, network }
}

export async function control(body: object = {}): Promise<number[]> {
  return (await fixtureState(body)).orders
}

interface FixtureState {
  orders: number[]
  fault: string
  attempts: number
  stripe: 'fake' | 'sandbox'
  intent: string
  expired: boolean | null
  orderStatus: string | null
  paid: boolean
  notes: string[]
  shipsTo: string | null
  items: string[]
  stock: number | null
  payments: number
  refunds: number
  refundAttempts: number
  intentStatus: string | null
}

export async function fixtureState(body: object = {}): Promise<FixtureState> {
  const response = await fetch(`${SHOP}/wp-json/tresen-fixture/v1/control`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  return await response.json() as FixtureState
}

export function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error))
  return result.value
}

/** Fills the cart and sends the address, so the total is final. */
export async function filled(product = fixture.tea, quantity = 2, payment: PaymentAdapter = bankTransfer()) {
  const shopper = visitor()
  // The Stripe gateway refuses a second payment for the same email address and cart.
  const customer = { ...baseCustomer, billing: { ...baseCustomer.billing, email: `customer-${crypto.randomUUID()}@example.com` } }
  value(await shopper.cart.add(product, quantity))
  const reviewed = value(await shopper.cart.customer(customer))
  const submit = (cart: Cart = reviewed) => shopper.checkout.submit({ customer, payment, reviewed: cart })
  return { ...shopper, customer, reviewed, submit }
}

export const isCheckout = (method: string, path: string) => method === 'POST' && path === '/wc/store/v1/checkout'
