import { expect, it } from 'vitest'
import { errorFromResponse } from '../src/errors.ts'

it('keeps the server code and message as data', () => {
  expect(errorFromResponse(400, {
    code: 'rest_invalid_param', message: '<b>Bad</b>', data: { status: 400, params: { email: 'Invalid', nested: {} } },
  })).toEqual({
    kind: 'validation', code: 'rest_invalid_param', status: 400, serverMessage: '<b>Bad</b>', fields: { email: 'Invalid' },
  })
})

it.each([
  [401, 'session'], [403, 'session'], [402, 'gateway'], [404, 'validation'],
  [409, 'conflict'], [429, 'busy'], [500, 'transport'],
])('maps status %i to %s without a usable body', (status, kind) => {
  expect(errorFromResponse(status, undefined)).toEqual({ kind, code: `http-${status}`, status })
})
