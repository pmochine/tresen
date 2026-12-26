import { errorFromResponse, fail, isRecord, ok, type Result } from '../errors.ts'
import { parseMoney, type Money } from '../money.ts'
import type { OrderRef } from '../session.ts'
import { within } from '../time.ts'
import { baseUrl } from '../transport.ts'

/** What the WordPress plugin reports about one order. */
export interface OrderStatus {
  id: number
  status: string
  gateway: string
  needsPayment: boolean
  hasPaymentDate: boolean
  total: Money
  /** Fields that the shop adds with its own PHP filter. */
  extra: Readonly<Record<string, unknown>>
}

export interface Orders {
  /** Fails unless the shop runs a supported WooCommerce version and a compatible plugin protocol. */
  checkVersion(): Promise<Result<string>>
  /** Reads one order. An unknown order and a wrong key give the same error. */
  read(ref: OrderRef): Promise<Result<OrderStatus>>
  /** Asks the gateway if it has the money, and then reads the order. */
  confirm(ref: OrderRef): Promise<Result<OrderStatus>>
  /** Asks the gateway to end an unfinished payment, and then reads the order. */
  cancel(ref: OrderRef): Promise<Result<OrderStatus>>
  /** Closes an attempt that never reached the server. Otherwise it reports what the server knows. */
  attempt(id: string): Promise<Result<AttemptStatus>>
}

export interface AttemptStatus {
  /**
   * `closed`: the order request never arrived, and the server will refuse it from now on.
   * `started`: the request is still running. `finished`: it ended.
   * `missing`: WooCommerce placed an order, but it is gone.
   */
  state: 'closed' | 'started' | 'finished' | 'missing'
  /** Except for `missing`, null means that WooCommerce placed no order. Then no payment started. */
  ref: OrderRef | null
}

const PROTOCOL = 1
const MINIMUM = [11, 3, 1] as const
const VERSION = /^(\d+)\.(\d+)(?:\.(\d+))?$/
const TIMEOUT_MS = 10_000
/** The server waits for the payment provider. */
const GATEWAY_TIMEOUT_MS = 30_000

function isSupported([major = 0, minor = 0, patch = 0]: number[]): boolean {
  if (major !== MINIMUM[0]) return major > MINIMUM[0]
  if (minor !== MINIMUM[1]) return minor > MINIMUM[1]
  return patch >= MINIMUM[2]
}

function parseVersion(body: unknown): Result<string> {
  if (!isRecord(body) || typeof body.protocol !== 'number' || !Number.isSafeInteger(body.protocol) || body.protocol < PROTOCOL) {
    return fail('protocol', 'plugin-too-old')
  }
  if (body.protocol > PROTOCOL) return fail('protocol', 'plugin-too-new')

  const version = body.woocommerce
  const parts = typeof version === 'string' ? VERSION.exec(version) : null
  if (!parts) return fail('protocol', 'woocommerce-version-unknown')
  return isSupported(parts.slice(1).map((part) => Number(part ?? 0)))
    ? ok(parts[0])
    : fail('protocol', 'woocommerce-too-old')
}

function parseOrder(body: unknown, ref: OrderRef): Result<OrderStatus> {
  if (!isRecord(body)) return fail('protocol', 'invalid-order')
  const { id, status, gateway, needs_payment: needsPayment, has_payment_date: hasPaymentDate, extra } = body
  if (
    id !== ref.id || typeof status !== 'string' || typeof gateway !== 'string'
    || typeof needsPayment !== 'boolean' || typeof hasPaymentDate !== 'boolean' || !isRecord(extra)
  ) return fail('protocol', 'invalid-order')
  const total = parseMoney(body.totals, 'total_price')
  return total.ok ? ok({ id: ref.id, status, gateway, needsPayment, hasPaymentDate, total: total.value, extra }) : total
}

function parseAttempt(body: unknown): Result<AttemptStatus> {
  if (!isRecord(body)) return fail('protocol', 'invalid-attempt')
  const { state, order } = body
  if (state !== 'closed' && state !== 'started' && state !== 'finished' && state !== 'missing') return fail('protocol', 'invalid-attempt')
  if (order === null) return ok({ state, ref: null })
  return isRecord(order) && typeof order.id === 'number' && Number.isSafeInteger(order.id) && order.id > 0
    && typeof order.key === 'string' && order.key !== ''
    ? ok({ state, ref: { id: order.id, key: order.key } })
    : fail('protocol', 'invalid-attempt')
}

function interpret<T>(reply: Result<{ status: number; body: unknown }>, parse: (body: unknown) => Result<T>): Result<T> {
  if (!reply.ok) return reply
  const { status, body } = reply.value
  return status === 200 ? parse(body) : { ok: false, error: errorFromResponse(status, body) }
}

export function createOrders(verificationApi: URL, fetch: typeof globalThis.fetch): Orders {
  const base = baseUrl('verificationApi', verificationApi)

  async function once(path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<Result<{ status: number; body: unknown }>> {
    const controller = new AbortController()
    const exchange = async () => {
      const response = await fetch(`${base}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      })
      return { status: response.status, body: await response.json() as unknown }
    }
    try {
      return ok(await within(timeoutMs, exchange()))
    } catch {
      controller.abort()
      return fail('transport', 'network')
    }
  }

  /** A repetition of these requests changes nothing, so a second try is safe. */
  async function request<T>(path: string, parse: (body: unknown) => Result<T>, body?: unknown): Promise<Result<T>> {
    const first = await once(path, body)
    return interpret(!first.ok || first.value.status >= 500 ? await once(path, body) : first, parse)
  }

  async function order(path: string, ref: OrderRef, timeoutMs?: number): Promise<Result<OrderStatus>> {
    const body = { id: ref.id, key: ref.key }
    const parse = (reply: unknown) => parseOrder(reply, ref)
    const result = timeoutMs === undefined
      ? await request(path, parse, body) : interpret(await once(path, body, timeoutMs), parse)
    return !result.ok && result.error.code === 'tresen_order_not_found'
      ? fail('invalid-reference', 'order-not-found', { status: 404 })
      : result
  }

  return {
    async checkVersion() {
      const version = await request('/version', parseVersion)
      return !version.ok && version.error.code === 'tresen_woocommerce_missing'
        ? fail('protocol', 'woocommerce-missing', { status: 503 }) : version
    },
    read: (ref) => order('/order', ref),
    confirm: (ref) => order('/order/confirm', ref, GATEWAY_TIMEOUT_MS),
    cancel: (ref) => order('/order/cancel', ref, GATEWAY_TIMEOUT_MS),
    attempt: (id) => request('/attempt', parseAttempt, { id }),
  }
}
