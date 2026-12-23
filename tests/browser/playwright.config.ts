import { defineConfig } from '@playwright/test'

export default defineConfig({
  testMatch: '*.browser.ts',
  // The tests share one shop.
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  forbidOnly: true,
  use: { baseURL: 'http://localhost:3000', testIdAttribute: 'data-test' },
})
