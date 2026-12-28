<script setup lang="ts">
import { decodeHtmlEntities, type Outcome, type Result } from '@tresen/core'
import { bankTransfer } from '@tresen/core/bacs'
import { payPal } from '@tresen/core/paypal'
import { reveal } from 'tresen-example-shared/focus'

const { public: { tresen: { stripeKey } } } = useRuntimeConfig()
const { cart, pending, error: cartError, refresh, customer: sendCustomer, shipping } = useTresenCart()
const { state, open, outcome, error, submit, recover, cancel } = useTresenCheckout()
const card = useTemplateRef('card')
const method = ref<'stripe' | 'paypal' | 'bacs'>(stripeKey ? 'stripe' : 'bacs')
const addressSaved = ref(false)
const saving = ref(false)
// The items that the customer saw here. Another tab can change the cart at any time.
const seen = ref('')
const changed = ref(false)
const refused = computed(() => refusedField(cartError.value))
const steps = useTemplateRef('steps')
const vReveal = { mounted: reveal }
// The state keeps the address when the customer goes back to the products and returns.
const form = useState('address', () => ({ email: '', firstName: 'Test', lastName: 'Customer', address1: 'Street 1', postcode: '10115', city: 'Berlin' }))

const RUNNING = { preparing: 'We check your cart.', submitting: 'We send your order.', challenging: 'Your bank asks for your approval.', verifying: 'We check your payment.' }
const progress = computed(() => state.value in RUNNING ? RUNNING[state.value as keyof typeof RUNNING] : '')
const unfinished = computed(() => open.value && !progress.value)
const problem = computed(() => {
  // The result of an earlier try must not stay on the page while the next one runs.
  if (progress.value) return ''
  if (changed.value) return explain({ kind: 'conflict', code: 'cart-changed' })
  if (error.value) return explain(error.value)
  if (outcome.value?.state === 'failed') return `Your payment failed. ${decodeHtmlEntities(outcome.value.serverMessage ?? '')} You can try again.`
  if (outcome.value?.state === 'cancelled') {
    // With a message, the payment method refused the order, for example because the customer already paid for the same cart.
    const reason = decodeHtmlEntities(outcome.value.serverMessage ?? '')
    return reason ? `Your order was cancelled. ${reason}` : 'The payment was cancelled. You can try again.'
  }
  if (outcome.value?.state === 'check-email') return 'We cannot find your order. Look at your email before you order again.'
  return ''
})

function customer() {
  const { email, ...name } = form.value
  const address = { ...name, country: 'DE' }
  return { billing: { ...address, email }, shipping: address }
}

async function saveAddress() {
  saving.value = true
  const { ok } = await sendCustomer(customer())
  saving.value = false
  see()
  await showAddress(ok, ok ? 'legend' : '[aria-invalid=true], button')
}

/** While the form saves, it is inert, and then it shows other fields. So the browser forgets the focus. */
async function showAddress(saved: boolean, target: string) {
  addressSaved.value = saved
  await nextTick()
  steps.value?.querySelector<HTMLElement>(target)?.focus()
}

function see() {
  seen.value = cart.value?.revision ?? ''
}

const PLACED = new Set(['paid', 'awaiting-transfer', 'on-hold', 'refunded'])
async function settle(result: Result<Outcome | null>, cancelling = false) {
  if (result.ok && result.value?.state === 'redirect') location.assign(result.value.url)
  else if (result.ok && result.value && PLACED.has(result.value.state)) await navigateTo(cancelling ? '/checkout/complete?kept' : '/checkout/complete')
}

const payWithWallet: Parameters<typeof useTresenWallet>[1] = async ({ customer: walletCustomer, payment, reviewed }) => {
  const result = await submit({ customer: walletCustomer ?? customer(), payment, reviewed })
  await settle(result)
  return result
}

async function order() {
  const payment = method.value === 'bacs' ? bankTransfer() : method.value === 'paypal' ? payPal({ sandbox: true }) : card.value?.payment()
  if (!cart.value || !payment) return
  changed.value = cart.value.revision !== seen.value
  see()
  if (changed.value) return
  await settle(await submit({ customer: customer(), payment, reviewed: cart.value }))
  // After a refusal, the page shows the new cart and asks again.
  see()
}

onMounted(async () => {
  // Only for tests: the gateway refuses a second payment for the same email address and cart.
  // A real shop must keep this protection, so never invent an address there.
  form.value.email ||= `customer-${crypto.randomUUID().slice(0, 8)}@example.com`
  // Continues a payment that a reload interrupted.
  await settle(await recover())
})
</script>

<template>
  <h1>Checkout</h1>
  <p v-if="problem" :key="problem" v-reveal class="error" role="alert" data-test="problem">{{ problem }}</p>
  <p v-if="issuesOf(cart)" class="error" role="alert" data-test="issues">{{ issuesOf(cart) }} <NuxtLink to="/">Change the cart</NuxtLink></p>
  <p v-if="progress" class="notice" role="status" data-test="progress">{{ progress }}</p>

  <section v-if="unfinished" class="notice" data-test="unfinished">
    <h2 v-reveal>Your payment is not finished</h2>
    <p>The cart stays locked until it is clear what happened to your payment. So you never pay twice.</p>
    <div class="actions">
      <button @click="async () => settle(await recover())">Check again</button>
      <button @click="async () => settle(await cancel(), true)">Cancel the payment</button>
    </div>
  </section>

  <!-- Without an answer of the shop, nobody knows if the cart is empty. -->
  <p v-else-if="cartError && !cart && !progress" class="error" role="alert">{{ explain(cartError) }} <button @click="refresh">Try again</button></p>
  <p v-else-if="!cart?.items.length && !progress">The cart is empty. <NuxtLink to="/">Go to the products</NuxtLink></p>

  <WalletButtons v-if="stripeKey && cart?.items.length && !unfinished && !addressSaved" express :approve="payWithWallet" :inert="progress !== ''" />

  <form ref="steps" v-show="cart?.items.length && !unfinished" :inert="progress !== '' || saving" @submit.prevent="addressSaved || saveAddress()">
    <fieldset v-if="addressSaved">
      <legend tabindex="-1">1. Address</legend>
      <p>{{ form.firstName }} {{ form.lastName }}<br>{{ form.address1 }}<br>{{ form.postcode }} {{ form.city }}<br>{{ form.email }}</p>
      <button type="button" @click="showAddress(false, 'input')">Change the address</button>
    </fieldset>
    <fieldset v-else>
      <legend tabindex="-1">1. Address</legend>
      <label>Email <input v-model="form.email" type="email" required :aria-invalid="refused === 'email'" aria-describedby="address-error" autocomplete="email"></label>
      <label>First name <input v-model="form.firstName" required autocomplete="given-name"></label>
      <label>Last name <input v-model="form.lastName" required autocomplete="family-name"></label>
      <label>Street <input v-model="form.address1" required autocomplete="address-line1"></label>
      <label>Postcode <input v-model="form.postcode" required :aria-invalid="refused === 'postcode'" aria-describedby="address-error" autocomplete="postal-code"></label>
      <label>City <input v-model="form.city" required autocomplete="address-level2"></label>
      <button>Continue</button>
    </fieldset>
    <p v-if="cartError" id="address-error" class="error" role="alert">{{ explain(cartError) }}</p>

    <template v-if="addressSaved && cart">
      <fieldset v-if="cart.needsShipping">
        <legend>2. Shipping</legend>
        <label v-for="rate in cart.rates" :key="rate.id" class="choice">
          <input type="radio" name="rate" :checked="rate.selected" @change="shipping(rate.packageId, rate.id)">
          {{ rate.name }} ({{ formatGross(rate.cost) }})
        </label>
      </fieldset>

      <fieldset>
        <legend>3. Payment</legend>
        <WalletButtons v-if="stripeKey" :approve="payWithWallet" />
        <label v-if="stripeKey" class="choice"><input v-model="method" type="radio" value="stripe"> Card</label>
        <label v-if="cart.gateways.includes('ppcp-gateway')" class="choice"><input v-model="method" type="radio" value="paypal"> PayPal</label>
        <label class="choice"><input v-model="method" type="radio" value="bacs"> Bank transfer</label>
        <CardField v-if="method === 'stripe'" ref="card" />
      </fieldset>

      <fieldset data-test="summary">
        <legend>4. Your order</legend>
        <dl>
          <template v-for="item in cart.items" :key="item.key">
            <dt>{{ item.quantity }} × {{ decodeHtmlEntities(item.name) }}</dt><dd>{{ formatGross(item.subtotal) }}</dd>
          </template>
          <template v-if="cart.discount.net.amount"><dt>Discount</dt><dd>−{{ formatGross(cart.discount) }}</dd></template>
          <template v-if="cart.fees.net.amount"><dt>Fees</dt><dd>{{ formatGross(cart.fees) }}</dd></template>
          <template v-if="cart.shipping"><dt>Shipping</dt><dd>{{ formatGross(cart.shipping) }}</dd></template>
        </dl>
        <p class="total">Total <strong data-test="total">{{ formatMoney(cart.total) }}</strong></p>
        <p>Includes {{ formatMoney(cart.tax) }} tax.</p>
      </fieldset>
      <!-- Only a click orders. The Enter key in a field must not. -->
      <button type="button" class="pay" @click="order" :disabled="pending || (method === 'stripe' && !card?.complete)">Order and pay</button>
    </template>
  </form>
</template>
