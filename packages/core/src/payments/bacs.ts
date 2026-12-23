import type { PaymentAdapter } from '../checkout/checkout.ts'
import { ok } from '../errors.ts'

/** Direct bank transfer. The customer pays later, so there is nothing to prepare. */
export const bankTransfer = (): PaymentAdapter => ({
  gateway: 'bacs',
  prepare: async () => ok({ data: [] }),
})
