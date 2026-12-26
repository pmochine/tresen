<script setup lang="ts">
const { outcome, error, load } = useTresenOrder()
const loading = ref(true)
const known = ref(true)

const TITLES: Record<string, string> = {
  paid: 'Thank you, your payment arrived.',
  'awaiting-transfer': 'Thank you, we wait for your bank transfer.',
  'on-hold': 'Thank you, we check your payment.',
  pending: 'Your payment is not finished.',
  redirect: 'Your payment is not finished.',
  unknown: 'We do not know the result of your payment yet.',
  failed: 'Your payment failed.',
  cancelled: 'Your order was cancelled.',
  refunded: 'We refunded your order.',
  'check-email': 'We cannot find your order. Look at your email before you order again.',
}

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
  <p v-else-if="error" class="error" role="alert">{{ explain(error) }}</p>
  <template v-else-if="outcome">
    <h1 data-test="result" :data-state="outcome.state">{{ TITLES[outcome.state] }}</h1>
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
