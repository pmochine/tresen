import { addImports, addPlugin, createResolver, defineNuxtModule } from '@nuxt/kit'

export interface ModuleOptions {
  /** Address of your WordPress site, for example https://wp.example. NUXT_PUBLIC_TRESEN_BACKEND replaces it. */
  backend?: string
  /** Publishable key of Stripe. Only `useTresenCard()` needs it. NUXT_PUBLIC_TRESEN_STRIPE_KEY replaces it. */
  stripeKey?: string
}

export default defineNuxtModule<ModuleOptions>({
  meta: { name: '@tresen/nuxt', configKey: 'tresen', compatibility: { nuxt: '^4.7.0' } },
  defaults: { backend: '', stripeKey: '' },
  setup(options, nuxt) {
    const { resolve } = createResolver(import.meta.url)
    const runtime = resolve('./runtime')
    nuxt.options.runtimeConfig.public.tresen = { backend: options.backend ?? '', stripeKey: options.stripeKey ?? '' }
    // The runtime imports from Nuxt, so Nuxt must bundle it.
    nuxt.options.build.transpile.push(runtime)
    // Otherwise the development server finds this package late and reloads the page during a checkout.
    nuxt.options.vite.optimizeDeps ??= {}
    nuxt.options.vite.optimizeDeps.include = [...nuxt.options.vite.optimizeDeps.include ?? [], '@tresen/nuxt > @stripe/stripe-js/pure']
    addPlugin(resolve('./runtime/plugin'))
    for (const name of ['useTresenCart', 'useTresenCheckout', 'useTresenOrder', 'useTresenCard']) {
      addImports({ name, from: resolve(name === 'useTresenCard' ? './runtime/card' : './runtime/composables') })
    }
  },
})
