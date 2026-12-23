import { customerBody, type Cart, type CartTasks, type Customer } from '../cart.ts'
import { fail, isRecord, ok, type Result } from '../errors.ts'
import type { Attempt, OrderRef, SessionStore } from '../session.ts'
import type { Requests, Transport, WriteResult } from '../transport.ts'
import type { Orders } from './orders.ts'
import { interpretOrder, isChargeless, isFinal, isUntouched, type Outcome } from './outcome.ts'

export interface PaymentData {
  data: readonly { key: string; value: string | boolean }[]
  extensions?: Readonly<Record<string, unknown>>
}

export interface PaymentAdapter {
  /** The ID of the payment gateway in WooCommerce. */
  readonly gateway: string
  /** Runs before the order leaves. It must not call the cart, because the checkout holds the queue. */
  prepare(customer: Customer, cart: Cart): Promise<Result<PaymentData>>
}

export interface CheckoutInput {
  customer: Customer
  payment: PaymentAdapter
  /** The cart that the customer saw when they confirmed the order. */
  reviewed: Pick<Cart, 'revision' | 'total'>
}

export type CheckoutState =
  | 'idle' | 'preparing' | 'submitting' | 'verifying' | Outcome['state'] | 'error'

export interface CheckoutApi {
  /** Places the order. After an error with `delivery: 'unknown'` or the state `unknown`, call `recover()`. */
  submit(input: CheckoutInput): Promise<Result<Outcome>>
  /** Reads one order, for example on the confirmation page. */
  verify(ref: OrderRef): Promise<Result<Outcome>>
  /** Continues an open checkout after a reload or a lost reply. Returns null if there is none. */
  recover(): Promise<Result<Outcome | null>>
  /** Reports the current state and every change. Returns a function that ends this. */
  subscribe(listener: (state: CheckoutState) => void): () => void
}

/** The server sends these codes only before it starts a payment. Every other failure stays unknown. */
const REJECTED_BEFORE_PAYMENT = new Set([
  'cart-token-expired',
  'rest_invalid_json', 'rest_invalid_param', 'rest_missing_callback_param', 'rate_limit_exceeded',
  'woocommerce_rest_missing_nonce', 'woocommerce_rest_invalid_nonce',
  'woocommerce_rest_guest_checkout_disabled',
  'woocommerce_rest_checkout_total_mismatch',
  'woocommerce_rest_checkout_missing_payment_method', 'woocommerce_rest_checkout_payment_method_disabled',
  'woocommerce_rest_checkout_custom_validation_error',
  'woocommerce_rest_cart_item_error', 'woocommerce_rest_cart_coupon_error',
  'woocommerce_rest_cart_coupon_errors', 'woocommerce_rest_order_coupon_errors', 'woocommerce_rest_coupon_reserve_failed',
  'woocommerce_rest_product_out_of_stock', 'woocommerce_rest_product_partially_out_of_stock',
  'woocommerce_rest_product_not_purchasable', 'woocommerce_rest_product_too_many_in_cart', 'woocommerce_rest_out_of_stock',
  'woocommerce_product_out_of_stock', 'woocommerce_product_not_enough_stock',
  'woocommerce_rest_checkout_order_address_change_not_allowed', 'woocommerce_rest_checkout_payment_required',
  'woocommerce_rest_missing_email_address', 'woocommerce_rest_invalid_email_address',
  'woocommerce_rest_invalid_address', 'woocommerce_rest_invalid_address_country',
  'woocommerce_rest_invalid_shipping_option',
])

const WAITS_MS = [0, 1_000, 2_000, 4_000]
const wait = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds) })
const UNKNOWN: Outcome = { state: 'unknown' }

/** Returns null if the server knows no order for this session. */
function parseReference(body: unknown): Result<OrderRef | null> {
  if (!isRecord(body)) return fail('protocol', 'invalid-order-reference')
  const { order_id: id, order_key: key } = body
  if (id === 0 && key === '') return ok(null)
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && typeof key === 'string' && key !== ''
    ? ok({ id, key })
    : fail('protocol', 'invalid-order-reference')
}

/** Finds a reason to ask the customer again before anything is sent. */
function objection(cart: Cart, { payment, reviewed }: CheckoutInput): Result<null> {
  const extra = { cart, delivery: 'not-sent' } as const
  if (cart.items.length === 0) return fail('validation', 'cart-empty', extra)
  if (cart.revision !== reviewed.revision) return fail('conflict', 'cart-changed', extra)
  const { total } = cart
  if (
    total.amount !== reviewed.total.amount || total.currency !== reviewed.total.currency
    || total.minorUnit !== reviewed.total.minorUnit
  ) return fail('conflict', 'total-changed', extra)
  if (cart.issues.length > 0) return fail('conflict', 'cart-has-issues', extra)
  const packages = new Set(cart.rates.map((rate) => rate.packageId))
  const selected = new Set(cart.rates.filter((rate) => rate.selected).map((rate) => rate.packageId))
  if (cart.needsShipping && (packages.size === 0 || selected.size < packages.size)) {
    return fail('validation', 'shipping-not-selected', extra)
  }
  if (cart.needsPayment && !cart.gateways.includes(payment.gateway)) return fail('gateway', 'gateway-unavailable', extra)
  return ok(null)
}

export function createCheckout(
  transport: Transport, sessions: SessionStore, cart: CartTasks, orders: Orders, randomId: () => string,
): CheckoutApi {
  const listeners = new Set<(state: CheckoutState) => void>()
  let state: CheckoutState = 'idle'
  let running = false

  function enter(next: CheckoutState): void {
    state = next
    for (const listener of listeners) {
      try {
        listener(next)
      } catch (error) {
        // A display error must not stop an order or hide its result.
        console.error(error)
      }
    }
  }

  /** Two clicks must not start two checkouts, so the guard works before anything is awaited. */
  async function exclusive<T extends Outcome | null>(task: () => Promise<Result<T>>): Promise<Result<T>> {
    if (running) return fail('busy', 'checkout-active', { delivery: 'not-sent' })
    running = true
    try {
      const result = await task()
      enter(result.ok ? result.value?.state ?? 'idle' : 'error')
      return result
    } catch (error) {
      enter('error')
      throw error
    } finally {
      running = false
    }
  }

  /** Ends the attempt. The refresh runs on its own, because the customer must not wait for it. */
  async function finish(sessionId: string, attempt: Attempt): Promise<void> {
    await sessions.release(sessionId, attempt.id)
    void transport.run(cart.load).catch(() => undefined)
  }

  /** `untouched` is true only if every single check found that the payment never started. */
  async function poll(ref: OrderRef, gateway?: string): Promise<Result<{ outcome: Outcome; untouched: boolean }>> {
    enter('verifying')
    let outcome: Outcome = { state: 'unknown', orderId: ref.id }
    let untouched = true
    for (const milliseconds of WAITS_MS) {
      if (milliseconds > 0) await wait(milliseconds)
      const order = await orders.read(ref)
      if (!order.ok) {
        if (order.error.kind === 'invalid-reference') return order
        untouched = false
        continue
      }
      outcome = interpretOrder(order.value, gateway)
      untouched &&= isUntouched(order.value)
      if (isFinal(outcome)) break
    }
    return ok({ outcome, untouched })
  }

  async function verifyAttempt(sessionId: string, attempt: Attempt, ref: OrderRef): Promise<Result<Outcome>> {
    const polled = await poll(ref, attempt.gateway)
    if (!polled.ok) return polled
    const { outcome, untouched } = polled.value
    if (isFinal(outcome)) await finish(sessionId, attempt)
    if (!isFinal(outcome) && untouched && isChargeless(attempt.gateway)) {
      await finish(sessionId, attempt)
      return fail('gateway', 'payment-not-started')
    }
    return ok(outcome)
  }

  /** Decides what a reply to the order means, also if it arrives after the timeout. */
  async function settle(
    sessionId: string, attemptId: string, reply: WriteResult<OrderRef | null>,
  ): Promise<Result<OrderRef | null>> {
    // A declined payment has an error status, but its body still names the order.
    const parsed = reply.ok ? reply : parseReference(reply.body)
    if (parsed.ok && parsed.value) {
      await sessions.attachRef(sessionId, attemptId, parsed.value)
      return parsed
    }
    const rejected = !reply.ok && (reply.delivery === 'not-sent'
      || (reply.delivery === 'rejected' && REJECTED_BEFORE_PAYMENT.has(reply.error.code)))
    if (!rejected) return ok(null)
    await sessions.release(sessionId, attemptId)
    return cart.explain(reply, sessionId)
  }

  async function send(
    requests: Requests, input: CheckoutInput,
  ): Promise<Result<{ sessionId: string; attempt: Attempt; ref: OrderRef | null }>> {
    const current = await cart.customer(requests, input.customer)
    if (!current.ok) return current
    const objected = objection(current.value, input)
    if (!objected.ok) return objected

    const { needsPayment } = current.value
    const payment = needsPayment
      ? await input.payment.prepare(input.customer, current.value).catch(() => fail('gateway', 'payment-preparation-failed'))
      : ok<PaymentData>({ data: [] })
    if (!payment.ok) return { ok: false, error: { ...payment.error, delivery: 'not-sent' } }

    const session = await sessions.read()
    if (!session.ok) return { ok: false, error: { ...session.error, delivery: 'not-sent' } }
    if (!session.value) return fail('session', 'session-replaced', { delivery: 'not-sent' })
    const sessionId = session.value.id
    const attempt: Attempt = {
      id: randomId(), revision: input.reviewed.revision, gateway: needsPayment ? input.payment.gateway : '',
    }
    const reserved = await sessions.reserve(sessionId, attempt)
    if (!reserved.ok) return { ok: false, error: { ...reserved.error, delivery: 'not-sent' } }

    enter('submitting')
    const reply = await requests.write('/checkout', {
      ...customerBody(input.customer),
      expected_total: String(input.reviewed.total.amount),
      ...(needsPayment ? { payment_method: attempt.gateway, payment_data: payment.value.data } : {}),
      ...(payment.value.extensions ? { extensions: payment.value.extensions } : {}),
    }, parseReference, async (late) => { await settle(sessionId, attempt.id, late) })
    const settled = await settle(sessionId, attempt.id, reply)
    return settled.ok ? ok({ sessionId, attempt, ref: settled.value }) : settled
  }

  async function place(input: CheckoutInput): Promise<Result<Outcome>> {
    enter('preparing')
    const session = await sessions.read()
    if (!session.ok) return { ok: false, error: { ...session.error, delivery: 'not-sent' } }
    if (session.value?.attempt) return fail('busy', 'attempt-open', { delivery: 'not-sent' })
    const version = await orders.checkVersion()
    if (!version.ok) return { ok: false, error: { ...version.error, delivery: 'not-sent' } }

    const sent = await transport.run((requests) => send(requests, input))
    if (!sent.ok) return sent
    const { sessionId, attempt, ref } = sent.value
    return ref ? verifyAttempt(sessionId, attempt, ref) : ok(UNKNOWN)
  }

  type Clue = { kind: 'order'; ref: OrderRef } | { kind: 'ended' | 'expired' | 'cart-empty' | 'nothing' }

  /** Collects evidence about an attempt whose reply never arrived. */
  async function investigate(requests: Requests, attempt: Attempt): Promise<Result<Clue>> {
    // This task waited for the order request, so a late reply can be in the session by now.
    const session = await sessions.read()
    if (!session.ok) return session
    const stored = session.value?.attempt
    if (stored?.id !== attempt.id) return ok({ kind: 'ended' })
    if (stored.ref) return ok({ kind: 'order', ref: stored.ref })

    const found = await requests.read('/checkout', parseReference)
    // The session is gone, so the server finished every request of it long ago.
    if (!found.ok) return found.error.code === 'cart-token-expired' ? ok({ kind: 'expired' }) : found
    if (found.value) return ok({ kind: 'order', ref: found.value })
    const current = await cart.load(requests)
    if (!current.ok) return current
    // Only a placed order empties the cart, because the attempt blocks every other change.
    return ok({ kind: current.value.items.length === 0 ? 'cart-empty' : 'nothing' })
  }

  async function search(sessionId: string, attempt: Attempt): Promise<Result<Outcome | null>> {
    enter('verifying')
    let absent = true
    for (const milliseconds of WAITS_MS) {
      if (milliseconds > 0) await wait(milliseconds)
      const clue = await transport.run((requests) => investigate(requests, attempt))
      if (!clue.ok) {
        absent = false
        continue
      }
      switch (clue.value.kind) {
        case 'ended': return ok(null)
        case 'order':
          await sessions.attachRef(sessionId, attempt.id, clue.value.ref)
          return verifyAttempt(sessionId, attempt, clue.value.ref)
        case 'expired':
        case 'cart-empty':
          await finish(sessionId, attempt)
          return ok({ state: 'check-email' })
      }
    }
    if (!absent || !isChargeless(attempt.gateway)) return ok(UNKNOWN)
    await finish(sessionId, attempt)
    return fail('gateway', 'order-not-placed')
  }

  return {
    submit: ({ customer, payment, reviewed }) => {
      // The page can change these objects while the checkout runs.
      const input = {
        customer: structuredClone(customer), payment,
        reviewed: { revision: reviewed.revision, total: { ...reviewed.total } },
      }
      return exclusive(() => place(input))
    },

    verify: (ref) => exclusive(async () => {
      const session = await sessions.read()
      const attempt = session.ok ? session.value?.attempt : undefined
      if (session.ok && session.value && attempt?.ref?.id === ref.id && attempt.ref.key === ref.key) {
        return verifyAttempt(session.value.id, attempt, ref)
      }
      const polled = await poll(ref)
      return polled.ok ? ok(polled.value.outcome) : polled
    }),

    recover: () => exclusive<Outcome | null>(async () => {
      const session = await sessions.read()
      if (!session.ok) return session
      if (!session.value?.attempt) return ok(null)
      const { id, attempt } = session.value
      return attempt.ref ? verifyAttempt(id, attempt, attempt.ref) : search(id, attempt)
    }),

    subscribe(listener) {
      listeners.add(listener)
      listener(state)
      return () => { listeners.delete(listener) }
    },
  }
}
