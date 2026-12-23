import { describe, expect, it } from 'vitest'
import { parseMinor, parseMoney } from '../src/money.ts'

describe('parseMinor', () => {
  it.each([['0', 0], ['1999', 1999], ['-500', -500], ['-0', 0], ['9007199254740991', Number.MAX_SAFE_INTEGER]])('accepts %s', (input, amount) => {
    expect(parseMinor(input)).toEqual({ ok: true, value: amount })
  })

  it.each([['19.99'], ['--1'], ['-'], [''], [' 1'], ['1e3'], ['1\n'], [1999], [null], [undefined]])('rejects %j', (input) => {
    expect(parseMinor(input)).toMatchObject({ ok: false, error: { kind: 'protocol', code: 'invalid-amount' } })
  })

  it('rejects amounts that lose precision', () => {
    expect(parseMinor('9007199254740992')).toMatchObject({ ok: false, error: { code: 'unsafe-amount' } })
  })
})

describe('parseMoney', () => {
  const totals = { currency_code: 'EUR', currency_minor_unit: 2, total_price: '1999' }

  it.each([['JPY', 0], ['EUR', 2], ['KWD', 3], ['BTC', 8]])('preserves the precision of %s', (currency, minorUnit) => {
    expect(parseMoney({ currency_code: currency, currency_minor_unit: minorUnit, total_price: '1999' }, 'total_price'))
      .toEqual({ ok: true, value: { amount: 1999, currency, minorUnit } })
  })

  it.each([
    [{ ...totals, currency_code: 'eur' }, 'invalid-currency'],
    [{ ...totals, currency_minor_unit: '2' }, 'invalid-precision'],
    [{ ...totals, currency_minor_unit: 1.5 }, 'invalid-precision'],
    [{ ...totals, currency_minor_unit: -1 }, 'invalid-precision'],
    [{ ...totals, currency_minor_unit: 9 }, 'invalid-precision'],
    [{ ...totals, total_price: undefined }, 'invalid-amount'],
    [null, 'invalid-amount'],
  ])('rejects malformed totals %#', (source, code) => {
    expect(parseMoney(source, 'total_price')).toMatchObject({ ok: false, error: { kind: 'protocol', code } })
  })
})
