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
  /** Untrusted text from the server that can contain HTML entities. Never render it as HTML. */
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

function fieldsOf(data: Record<string, unknown>, code: unknown): Record<string, string> | undefined {
  const entries = Object.entries(isRecord(data.params) ? data.params : {})
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  if (code === 'woocommerce_rest_invalid_address' && isRecord(data.errors)) {
    for (const side of ['shipping', 'billing'] as const) {
      const messages = data.errors[side]
      if (Array.isArray(messages)) {
        const text = messages.filter((message): message is string => typeof message === 'string').join(' ')
        if (text) entries.push([`${side}_address`, text])
      }
    }
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

/** Maps a non-2xx Store API response to a structured error. */
export function errorFromResponse(status: number, body: unknown): TresenError {
  const record = isRecord(body) ? body : {}
  const fields = isRecord(record.data) ? fieldsOf(record.data, record.code) : undefined
  return {
    kind: kindOf(status),
    code: typeof record.code === 'string' && record.code !== '' ? record.code : `http-${status}`,
    status,
    ...(typeof record.message === 'string' ? { serverMessage: record.message } : {}),
    ...(fields ? { fields } : {}),
  }
}

const ENTITIES = new Map([
  ['amp', '&'], ['apos', "'"], ['gt', '>'], ['lt', '<'], ['nbsp', '\u00a0'], ['quot', '"'],
])

/** Decodes common named entities and numeric references once. The result is untrusted text. */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#(?:[xX][0-9a-fA-F]+|[0-9]+)|[a-zA-Z]+);/g, (entity: string, value: string) => {
    if (!value.startsWith('#')) return ENTITIES.get(value) ?? entity
    const hex = value[1]?.toLowerCase() === 'x'
    const point = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10)
    if (point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return entity
    return String.fromCodePoint(point)
  })
}
