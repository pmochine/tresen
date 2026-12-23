import { expect, it } from 'vitest'
import { cartOwner } from '../src/token.ts'
import { cartToken } from './tokens.ts'

it('finds the same owner in a renewed token', () => {
  expect(cartOwner(cartToken('t_1', 1))).toBe('t_1')
  expect(cartOwner(cartToken('t_1', 2))).toBe('t_1')
  expect(cartOwner(cartToken('t_ÿ?>~~'))).not.toBeNull()
})

it('accepts a numeric customer ID', () => {
  expect(cartOwner(`a.${btoa('{"user_id":7}')}.c`)).toBe('7')
})

it.each(['', 'abc', 'a.b.c', `a.${btoa('{}')}.c`, `a.${btoa('null')}.c`])('rejects %j', (token) => {
  expect(cartOwner(token)).toBeNull()
})
