<script setup lang="ts">
const { approve, express } = defineProps<{ approve: Parameters<typeof useTresenWallet>[1]; express?: boolean }>()
const container = useTemplateRef<HTMLElement>('container')
const { status } = useTresenWallet(container, (approval) => approve(approval), {
  // A test shop shows the buttons also if the wallet holds no card yet.
  element: { paymentMethods: { applePay: 'always', googlePay: 'always' } },
  ...(express && { express: { countries: ['DE'] } }),
})
</script>

<template>
  <div ref="container" data-test="wallet" :data-status="status" />
  <p v-if="status === 'unavailable' && !express">This browser offers neither Apple Pay nor Google Pay here.</p>
  <p v-if="status === 'failed'">The wallets did not load. Use another payment method.</p>
</template>
