/** Builds an unsigned token with the shape of a cart token. */
export const cartToken = (owner: string, serial = 0): string => {
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  return `${encode({ alg: 'HS256' })}.${encode({ user_id: owner, exp: serial })}.signature`
}
