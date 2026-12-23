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
  /** Fails unless the shop runs a WooCommerce version that Tresen supports. */
  checkVersion(): Promise<Result<string>>
  /** Reads one order. An unknown order and a wrong key give the same error. */
  read(ref: OrderRef): Promise<Result<OrderStatus>>
}

const MINIMUM = [11, 3, 1] as const
const VERSION = /^(\d+)\.(\d+)(?:\.(\d+))?$/
const TIMEOUT_MS = 10_000

function isSupported([major = 0, minor = 0, patch = 0]: number[]): boolean {
  if (major !== MINIMUM[0]) return major > MINIMUM[0]
  if (minor !== MINIMUM[1]) return minor > MINIMUM[1]
  return patch >= MINIMUM[2]
}

function parseVersion(body: unknown): Result<string> {
  const version = isRecord(body) ? body.woocommerce : undefined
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

export function createOrders(verificationApi: URL, fetch: typeof globalThis.fetch): Orders {
  const base = baseUrl('verificationApi', verificationApi)

  async function once(path: string, body?: unknown): Promise<Result<{ status: number; body: unknown }>> {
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
      return ok(await within(TIMEOUT_MS, exchange()))
    } catch {
      controller.abort()
      return fail('transport', 'network')
    }
  }

  /** Both requests only read, so a second try is safe. */
  async function request<T>(path: string, parse: (body: unknown) => Result<T>, body?: unknown): Promise<Result<T>> {
    const first = await once(path, body)
    const reply = !first.ok || first.value.status >= 500 ? await once(path, body) : first
    if (!reply.ok) return reply
    const { status } = reply.value
    return status === 200
      ? parse(reply.value.body)
      : { ok: false, error: errorFromResponse(status, reply.value.body) }
  }

  return {
    checkVersion: () => request('/version', parseVersion),

    async read(ref) {
      const order = await request('/order', (body) => parseOrder(body, ref), { id: ref.id, key: ref.key })
      return !order.ok && order.error.code === 'tresen_order_not_found'
        ? fail('invalid-reference', 'order-not-found', { status: 404 })
        : order
    },
  }
}
