import type { PaymentAdapter } from '../checkout/checkout.ts'
import { fail, ok } from '../errors.ts'

export interface PayPalOptions {
  /** Accept only the test website of PayPal instead of the real one. */
  sandbox?: boolean
  /** Creates a new reCAPTCHA token for every order. Set it if the gateway asks for one. */
  recaptcha?(): Promise<{ token: string; version: 'v2' | 'v3' }>
}

/** Only this page of PayPal may open, because the address comes from the server. */
function approvalUrl(link: string, host: string): string | null {
  if (!URL.canParse(link)) return null
  const url = new URL(link)
  const expected = url.origin === `https://${host}` && url.username === '' && url.password === ''
  return expected && url.pathname === '/checkoutnow' && /^[A-Z0-9]+$/.test(url.searchParams.get('token') ?? '') ? url.href : null
}

/** Payments on the website of PayPal with the plugin "WooCommerce PayPal Payments". */
export function payPal({ sandbox = false, recaptcha }: PayPalOptions = {}): PaymentAdapter {
  const host = sandbox ? 'www.sandbox.paypal.com' : 'www.paypal.com'
  return {
    gateway: 'ppcp-gateway',

    async prepare() {
      if (!recaptcha) return ok({ data: [] })
      const { token, version } = await recaptcha()
      return token === '' ? fail('gateway', 'recaptcha-missing') : ok({ data: [], extensions: { ppcp_recaptcha: { token, version } } })
    },

    interpret({ status, details }) {
      const url = status === 'success' ? approvalUrl(details.redirect ?? '', host) : null
      return url === null ? { kind: 'verify' } : { kind: 'redirect', url }
    },
  }
}
