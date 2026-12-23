<script setup lang="ts">
import type { CheckoutInput, Outcome, Result } from '@tresen/core'

const { approve } = defineProps<{ approve: (approval: Pick<CheckoutInput, 'payment' | 'reviewed'>) => Promise<Result<Outcome>> }>()
const container = useTemplateRef<HTMLElement>('container')
const { status } = useTresenWallet(container, (approval) => approve(approval), {
  // A test shop shows the buttons also if the wallet holds no card yet.
  paymentMethods: { applePay: 'always', googlePay: 'always' },
})
</script>

<template>
  <div ref="container" data-test="wallet" :data-status="status" />
  <p v-if="status === 'unavailable'">This browser offers neither Apple Pay nor Google Pay here.</p>
  <p v-if="status === 'failed'">The wallets did not load. Use another payment method.</p>
</template>
