import { describe, expect, it } from 'vitest'
import type { Cart, Customer } from '../src/cart.ts'
import { payPal } from '../src/payments/paypal.ts'

const link = 'https://www.sandbox.paypal.com/checkoutnow?token=5AB12345CD678901E'
const read = (redirect: string, status = 'success', sandbox = true) => payPal({ sandbox }).interpret?.({ status, details: { redirect } }, 42)

describe('payPal', () => {
  it('sends the customer to PayPal', () => {
    expect(read(link)).toEqual({ kind: 'redirect', url: link })
    const live = link.replace('sandbox.', '')
    expect(read(live, 'success', false)).toEqual({ kind: 'redirect', url: live })
  })

  it.each([
    '', '/checkout', 'javascript:alert(1)', link.replace('https', 'http'), link.replace('.com', '.com:8443'), link.replace('.com', '.com.example.org'),
    link.replace('www', 'user:pass@www'), link.replace('sandbox.', ''), link.replace('checkoutnow', 'signin'), link.replace(/=.*/, '='),
    'https://shop.example/order-received/42',
  ])('only verifies after %j', (redirect) => {
    expect(read(redirect)).toEqual({ kind: 'verify' })
  })

  it('does not open PayPal after an error or the test website in a real shop', () => {
    expect(read(link, 'failure')).toEqual({ kind: 'verify' })
    expect(read(link, 'success', false)).toEqual({ kind: 'verify' })
  })

  it('gets a new reCAPTCHA token for every order', async () => {
    let count = 0
    const adapter = payPal({ recaptcha: async () => ({ token: `t${++count}`, version: 'v3' }) })
    const prepare = () => adapter.prepare({} as Customer, {} as Cart)
    expect(await prepare()).toEqual({ ok: true, value: { data: [], extensions: { ppcp_recaptcha: { token: 't1', version: 'v3' } } } })
    expect(await prepare()).toMatchObject({ value: { extensions: { ppcp_recaptcha: { token: 't2' } } } })
    expect(await payPal({ recaptcha: async () => ({ token: '', version: 'v3' }) }).prepare({} as Customer, {} as Cart)).toMatchObject({ ok: false })
  })
})
