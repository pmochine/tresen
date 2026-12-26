import { expect, it } from 'vitest'
import { errorFromResponse } from '../src/errors.ts'
import * as core from '../src/index.ts'

it('keeps the server code and message as data', () => {
  expect(errorFromResponse(400, {
    code: 'rest_invalid_param', message: '&lt;b&gt;Bad&lt;/b&gt;', data: { status: 400, params: { email: 'Invalid', nested: {} } },
  })).toEqual({
    kind: 'validation', code: 'rest_invalid_param', status: 400, serverMessage: '&lt;b&gt;Bad&lt;/b&gt;', fields: { email: 'Invalid' },
  })
})

it('decodes WordPress escapes and numeric entities as text in one pass', () => {
  expect(core.decodeHtmlEntities('&quot;&apos;&#039; &lt;b&gt;&amp;&lt;/b&gt;&nbsp;&#65;&#x1F60A;'))
    .toBe('"\'\' <b>&</b>\u00a0A😊')
  expect(core.decodeHtmlEntities('&amp;quot; &missing; &#xD800; &#1114112; &#0; &quot'))
    .toBe('&quot; &missing; &#xD800; &#1114112; &#0; &quot')
})

it('keeps the address sides from WooCommerce checkout validation', () => {
  const result = errorFromResponse(400, {
    code: 'woocommerce_rest_invalid_address', message: 'Address refused', data: {
      errors: { shipping: ['City is required'], billing: ['Postcode is required'] },
    },
  })
  expect(result.fields).toEqual({ shipping_address: 'City is required', billing_address: 'Postcode is required' })
})

it.each([
  [401, 'session'], [403, 'session'], [402, 'gateway'], [404, 'validation'],
  [409, 'conflict'], [429, 'busy'], [500, 'transport'],
])('maps status %i to %s without a usable body', (status, kind) => {
  expect(errorFromResponse(status, undefined)).toEqual({ kind, code: `http-${status}`, status })
})
