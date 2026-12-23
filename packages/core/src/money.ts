import { fail, isRecord, ok, type Result } from './errors.ts'

/** An integer in the smallest unit of a currency, for example cents. */
export type Minor = number & { readonly __minor: unique symbol }

export interface Money {
  amount: Minor
  currency: string
  minorUnit: number
}

const DIGITS = /^-?\d+$/
const CURRENCY = /^[A-Z]{3}$/
const MAX_MINOR_UNIT = 8

/** Accepts digit strings only, because the Store API sends amounts in minor units as strings. */
export function parseMinor(value: unknown): Result<Minor> {
  if (typeof value !== 'string' || !DIGITS.test(value)) return fail('protocol', 'invalid-amount')
  // Adding zero turns -0 into 0.
  const amount = Number(value) + 0
  return Number.isSafeInteger(amount) ? ok(amount as Minor) : fail('protocol', 'unsafe-amount')
}

/** Reads one amount from an object that also carries the Store API currency fields. */
export function parseMoney(source: unknown, field: string): Result<Money> {
  if (!isRecord(source)) return fail('protocol', 'invalid-amount')
  const { currency_code: currency, currency_minor_unit: minorUnit } = source
  if (typeof currency !== 'string' || !CURRENCY.test(currency)) return fail('protocol', 'invalid-currency')
  if (typeof minorUnit !== 'number' || !Number.isInteger(minorUnit) || minorUnit < 0 || minorUnit > MAX_MINOR_UNIT) {
    return fail('protocol', 'invalid-precision')
  }
  const amount = parseMinor(source[field])
  return amount.ok ? ok({ amount: amount.value, currency, minorUnit }) : amount
}
