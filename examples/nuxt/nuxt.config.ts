export default defineNuxtConfig({
  modules: ['@tresen/nuxt'],
  css: ['~/assets/shop.css'],
  compatibilityDate: '2026-12-01',
  telemetry: false,
  app: { head: { htmlAttrs: { lang: 'en' }, title: 'Tresen example shop' } },
  tresen: { backend: 'http://localhost:8787' },
})
