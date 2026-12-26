import type { Amount, Cart } from './cart.ts'
import { isRecord, ok, type Result, type TresenError } from './errors.ts'
import { parseMoney, type Money } from './money.ts'

/** A cart as the server reports it. The session adds the revision. */
export type Contents = Omit<Cart, 'revision'>

class Malformed extends Error {
  readonly error: TresenError
  constructor(error: TresenError) {
    super(error.code)
    this.error = error
  }
}

function must<T>(valid: boolean, value: unknown): T {
  if (!valid) throw new Malformed({ kind: 'protocol', code: 'invalid-cart' })
  return value as T
}

const text = (value: unknown) => must<string>(typeof value === 'string', value)
const id = (value: unknown) => must<string>(typeof value === 'string' && value !== '', value)
const flag = (value: unknown) => must<boolean>(typeof value === 'boolean', value)
const list = (value: unknown) => must<unknown[]>(Array.isArray(value), value)
const record = (value: unknown) => must<Record<string, unknown>>(isRecord(value), value)

function firstImage(value: unknown): string | null {
  const images = list(value)
  if (!images.length) return null
  const image = record(images[0])
  const thumbnail = image.thumbnail === undefined ? '' : text(image.thumbnail)
  const src = image.src === undefined ? '' : text(image.src)
  return thumbnail || src || null
}

export const isQuantity = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0
export const isProductId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0

function packageId(shipment: Record<string, unknown>): number | string {
  const { package_id: value } = shipment
  return must<number | string>(Number.isSafeInteger(value) || typeof value === 'string', value)
}

function readContents(body: unknown): Contents {
  const cart = record(body)
  const totals = record(cart.totals)

  function money(source: unknown, field: string): Money {
    const parsed = parseMoney(source, field)
    if (!parsed.ok) throw new Malformed(parsed.error)
    const { currency, minorUnit } = parsed.value
    must(currency === totals.currency_code && minorUnit === totals.currency_minor_unit, parsed.value)
    return parsed.value
  }

  const amount = (source: unknown, net: string, tax: string): Amount =>
    ({ net: money(source, net), tax: money(source, tax) })

  // Plugins can make single amounts negative, but nobody can pay a negative total.
  const total = money(totals, 'total_price')
  must(total.amount >= 0, total)

  const shipments = list(cart.shipping_rates).map(record)

  return {
    // The server sends an empty array for an item whose product no longer exists.
    items: list(cart.items).filter((entry) => !(Array.isArray(entry) && entry.length === 0)).map((entry) => {
      const item = record(entry)
      return {
        key: id(item.key),
        productId: must<number>(isProductId(item.id), item.id),
        name: text(item.name),
        sku: text(item.sku),
        image: firstImage(item.images),
        quantity: must<number>(isQuantity(item.quantity), item.quantity),
        subtotal: amount(item.totals, 'line_subtotal', 'line_subtotal_tax'),
        price: money(item.prices, 'price'),
        total: amount(item.totals, 'line_total', 'line_total_tax'),
      }
    }),
    coupons: list(cart.coupons).map((entry) => id(record(entry).code)),
    packages: shipments.map(packageId),
    rates: shipments.flatMap((shipment) => list(shipment.shipping_rates).map((option) => {
      const rate = record(option)
      return {
        packageId: packageId(shipment),
        id: text(rate.rate_id),
        name: text(rate.name),
        selected: flag(rate.selected),
        cost: amount(rate, 'price', 'taxes'),
      }
    })),
    needsShipping: flag(cart.needs_shipping),
    needsPayment: flag(cart.needs_payment),
    gateways: list(cart.payment_methods).map(id),
    issues: list(cart.errors).map((entry) => {
      const issue = record(entry)
      return { code: String(issue.code), serverMessage: text(issue.message) }
    }),
    subtotal: amount(totals, 'total_items', 'total_items_tax'),
    discount: amount(totals, 'total_discount', 'total_discount_tax'),
    fees: amount(totals, 'total_fees', 'total_fees_tax'),
    shipping: totals.total_shipping === null ? null : amount(totals, 'total_shipping', 'total_shipping_tax'),
    tax: money(totals, 'total_tax'),
    total,
  }
}

/** Validates a Store API cart. */
export function parseContents(body: unknown): Result<Contents> {
  try {
    return ok(readContents(body))
  } catch (error) {
    if (error instanceof Malformed) return { ok: false, error: error.error }
    throw error
  }
}
