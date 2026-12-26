<script setup lang="ts">
const container = useTemplateRef<HTMLElement>('container')
const { status, message, complete, payment } = useTresenCard(container, { element: { hidePostalCode: true } })
defineExpose({ payment, complete })

const TEST_CARDS = [
  ['4242 4242 4242 4242', 'Payment works'],
  ['4000 0000 0000 3220', 'The bank asks for approval (3D Secure)'],
  ['4000 0000 0000 0002', 'The bank declines the card'],
  ['4000 0000 0000 9995', 'Not enough money'],
  ['4000 0084 0000 1629', 'Declined after the approval'],
]
</script>

<template>
  <div ref="container" class="card-field" data-test="card" :data-status="status" />
  <p v-if="status === 'loading'">Stripe loads.</p>
  <p v-if="status === 'failed'" class="error" role="alert">Stripe did not load. Use another payment method, or reload the page.</p>
  <p v-if="message" class="error" role="alert">{{ message }}</p>
  <details open>
    <summary>Test cards</summary>
    <p>Use any date in the future and any three digits as the code.</p>
    <table>
      <tbody><tr v-for="[number, result] in TEST_CARDS" :key="number"><td><code>{{ number }}</code></td><td>{{ result }}</td></tr></tbody>
    </table>
  </details>
</template>
