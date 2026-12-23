<script setup lang="ts">
const { cart } = useTresenCart()
const { open } = useTresenCheckout()
const count = computed(() => cart.value?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0)
</script>

<template>
  <header>
    <NuxtLink to="/" class="brand">Tresen example shop</NuxtLink>
    <span class="badge">Test mode, no real money</span>
    <NuxtLink to="/checkout" data-test="to-checkout">Checkout ({{ open ? 'open payment' : count }})</NuxtLink>
  </header>
  <main><NuxtPage /></main>
</template>
