import type { Money } from '../money.ts'
import type { OrderStatus } from './orders.ts'

interface Verified {
  orderId: number
  /** The amount of the real order. The server accepts a lower amount than the reviewed one. */
  total: Money
  /** Fields that the shop adds with its own PHP filter. */
  extra: Readonly<Record<string, unknown>>
  /** Untrusted text from the server that can contain HTML entities. Never render it as HTML. */
  serverMessage?: string
}

export type Outcome =
  /** `on-hold`: the order is placed, but the shop must first capture or examine the payment. */
  | ({ state: 'paid' | 'awaiting-transfer' | 'on-hold' | 'pending' | 'failed' | 'cancelled' | 'refunded' } & Verified)
  /** The order exists, and the customer must pay at this address. The cart stays locked. */
  | { state: 'redirect'; orderId: number; url: string }
  /** Nobody knows yet if an order exists. The cart stays locked. */
  | { state: 'unknown'; orderId?: number }
  /** The shop deleted the order of this checkout, so only an email can tell more. */
  | { state: 'check-email' }

/** Nobody can charge the customer with these gateways, so an unpaid order is harmless. */
const OFFLINE = new Set(['bacs'])

const isOffline = (gateway: string): boolean => OFFLINE.has(gateway)

/** Without a gateway the order is free, so nobody can charge the customer either. */
export const isChargeless = (gateway: string): boolean => gateway === '' || isOffline(gateway)

/** The payment never started, although the order exists. */
export const isUntouched = (order: OrderStatus): boolean =>
  isChargeless(order.gateway) && !order.hasPaymentDate && (order.status === 'checkout-draft' || order.status === 'pending')

export const isFinal = (outcome: Outcome): boolean => outcome.state !== 'unknown' && outcome.state !== 'pending' && outcome.state !== 'redirect'

/** `gateway` is the gateway of the open attempt, if there is one. */
export function interpretOrder(order: OrderStatus, gateway?: string): Outcome {
  const verified = { orderId: order.id, total: order.total, extra: order.extra }
  const unknown: Outcome = { state: 'unknown', orderId: order.id }

  if (order.status === 'refunded') return { state: 'refunded', ...verified }
  const renamed = gateway !== undefined && order.gateway !== gateway
  // The provider of the attempt can still take the money, but the plugin asks only the gateway of the order.
  if (renamed && !isChargeless(gateway)) return unknown
  if (order.status === 'failed' || order.status === 'cancelled') {
    // An order with a payment date took money once, so a person has to look at it.
    return order.hasPaymentDate ? unknown : { state: order.status, ...verified }
  }
  if (renamed) return unknown
  if (order.status === 'processing' || order.status === 'completed') {
    // Cash on delivery reaches these states before anybody paid, but then the payment date is missing.
    return order.needsPayment || !order.hasPaymentDate ? unknown : { state: 'paid', ...verified }
  }
  if (order.status === 'on-hold') {
    // With a payment date, the shop examines a transfer that it already recorded. A second one would be wrong.
    return { state: isOffline(order.gateway) && !order.hasPaymentDate ? 'awaiting-transfer' : 'on-hold', ...verified }
  }
  if (order.status === 'pending') return { state: 'pending', ...verified }
  return !['checkout-draft', 'trash'].includes(order.status) && order.hasPaymentDate && !order.needsPayment
    ? { state: 'paid', ...verified }
    : unknown
}
