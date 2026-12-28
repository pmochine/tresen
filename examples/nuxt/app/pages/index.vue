<script setup lang="ts">
const { public: { tresen } } = useRuntimeConfig()
interface Product { id: number; name: string; is_in_stock: boolean; prices: { price: string; currency_code: string; currency_minor_unit: number } }
const { data: products, error: failure } = await useFetch<Product[]>('/wp-json/wc/store/v1/products', { baseURL: tresen.backend })
const { cart, pending, error, refresh, add, update, remove } = useTresenCart()
const { open } = useTresenCheckout()
const cartTitle = useTemplateRef('cart-title')

async function removeItem(change: Parameters<typeof remove>[0]) {
  // The button goes away together with the item, so the keyboard needs another place.
  if ((await remove(change)).ok) cartTitle.value?.focus()
}
const priceOf = ({ prices }: Product) => formatMinor(Number(prices.price), prices.currency_code, prices.currency_minor_unit)
</script>

<template>
  <h1>Products</h1>
  <p>All prices include tax. Shipping is extra.</p>
  <p v-if="failure" class="error">WordPress does not answer. Start the shop with <code>pnpm example</code>.</p>
  <p v-if="open" class="notice">A payment is still open, so the cart is locked. <NuxtLink to="/checkout">Go to the checkout</NuxtLink></p>
  <!-- During a change, a button does nothing. A disabled one would lose the focus of the keyboard. -->
  <ul class="products">
    <li v-for="product in products" :key="product.id">
      <strong>{{ product.name }}</strong>
      <span>{{ priceOf(product) }}</span>
      <button v-if="product.is_in_stock" :disabled="open" :aria-disabled="pending" @click="pending || add(product.id, 1)">Add {{ product.name }}</button>
      <span v-else>Sold out</span>
    </li>
  </ul>

  <h2 ref="cart-title" tabindex="-1">Cart</h2>
  <p v-if="error" class="error" role="alert">{{ explain(error) }} <button v-if="!cart" @click="refresh">Try again</button></p>
  <p v-if="issuesOf(cart)" class="error" role="alert">{{ issuesOf(cart) }}</p>
  <!-- Without an answer of the shop, nobody knows if the cart is empty. -->
  <p v-if="!cart?.items.length && !open && !(error && !cart)">The cart is empty.</p>
  <template v-if="cart?.items.length">
    <ul class="lines">
      <li v-for="item in cart.items" :key="item.key" data-test="line">
        <span>{{ item.name }}</span>
        <span class="quantity">
          <button :aria-label="`One ${item.name} less`" :disabled="open" :aria-disabled="pending || item.quantity < 2" @click="pending || item.quantity < 2 || update({ key: item.key, previous: item.quantity, quantity: item.quantity - 1 })">−</button>
          <span data-test="quantity">{{ item.quantity }}</span>
          <button :aria-label="`One ${item.name} more`" :disabled="open" :aria-disabled="pending" @click="pending || update({ key: item.key, previous: item.quantity, quantity: item.quantity + 1 })">+</button>
        </span>
        <span>{{ formatGross(item.total) }}</span>
        <button :disabled="open" :aria-disabled="pending" @click="pending || removeItem({ key: item.key, previous: item.quantity })">Remove</button>
      </li>
    </ul>
    <p><NuxtLink to="/checkout" class="button">Go to the checkout</NuxtLink></p>
  </template>
</template>
