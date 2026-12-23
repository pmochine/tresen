import { isRecord } from './errors.ts'

/**
 * Returns the customer that a cart token belongs to, or null if the token is
 * unreadable. This does not prove that the token is genuine. Only the server can.
 */
export function cartOwner(token: string): string | null {
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const claims: unknown = JSON.parse(atob(payload.replaceAll('-', '+').replaceAll('_', '/')))
    const owner = isRecord(claims) ? claims.user_id : undefined
    return (typeof owner === 'string' && owner !== '') || typeof owner === 'number' ? String(owner) : null
  } catch {
    return null
  }
}
