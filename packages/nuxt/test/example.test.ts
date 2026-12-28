import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import * as Vue from 'vue'
import { compileTemplate, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'
import { decodeHtmlEntities } from '@tresen/core'
import { explain, issuesOf } from '../../../examples/shared/format.ts'

it('shows server messages as decoded text and explains a damaged session', () => {
  expect(explain({ kind: 'validation', code: 'coupon', serverMessage: 'Coupon &quot;?&quot;' })).toBe('Coupon "?"')
  expect(explain({
    kind: 'validation', code: 'rest_invalid_param', serverMessage: 'Invalid parameter(s): billing_address, shipping_address',
    fields: { billing_address: 'The postcode is not valid.', shipping_address: 'The postcode is not valid.' },
  })).toBe('The postcode is not valid.')
  expect(explain({ kind: 'session', code: 'session-damaged' })).toMatch(/saved checkout.*damaged/i)
  for (const code of ['network', 'http-503', 'cart-empty', 'quantity-changed', 'cart-token-expired']) {
    expect(explain({ kind: 'transport', code })).not.toContain(code)
  }
})

it.each(['http', 'https'])('sets the example origin and return URL before starting the %s shop', (scheme) => {
  const script = fileURLToPath(new URL('../../../examples/start.sh', import.meta.url))
  // Only source the shop configuration. Stop before any service starts.
  const config = execFileSync('bash', ['-c', `
    pnpm() { :; }
    function .() {
      if [[ "$1" == */shop.sh ]]; then
        source "$1"
        clean() { :; }
        start_shop() { printf '%s\\n' "\${options[@]}"; exit; }
      fi
    }
    source "$0"
  `, script, 'nuxt', scheme], { encoding: 'utf8', env: { PATH: process.env.PATH } })
  const origin = `${scheme}://localhost:3000`
  expect(config).toContain(`define('TRESEN_ORIGINS', ['${origin}'])`)
  expect(config).toContain(`define('TRESEN_RETURN_URL', '${origin}/checkout/complete')`)
})

it('shows only the express wallet before address entry and only the regular wallet afterwards', async () => {
  const file = new URL('../../../examples/nuxt/app/pages/checkout/index.vue', import.meta.url)
  const { descriptor } = parse(readFileSync(file, 'utf8'))
  const compiled = compileTemplate({
    source: descriptor.template!.content, filename: 'index.vue', id: 'checkout', compilerOptions: { mode: 'function' },
  })
  expect(compiled.errors).toEqual([])
  const render = new Function('Vue', compiled.code)(Vue)
  const WalletButtons = Vue.defineComponent({
    props: { express: Boolean },
    setup: (props) => () => Vue.h('div', { 'data-wallet': props.express ? 'express' : 'regular' }),
  })
  const page = (addressSaved: boolean, stripeKey = 'pk_test_example') => renderToString(Vue.h({
    render,
    components: { WalletButtons, NuxtLink: () => Vue.h('a'), CardField: () => Vue.h('div') },
    setup: () => ({
      stripeKey, addressSaved, form: {}, progress: '', problem: '', unfinished: false, pending: false, saving: false, payWithWallet: () => {}, cartError: null,
      method: 'bacs', formatMoney: () => '', formatGross: () => '', decodeHtmlEntities, issuesOf,
      cart: {
        issues: [], items: [{ key: 'tea', name: 'Tea &amp; cup', quantity: 2 }], needsShipping: true, rates: [], gateways: [],
        discount: { net: { amount: 0 } }, fees: { net: { amount: 0 } }, shipping: null,
      },
    }),
  }))

  const before = await page(false)
  expect(before).toMatch(/data-wallet="express"[^]*<form/)
  expect(before).not.toContain('data-wallet="regular"')
  const after = await page(true)
  expect(after).toMatch(/<form[^]*data-wallet="regular"/)
  expect(after).not.toContain('data-wallet="express"')
  expect(after).toContain('2 × Tea &amp; cup')
  // Without a Stripe account, the example offers only the bank transfer.
  const keyless = await page(false, '') + await page(true, '')
  expect(keyless).not.toMatch(/data-wallet|value="stripe"/)
  expect(keyless).toContain('value="bacs"')
})
