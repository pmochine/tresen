import { fail, isRecord, ok, type Result } from '../errors.ts'
import type { OrderRef } from '../session.ts'

/** The answer of the payment gateway. It is no proof of a payment. */
export interface PaymentResult {
  status: string
  details: Readonly<Record<string, string>>
}

export interface Placement {
  ref: OrderRef
  payment: PaymentResult
}

function parsePayment(value: unknown): PaymentResult {
  const result = isRecord(value) ? value : {}
  const entries = Array.isArray(result.payment_details) ? result.payment_details : []
  return {
    status: typeof result.payment_status === 'string' ? result.payment_status : '',
    details: Object.fromEntries(entries.flatMap((entry: unknown) =>
      isRecord(entry) && typeof entry.key === 'string' && typeof entry.value === 'string' ? [[entry.key, entry.value]] : [])),
  }
}

export function parsePlacement(body: unknown): Result<Placement> {
  if (!isRecord(body)) return fail('protocol', 'invalid-order-reference')
  const { order_id: id, order_key: key } = body
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && typeof key === 'string' && key !== ''
    ? ok({ ref: { id, key }, payment: parsePayment(body.payment_result) })
    : fail('protocol', 'invalid-order-reference')
}
