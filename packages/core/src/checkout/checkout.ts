import { copyCustomer, customerBody, type Cart, type CartTasks, type Customer } from '../cart.ts'
import { fail, ok, type Result } from '../errors.ts'
import type { Attempt, OrderRef, SessionStore } from '../session.ts'
import { within } from '../time.ts'
import type { Requests, Transport, WriteResult } from '../transport.ts'
import type { Orders } from './orders.ts'
import { interpretOrder, isChargeless, isFinal, isUntouched, type Outcome } from './outcome.ts'
import { parsePlacement, type PaymentResult, type Placement } from './placement.ts'

export interface PaymentData {
  data: readonly { key: string; value: string | boolean }[]
  extensions?: Readonly<Record<string, unknown>>
}

/**
 * What must happen after the server accepted the order. `run` starts the dialog of the
 * payment provider, for example 3D Secure. If its result is not clear, it must reject.
 */
export type PaymentAction =
  | { kind: 'verify' }
  | { kind: 'challenge'; run(): Promise<'completed' | 'declined'> }
  /** The customer pays on another website. The adapter must examine the address first. */
  | { kind: 'redirect'; url: string }

export interface PaymentAdapter {
  /** The ID of the payment gateway in WooCommerce. */
  readonly gateway: string
  /**
   * Has up to 120 seconds before the order leaves. It must not call the cart, because checkout holds the queue.
   * It must not move money, because checkout ignores a late answer.
   */
  prepare(customer: Customer, cart: Cart): Promise<Result<PaymentData>>
  /** Reads the answer of the gateway. Without this method, the checkout only verifies the order. */
  interpret?(result: PaymentResult, orderId: number): PaymentAction
}

export interface CheckoutInput {
  customer: Customer
  payment: PaymentAdapter
  /** The cart that the customer saw when they confirmed the order. */
  reviewed: Pick<Cart, 'revision' | 'total' | 'rates'>
}

export type CheckoutState =
  | 'idle' | 'preparing' | 'submitting' | 'challenging' | 'verifying' | Outcome['state'] | 'error'

export interface CheckoutApi {
  /**
   * Places the order. After the state `unknown` or `pending`, call `recover()` or `cancel()`.
   * After `redirect`, open the address in the same tab, and call `recover()` when the customer returns.
   */
  submit(input: CheckoutInput): Promise<Result<Outcome>>
  /** Reads one order, for example on the confirmation page. */
  verify(ref: OrderRef): Promise<Result<Outcome>>
  /** Continues an open checkout after a reload or a lost reply. Returns null if there is none. */
  recover(): Promise<Result<Outcome | null>>
  /**
   * Stops an open checkout, for example after the customer closed the 3D Secure dialog. The
   * cart opens again only if the payment provider confirms it. Returns null if there is none.
   */
  cancel(): Promise<Result<Outcome | null>>
  /** Reports the current state and every change. Returns a function that ends this. */
  subscribe(listener: (state: CheckoutState) => void): () => void
}

/** What is known about an attempt besides the stored session. */
interface Evidence {
  /** The answer to the order request, if it was an error or got lost. */
  failure?: Extract<WriteResult<Placement>, { ok: false }>
  /** End a payment that is still open. */
  stop?: boolean
}

const ATTEMPT_ID = /^[A-Za-z0-9-]{32,64}$/
const WAITS_MS = [0, 1_000, 2_000, 4_000]
const wait = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds) })

/** The chosen rate of every parcel. Wallets change it on purpose, so it is not a part of the revision. */
const chosenRates = (rates: Cart['rates']): string => JSON.stringify(
  rates.filter((rate) => rate.selected).map((rate) => JSON.stringify([String(rate.packageId), rate.id])).sort())

/**
 * Finds a reason to ask the customer again before anything is sent. `prepared` tells if the
 * adapter prepared a payment. The order cannot follow if the cart needs one now, or no longer.
 */
function objection(cart: Cart, { payment, reviewed }: CheckoutInput, prepared = cart.needsPayment): Result<null> {
  const extra = { cart, delivery: 'not-sent' } as const
  if (cart.items.length === 0) return fail('validation', 'cart-empty', extra)
  if (cart.revision !== reviewed.revision) return fail('conflict', 'cart-changed', extra)
  const { total } = cart
  if (
    total.amount !== reviewed.total.amount || total.currency !== reviewed.total.currency
    || total.minorUnit !== reviewed.total.minorUnit
  ) return fail('conflict', 'total-changed', extra)
  if (cart.issues.length > 0) return fail('conflict', 'cart-has-issues', extra)
  const selected = new Set(cart.rates.filter((rate) => rate.selected).map((rate) => rate.packageId))
  if (cart.needsShipping && (cart.packages.length === 0 || !cart.packages.every((id) => selected.has(id)))) {
    return fail('validation', 'shipping-not-selected', extra)
  }
  if (cart.needsPayment !== prepared || chosenRates(cart.rates) !== chosenRates(reviewed.rates)) {
    return fail('conflict', 'cart-changed', extra)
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

  /** Opens the cart again. The refresh runs on its own, because the customer must not wait for it. */
  async function reopen(sessionId: string, attempt: Attempt): Promise<void> {
    await sessions.release(sessionId, attempt.id)
    void transport.run(cart.load).catch(() => undefined)
  }

  async function finish(sessionId: string, attempt: Attempt, outcome: Outcome): Promise<void> {
    // The gateway does not always empty the cart, so a paid cart could be ordered again.
    const reusable = outcome.state === 'failed' || outcome.state === 'cancelled'
    await (reusable ? reopen(sessionId, attempt) : sessions.retire(sessionId, attempt.id))
  }

  /**
   * Asks the server until the result is final. An order counts as gone only if every answer says so.
   * `untouched` is true only if every single check found that the payment never started.
   */
  async function poll(ref: OrderRef, gateway?: string, stop = false): Promise<Result<{ outcome: Outcome; untouched: boolean }>> {
    enter('verifying')
    let outcome: Outcome = { state: 'unknown', orderId: ref.id }
    let untouched = true
    let gone: Extract<Result<never>, { ok: false }> | null = null
    let answers = 0
    let next = orders.read
    // Lost answers must not use up the questions to the payment provider.
    let questions = 0
    for (const milliseconds of WAITS_MS) {
      if (milliseconds > 0) await wait(milliseconds)
      const ask = next
      next = orders.read
      if (ask !== orders.read) questions += 1
      const order = await ask(ref)
      if (!order.ok) {
        if (order.error.kind === 'invalid-reference') {
          if (gateway === undefined) return order
          gone = order
        } else answers += 1
        untouched = false
        // Another request can hold the payment for a moment.
        if (order.error.code === 'tresen_payment_unclear') next = ask
        continue
      }
      answers += 1
      outcome = interpretOrder(order.value, gateway)
      untouched &&= isUntouched(order.value) && (gateway === undefined || order.value.gateway === gateway)
      const canCharge = !isChargeless(order.value.gateway)
      // After a timeout, an order can look unpaid although the payment provider has the money.
      // Only /cancel includes this check. During /confirm, the merchant can cancel while a payment starts.
      if (canCharge && (outcome.state === 'failed' || (outcome.state === 'cancelled' && ask !== orders.cancel))) {
        const confirmed = await orders.confirm(ref)
        outcome = confirmed.ok ? interpretOrder(confirmed.value, gateway) : { state: 'unknown', orderId: ref.id }
        if (!confirmed.ok && stop) next = orders.cancel
      }
      if (isFinal(outcome)) break
      if (outcome.state === 'pending' && canCharge && questions < 2) next = stop ? orders.cancel : orders.confirm
    }
    if (gone && answers === 0) return gone
    return ok({ outcome, untouched })
  }

  async function verifyAttempt(
    sessionId: string, attempt: Attempt, ref: OrderRef, { failure, stop }: Evidence = {},
  ): Promise<Result<Outcome>> {
    // After an error the gateway offers no way to continue this payment.
    const polled = await poll(ref, attempt.gateway, stop || failure?.delivery === 'rejected')
    if (!polled.ok) {
      if (polled.error.kind !== 'invalid-reference') return polled
      // The server gives the same answer for a wrong key, but the registry knows if the order is really gone.
      const found = await orders.attempt(attempt.id)
      if (!found.ok || found.value.state === 'started') return ok({ state: 'unknown', orderId: ref.id })
      if (found.value.ref) {
        await sessions.attachRef(sessionId, attempt.id, found.value.ref)
        return ok({ state: 'unknown', orderId: found.value.ref.id })
      }
      await reopen(sessionId, attempt)
      return ok({ state: 'check-email' })
    }
    const { outcome, untouched } = polled.value
    if (isFinal(outcome)) {
      await finish(sessionId, attempt, outcome)
      const serverMessage = failure?.error.serverMessage
      // A gateway can refuse an order without a failed payment. Then the order ends as cancelled.
      const refused = outcome.state === 'failed' || outcome.state === 'cancelled'
      return ok(refused && serverMessage ? { ...outcome, serverMessage } : outcome)
    }
    if (untouched && isChargeless(attempt.gateway)) {
      await reopen(sessionId, attempt)
      return fail('gateway', 'payment-not-started')
    }
    return ok(outcome)
  }

  /** Asks the server what became of an order request without a usable answer. */
  async function resolve(sessionId: string, attempt: Attempt, evidence: Evidence = {}): Promise<Result<Outcome>> {
    enter('verifying')
    const { failure } = evidence
    let missing = 0
    for (const milliseconds of WAITS_MS) {
      if (milliseconds > 0) await wait(milliseconds)
      const found = await orders.attempt(attempt.id)
      if (!found.ok) continue
      const { state: progress, ref } = found.value
      if (ref) {
        await sessions.attachRef(sessionId, attempt.id, ref)
        return verifyAttempt(sessionId, attempt, ref, evidence)
      }
      if (progress === 'started') continue
      if (progress === 'missing') {
        missing += 1
        continue
      }
      await reopen(sessionId, attempt)
      const delivery = progress === 'closed' ? 'not-sent' : 'rejected'
      return failure
        ? cart.explain({ ...failure, delivery, error: { ...failure.error, delivery } }, sessionId)
        : fail('transport', 'order-not-placed', { delivery })
    }
    // The order can be unreadable for a moment, so only the same answer every time counts.
    if (missing < WAITS_MS.length) return ok({ state: 'unknown' })
    await reopen(sessionId, attempt)
    return ok({ state: 'check-email' })
  }

  async function send(
    requests: Requests, input: CheckoutInput,
  ): Promise<Result<{ sessionId: string; attempt: Attempt; reply: WriteResult<Placement> }>> {
    const current = await cart.customer(requests, input.customer)
    if (!current.ok) return current
    const objected = objection(current.value, input)
    if (!objected.ok) return objected

    const { needsPayment } = current.value
    const payment = needsPayment
      ? await within(120_000, Promise.resolve().then(() => input.payment.prepare(input.customer, current.value)))
        .catch(() => fail('gateway', 'payment-preparation-failed'))
      : ok<PaymentData>({ data: [] })
    if (!payment.ok) return { ok: false, error: { ...payment.error, delivery: 'not-sent' } }

    const attemptId = randomId()
    // The server refuses other IDs, and a weak one lets strangers find the order.
    if (!ATTEMPT_ID.test(attemptId)) return fail('protocol', 'invalid-random-id', { delivery: 'not-sent' })
    const session = await sessions.read()
    if (!session.ok) return { ok: false, error: { ...session.error, delivery: 'not-sent' } }
    if (!session.value) return fail('session', 'session-replaced', { delivery: 'not-sent' })
    const sessionId = session.value.id
    const attempt: Attempt = {
      id: attemptId, revision: input.reviewed.revision, gateway: needsPayment ? input.payment.gateway : '',
    }
    const reserved = await sessions.reserve(sessionId, attempt)
    if (!reserved.ok) return { ok: false, error: { ...reserved.error, delivery: 'not-sent' } }

    // Another tab can change the cart until the attempt locks it, so look again after that.
    const latest = await cart.load(requests)
    const unchanged = latest.ok ? objection(latest.value, input, needsPayment) : latest
    if (!unchanged.ok) {
      await sessions.release(sessionId, attempt.id)
      return { ok: false, error: { ...unchanged.error, delivery: 'not-sent' } }
    }

    enter('submitting')
    const reply = await requests.write('/checkout', {
      ...customerBody(input.customer),
      expected_total: String(input.reviewed.total.amount),
      ...(needsPayment ? { payment_method: attempt.gateway, payment_data: payment.value.data } : {}),
      ...(payment.value.extensions ? { extensions: payment.value.extensions } : {}),
      tresen_attempt: attempt.id,
    }, parsePlacement, async (late) => {
      if (late.ok) await sessions.attachRef(sessionId, attempt.id, late.value.ref)
    }, (current) => current.id === sessionId && current.attempt?.id === attempt.id)
    return ok({ sessionId, attempt, reply })
  }

  /** Returns true if the payment must end, because the customer or the bank declined it. */
  async function challenge(action: Extract<PaymentAction, { kind: 'challenge' }>): Promise<boolean> {
    enter('challenging')
    try {
      return await action.run() === 'declined'
    } catch (error) {
      // The result is not clear, so only the server can answer.
      console.error(error)
      return false
    }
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
    const { sessionId, attempt, reply } = sent.value
    if (!reply.ok) return resolve(sessionId, attempt, { failure: reply })
    const { ref, payment } = reply.value
    await sessions.attachRef(sessionId, attempt.id, ref)
    const action = attempt.gateway === '' ? undefined : input.payment.interpret?.(payment, ref.id)
    // The cart stays locked, because the customer can still pay on the other website.
    if (action?.kind === 'redirect') return ok({ state: 'redirect', orderId: ref.id, url: action.url })
    const stop = action?.kind === 'challenge' ? await challenge(action) : false
    return verifyAttempt(sessionId, attempt, ref, { stop })
  }

  /** Runs with the open attempt, or returns null if there is none. */
  const resume = (evidence: Evidence) => exclusive<Outcome | null>(async () => {
    const session = await sessions.read()
    if (!session.ok) return session
    if (!session.value?.attempt) return ok(null)
    const { id, attempt } = session.value
    return attempt.ref ? verifyAttempt(id, attempt, attempt.ref, evidence) : resolve(id, attempt, evidence)
  })

  return {
    submit: ({ customer, payment, reviewed }) => {
      // JavaScript shops can still pass the old form without rates.
      if (!Array.isArray(reviewed.rates)) {
        return exclusive(async () => fail('validation', 'reviewed-rates-missing', { delivery: 'not-sent' }))
      }
      // The page can change these objects while the checkout runs.
      const input = {
        customer: copyCustomer(customer), payment,
        reviewed: { revision: reviewed.revision, total: { ...reviewed.total }, rates: reviewed.rates.map((rate) => ({ ...rate })) },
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
      if (!polled.ok) return polled
      const { outcome } = polled.value
      if (outcome.state !== 'awaiting-transfer') return ok(outcome)
      // An open online payment for this order can still take the money, so the customer must not
      // send a transfer. Without the session, nobody knows if there is one.
      if (!session.ok) return ok({ state: 'unknown', orderId: ref.id })
      // With a full browser storage, the open attempt does not know its order.
      if (session.value && attempt && !attempt.ref && !isChargeless(attempt.gateway)) {
        const found = await orders.attempt(attempt.id)
        // "missing" means that the attempt has an order that the server cannot read.
        if (!found.ok || found.value.state === 'missing') return ok({ state: 'unknown', orderId: ref.id })
        if (found.value.ref?.id === ref.id && found.value.ref.key === ref.key) {
          await sessions.attachRef(session.value.id, attempt.id, ref)
          return verifyAttempt(session.value.id, attempt, ref)
        }
      }
      return ok(outcome)
    }),

    recover: () => resume({}),
    cancel: () => resume({ stop: true }),

    subscribe(listener) {
      listeners.add(listener)
      listener(state)
      return () => { listeners.delete(listener) }
    },
  }
}
