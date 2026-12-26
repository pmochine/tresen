<script setup lang="ts">
import type { Customer } from '@tresen/core'
import { payPal } from '@tresen/core/paypal'
import { stripeCard } from '@tresen/core/stripe'

const { customer } = defineProps<{ customer: Customer }>()
const { cart } = useTresenCart()
const { submit } = useTresenCheckout()
const card = useTresenCard(useTemplateRef('card'))
const wallet = useTresenWallet(useTemplateRef('wallet'), ({ payment, reviewed }) =>
  submit({ customer, payment, reviewed }))

function pay() {
  if (cart.value) return submit({ customer, payment: payPal(), reviewed: cart.value })
}

defineExpose({ card, wallet, stripeCard })
</script>

<template>
  <div>
    <div ref="card" />
    <div ref="wallet" />
    <button @click="pay">PayPal</button>
  </div>
</template>
