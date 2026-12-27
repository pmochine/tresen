import { createShop } from '@tresen/browser'
import { defineNuxtPlugin, onNuxtReady, useRuntimeConfig } from 'nuxt/app'
import { createState } from './state.ts'

export default defineNuxtPlugin({
  name: 'tresen',
  // The router copies the address in the group "pre", which is -20. This plugin must remove the order key first.
  order: -21,
  setup() {
    const { backend } = useRuntimeConfig().public.tresen as { backend: string }
    if (!URL.canParse(backend)) {
      throw new Error('Set "tresen.backend" in nuxt.config.ts to the full address of your WordPress site.')
    }
    const shop = createShop({ backend })
    // Before that, a change could break the hydration of the page.
    if (import.meta.client) onNuxtReady(() => { shop.start() })
    return { provide: { tresen: createState(shop) } }
  },
})
