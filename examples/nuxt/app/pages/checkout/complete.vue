<script setup lang="ts">
import { reveal } from 'tresen-example-shared/focus'

const vReveal = { mounted: reveal }
const { outcome, error, load } = useTresenOrder()
const route = useRoute()
const loading = ref(true)
const known = ref(true)

async function check() {
  loading.value = true
  known.value = await load() !== null
  loading.value = false
}
onMounted(check)
</script>

<template>
  <p v-if="loading" role="status">We look for your order.</p>
  <p v-else-if="!known">This tab knows no order. If you ordered something, look at your email.</p>
  <p v-else-if="error" v-reveal class="error" role="alert">{{ explain(error) }}</p>
  <template v-else-if="outcome">
    <h1 v-reveal data-test="result" :data-state="outcome.state">{{ TITLES[outcome.state] }}</h1>
    <p v-if="keptNote(route.fullPath, outcome.state)" class="notice" data-test="kept">{{ keptNote(route.fullPath, outcome.state) }}</p>
    <dl v-if="'total' in outcome">
      <dt>Order</dt><dd>{{ outcome.orderId }}</dd>
      <dt>Total</dt><dd>{{ formatMoney(outcome.total) }}</dd>
    </dl>
    <p v-if="outcome.state === 'awaiting-transfer'" data-test="transfer">
      Please transfer {{ formatMoney(outcome.total) }} and use “Order {{ outcome.orderId }}” as the reference.
      This test shop has no bank account, so do not send money. A real shop shows its IBAN here.
    </p>
    <p v-if="outcome.state === 'pending' || outcome.state === 'unknown'">
      <button @click="check">Check again</button>
    </p>
  </template>
  <p v-if="!loading && outcome && (outcome.state === 'pending' || outcome.state === 'unknown')">
    <NuxtLink to="/checkout" class="button">Finish or cancel the payment</NuxtLink>
  </p>
  <p v-else-if="!loading && (!known || !outcome)">
    <NuxtLink to="/checkout">Go to the checkout</NuxtLink>
  </p>
  <p><NuxtLink to="/">Back to the products</NuxtLink></p>
</template>
