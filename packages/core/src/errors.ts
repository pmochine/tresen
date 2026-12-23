import type { Cart } from './cart.ts'

export type ErrorKind =
  | 'transport' | 'validation' | 'conflict'
  | 'session' | 'gateway' | 'protocol'
  | 'invalid-reference' | 'busy'

/**
 * `not-sent`: the write never left. `rejected`: the server answered this request with a
 * 4xx status, which says nothing about earlier requests. A checkout must also read `code`.
 * `unknown`: the server may have applied the write, so refresh before another try.
 */
export type Delivery = 'not-sent' | 'rejected' | 'unknown'

export interface TresenError {
  kind: ErrorKind
  /** Stable identifier. Use it to look up a translation. */
  code: string
  /** Untrusted plain text from the server. Never render it as HTML. */
  serverMessage?: string
  status?: number
  fields?: Readonly<Record<string, string>>
  /** Set on failed writes. */
  delivery?: Delivery
  /** The current cart, if a conflict revealed it. */
  cart?: Cart
}

export type Result<T, E = TresenError> =
  | { ok: true; value: T }
  | { ok: false; error: E }

export const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value })

export const fail = (
  kind: ErrorKind,
  code: string,
  extra: Omit<TresenError, 'kind' | 'code'> = {},
): { ok: false; error: TresenError } => ({ ok: false, error: { kind, code, ...extra } })

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function kindOf(status: number): ErrorKind {
  if (status === 401 || status === 403) return 'session'
  if (status === 402) return 'gateway'
  if (status === 409) return 'conflict'
  if (status === 429) return 'busy'
  return status >= 500 ? 'transport' : 'validation'
}

function fieldsOf(data: Record<string, unknown>): Record<string, string> | undefined {
  if (!isRecord(data.params)) return undefined
  const entries = Object.entries(data.params)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

/** Maps a non-2xx Store API response to a structured error. */
export function errorFromResponse(status: number, body: unknown): TresenError {
  const record = isRecord(body) ? body : {}
  const fields = isRecord(record.data) ? fieldsOf(record.data) : undefined
  return {
    kind: kindOf(status),
    code: typeof record.code === 'string' && record.code !== '' ? record.code : `http-${status}`,
    status,
    ...(typeof record.message === 'string' ? { serverMessage: record.message } : {}),
    ...(fields ? { fields } : {}),
  }
}
