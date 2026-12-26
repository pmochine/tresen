import { isProductId, isQuantity, parseContents, type Contents } from './cart-contents.ts'
import { fail, isRecord, ok, type Result, type TresenError } from './errors.ts'
import type { Money } from './money.ts'
import type { SessionStore } from './session.ts'
import type { Requests, Transport, WriteFailure } from './transport.ts'

/** The Store API reports net amounts and their tax separately. */
export interface Amount {
  net: Money
  tax: Money
}

export interface CartItem {
  key: string
  /** The variation ID, if the item is a variation. */
  productId: number
  /** Plain text from the server that can contain HTML entities. */
  name: string
  sku: string
  /** The first image's thumbnail or source, as plain text. */
  image: string | null
  quantity: number
  /** The line before discounts. */
  subtotal: Amount
  /** The unit price reported by the Store API. */
  price: Money
  /** The line after discounts. */
  total: Amount
}

export interface ShippingRate {
  packageId: number | string
  id: string
  name: string
  selected: boolean
  cost: Amount
}

export interface Cart {
  /** Changes with items or coupons. A checkout compares it with the reviewed cart. */
  revision: string
  items: readonly CartItem[]
  coupons: readonly string[]
  /** The parcels of this cart. A parcel without a rate cannot be shipped to the address. */
  packages: readonly (number | string)[]
  rates: readonly ShippingRate[]
  needsShipping: boolean
  needsPayment: boolean
  gateways: readonly string[]
  /** Problems that block the checkout, for example an item that is out of stock. */
  issues: readonly { code: string; serverMessage: string }[]
  /** Items before discounts. */
  subtotal: Amount
  discount: Amount
  /** Can be negative. */
  fees: Amount
  /** Null until the server knows a shipping destination. */
  shipping: Amount | null
  tax: Money
  total: Money
}

export interface Address {
  firstName: string
  lastName: string
  address1: string
  address2?: string
  company?: string
  city: string
  postcode: string
  country: string
  state?: string
  phone?: string
}

export interface Customer {
  billing: Address & { email: string }
  shipping: Address
}

export type Destination = Pick<Address, 'country' | 'state'> & Partial<Pick<Address, 'postcode' | 'city'>>

export type CartResult = Promise<Result<Cart>>

export interface CartApi {
  get(): CartResult
  add(productId: number, quantity: number): CartResult
  /**
   * `previous` is the quantity that the customer saw. If it is outdated, nothing changes.
   * Two tabs can still pass this comparison at the same moment. Then the last write wins.
   */
  update(change: { key: string; previous: number; quantity: number }): CartResult
  remove(change: { key: string; previous: number }): CartResult
  customer(input: Customer): CartResult
  destination(input: Destination): CartResult
  shipping(packageId: number | string, rateId: string): CartResult
  applyCoupon(code: string): CartResult
  removeCoupon(code: string): CartResult
}

const fingerprint = ({ items, coupons }: Contents): string => JSON.stringify({
  items: items.map((item) => [item.key, item.quantity] as const)
    .sort(([a, x], [b, y]) => a < b ? -1 : a > b ? 1 : x - y),
  coupons: [...coupons].sort(),
})

const addressNames = {
  firstName: 'first_name',
  lastName: 'last_name',
  company: 'company',
  address1: 'address_1',
  address2: 'address_2',
  city: 'city',
  state: 'state',
  postcode: 'postcode',
  country: 'country',
  phone: 'phone',
} satisfies Record<keyof Address, string>
const addressFields = Object.keys(addressNames) as (keyof Address)[]

const addressBody = (address: Address) =>
  Object.fromEntries(addressFields.map((field) => [addressNames[field], address[field] ?? '']))

function copyAddress(address: Address): Address {
  const copy: Partial<Address> = {}
  for (const field of addressFields) {
    const value = address[field]
    if (value !== undefined) copy[field] = value
  }
  return copy as Address
}

export const copyCustomer = ({ billing, shipping }: Customer): Customer => ({
  billing: { ...copyAddress(billing), email: billing.email },
  shipping: copyAddress(shipping),
})

const notSent = (code: string) => fail('validation', code, { delivery: 'not-sent' })

const attemptOpen = () => fail('busy', 'attempt-open', { delivery: 'not-sent' })

/** Cart steps for a checkout, which runs them inside its own transport task. */
export interface CartTasks {
  load(requests: Requests): CartResult
  customer(requests: Requests, customer: Customer): CartResult
  /** Adds the current cart to a conflict and drops an expired session. */
  explain(failure: WriteFailure, sessionId: string): Promise<Result<never>>
}

export const customerBody = ({ billing, shipping }: Customer) => ({
  billing_address: { ...addressBody(billing), email: billing.email },
  shipping_address: addressBody(shipping),
})

export function createCart(transport: Transport, sessions: SessionStore): { api: CartApi; tasks: CartTasks } {
  let pendingRead: CartResult | null = null

  /** Adds the revision. The session rotates it if the items or coupons differ. */
  async function adopt(contents: Contents): CartResult {
    const session = await sessions.read()
    if (!session.ok) return session
    if (!session.value) return fail('session', 'session-replaced')
    const observed = await sessions.observeContents(session.value.id, fingerprint(contents))
    return observed.ok ? ok({ revision: observed.value.cartRevision, ...contents }) : observed
  }

  /** Drops the session if its cart expired. Reports whether a new session can start. */
  async function dropExpired(error: TresenError, sessionId: string | undefined): Promise<boolean> {
    if (error.code !== 'cart-token-expired' || !sessionId) return false
    const dropped = await sessions.discardExpired(sessionId)
    return dropped.ok && dropped.value
  }

  async function load(requests: Requests): CartResult {
    const session = await sessions.read()
    if (!session.ok) return session
    const first = await requests.read('/cart', parseContents)
    if (first.ok) return adopt(first.value)
    if (!await dropExpired(first.error, session.value?.id)) return { ok: false, error: first.error }
    const second = await requests.read('/cart', parseContents)
    return second.ok ? adopt(second.value) : { ok: false, error: second.error }
  }

  async function explain(failure: WriteFailure, sessionId: string | undefined): Promise<Result<never>> {
    const { body } = failure
    // An expired token never reaches the customer's own cart, whatever the status says.
    const expired = failure.error.code === 'cart-token-expired'
    const error: TresenError = { ...failure.error, delivery: expired ? 'rejected' : failure.delivery }
    await dropExpired(error, sessionId)
    if (error.kind !== 'conflict' || !isRecord(body) || !isRecord(body.data)) return { ok: false, error }
    const contents = parseContents(body.data.cart)
    const cart = contents.ok ? await adopt(contents.value) : contents
    return { ok: false, error: cart.ok ? { ...error, cart: cart.value } : error }
  }

  /** The revision rotated before the request, so after a refusal the page needs the cart again. */
  async function refresh(requests: Requests, refused: Result<never>): CartResult {
    if (refused.ok || refused.error.delivery !== 'rejected' || refused.error.cart || refused.error.code === 'cart-token-expired') return refused
    const cart = await load(requests)
    return cart.ok ? { ok: false, error: { ...refused.error, cart: cart.value } } : refused
  }

  async function send(requests: Requests, path: string, body: unknown, changesContents: boolean): CartResult {
    const session = await sessions.read()
    if (!session.ok) return { ok: false, error: { ...session.error, delivery: 'not-sent' } }
    if (session.value?.attempt) return attemptOpen()
    if (changesContents && session.value) {
      const rotated = await sessions.rotateCart(session.value.id)
      if (!rotated.ok) return { ok: false, error: { ...rotated.error, delivery: 'not-sent' } }
      // Another tab can start its checkout after the first look.
      if (rotated.value.attempt) return attemptOpen()
    }
    const known = session.value?.id
    const result = await requests.write(path, body, parseContents, undefined, (current) =>
      !current.attempt && (known === undefined || current.id === known))
    if (!result.ok) {
      const refused = await explain(result, session.value?.id)
      return changesContents ? refresh(requests, refused) : refused
    }
    const cart = await adopt(result.value)
    return cart.ok ? cart : { ok: false, error: { ...cart.error, delivery: 'unknown' } }
  }

  const tasks: CartTasks = {
    load,
    customer: (requests, input) => send(requests, '/cart/update-customer', customerBody(input), false),
    explain,
  }

  function change(task: (requests: Requests) => CartResult): CartResult {
    // A read after this change must not reuse an older one.
    pendingRead = null
    return transport.run(task)
  }

  const post = (path: string, body: unknown, changesContents = false) =>
    change((requests) => send(requests, path, body, changesContents))

  /** Refreshes first, so an outdated page cannot overwrite a newer quantity. */
  const changeItem = (key: string, previous: number, path: string, body: unknown, unchanged = false) =>
    change(async (requests) => {
      const session = await sessions.read()
      if (session.ok && session.value?.attempt) return attemptOpen()
      const current = await load(requests)
      if (!current.ok) return { ok: false, error: { ...current.error, delivery: 'not-sent' } }
      const cart = current.value
      const item = cart.items.find((entry) => entry.key === key)
      if (!item) return fail('conflict', 'item-missing', { cart, delivery: 'not-sent' })
      if (item.quantity !== previous) return fail('conflict', 'quantity-changed', { cart, delivery: 'not-sent' })
      return unchanged ? current : send(requests, path, body, true)
    })

  const api: CartApi = {
    get() {
      if (pendingRead) return pendingRead
      const read: CartResult = transport.run(load).finally(() => {
        if (pendingRead === read) pendingRead = null
      })
      pendingRead = read
      return read
    },

    async add(productId, quantity) {
      if (!isProductId(productId)) return notSent('invalid-product')
      if (!isQuantity(quantity)) return notSent('invalid-quantity')
      return post('/cart/add-item', { id: productId, quantity }, true)
    },

    async update({ key, previous, quantity }) {
      if (!isQuantity(quantity)) return notSent('invalid-quantity')
      return changeItem(key, previous, '/cart/update-item', { key, quantity }, quantity === previous)
    },

    remove: ({ key, previous }) => changeItem(key, previous, '/cart/remove-item', { key }),

    customer: (input) => change((requests) => tasks.customer(requests, input)),

    destination({ country, state, postcode, city }) {
      const address = { country, state, postcode, city }
      return post('/cart/update-customer', { billing_address: address, shipping_address: address })
    },

    async shipping(packageId, rateId) {
      const result = await post('/cart/select-shipping-rate', { package_id: packageId, rate_id: rateId })
      if (!result.ok) return result
      // The server ignores an unknown rate and still reports success.
      const selected = result.value.rates.some((rate) =>
        rate.selected && rate.id === rateId && String(rate.packageId) === String(packageId))
      return selected ? result : fail('conflict', 'rate-not-selected', { cart: result.value, delivery: 'rejected' })
    },

    applyCoupon: (code) => post('/cart/apply-coupon', { code }, true),
    removeCoupon: (code) => post('/cart/remove-coupon', { code }, true),
  }
  return { api, tasks }
}
