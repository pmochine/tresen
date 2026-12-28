export default defineNuxtConfig({
  modules: ['@tresen/nuxt'],
  css: ['tresen-example-shared/shop.css'],
  imports: { imports: ['explain', 'formatGross', 'formatMinor', 'formatMoney', 'issuesOf', 'keptNote', 'refusedField', 'TITLES'].map((name) => ({ name, from: 'tresen-example-shared/format' })) },
  build: { transpile: ['tresen-example-shared'] },
  compatibilityDate: '2026-12-01',
  telemetry: false,
  app: { head: { htmlAttrs: { lang: 'en' }, title: 'Tresen example shop' } },
  tresen: { backend: 'http://localhost:8787' },
})
