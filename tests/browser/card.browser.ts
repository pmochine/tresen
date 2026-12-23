import { expect, test, type Locator, type Page } from '@playwright/test'
import { control, pay, result, session, toPayment } from './shop.ts'

// These tests use the published test cards of Stripe in the sandbox.
test.skip(process.env.SANDBOX !== 'stripe', 'needs the keys of a Stripe sandbox')

async function enterCard(page: Page, number: string): Promise<void> {
  await expect(page.getByTestId('card')).toHaveAttribute('data-status', 'ready')
  const field = page.getByTestId('card').frameLocator('iframe').first()
  await field.locator('[name=cardnumber]').fill(number)
  await field.locator('[name=exp-date]').fill('12 / 34')
  await field.locator('[name=cvc]').fill('123')
}

const COMPLETE = '#test-source-authorize-3ds'
const FAIL = '#test-source-fail-3ds'
const CANCEL = 'button:text-is("Cancel")'

/** Finds a button in the dialog of the test bank, which Stripe puts into several frames. */
async function find(page: Page, selector: string): Promise<Locator | null> {
  for (const frame of page.frames()) {
    const button = frame.locator(selector)
    if (await button.isVisible().catch(() => false)) return button
  }
  return null
}

const dialogOpens = (page: Page) =>
  expect.poll(async () => await find(page, COMPLETE) !== null, { timeout: 40_000 }).toBe(true)

/** The dialog ignores a click while it still loads, so this clicks until the dialog closes. */
async function answerBank(page: Page, selector: string): Promise<void> {
  await dialogOpens(page)
  await expect(async () => {
    await (await find(page, selector))?.click({ timeout: 2_000 })
    await page.waitForTimeout(1_000)
    expect(await find(page, COMPLETE)).toBeNull()
  }).toPass({ timeout: 40_000 })
}

test('pays with a card', async ({ page }) => {
  await toPayment(page)
  await enterCard(page, '4242424242424242')
  await pay(page)
  await expect(result(page)).toHaveAttribute('data-state', 'paid', { timeout: 40_000 })
  expect(await session(page)).toBeNull()
})

test('shows a declined card and accepts the next one', async ({ page }) => {
  await toPayment(page)
  await enterCard(page, '4000000000000002')
  await pay(page)
  await expect(page.getByTestId('problem')).toContainText('Your payment failed', { timeout: 40_000 })
  await enterCard(page, '4242424242424242')
  await pay(page)
  await expect(result(page)).toHaveAttribute('data-state', 'paid', { timeout: 40_000 })
})

test('pays after the approval of the bank', async ({ page }) => {
  await toPayment(page)
  await enterCard(page, '4000000000003220')
  await pay(page)
  await answerBank(page, COMPLETE)
  await expect(result(page)).toHaveAttribute('data-state', 'paid', { timeout: 40_000 })
})

for (const [action, selector] of [['fails', FAIL], ['closes', CANCEL]] as const) {
  test(`opens the cart again if the customer ${action} the approval, and the next card works`, async ({ page }) => {
    await toPayment(page)
    await enterCard(page, '4000000000003220')
    await pay(page)
    await answerBank(page, selector)
    await expect(page.getByTestId('problem')).toBeVisible({ timeout: 40_000 })
    await expect(page.getByTestId('unfinished')).toBeHidden()
    await enterCard(page, '4242424242424242')
    await pay(page)
    await expect(result(page)).toHaveAttribute('data-state', 'paid', { timeout: 40_000 })
  })
}

test('keeps the cart locked after a reload in the dialog until the customer cancels', async ({ page }) => {
  await toPayment(page)
  await enterCard(page, '4000000000003220')
  await pay(page)
  await dialogOpens(page)
  const { orders } = await control()
  await page.reload()
  await expect(page.getByTestId('unfinished')).toBeVisible({ timeout: 40_000 })
  await page.getByRole('button', { name: 'Cancel the payment' }).click()
  await expect(page.getByTestId('unfinished')).toBeHidden({ timeout: 40_000 })
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
  expect((await control()).orders).toHaveLength(orders.length)
})

test('a second tab finishes the payment of a closed tab and shows that order', async ({ page, context }) => {
  const second = await context.newPage()
  await toPayment(second)
  await second.getByLabel('Bank transfer').check()
  await pay(second)
  await expect(result(second)).toHaveAttribute('data-state', 'awaiting-transfer')

  await toPayment(page)
  await enterCard(page, '4000000000003220')
  // The first tab loses its connection, so it never learns about the approval.
  await pay(page)
  await dialogOpens(page)
  await page.route('**/tresen/v1/order**', (route) => route.abort())
  await answerBank(page, COMPLETE)
  await page.close()
  await second.goto('/checkout')
  await expect(result(second)).toHaveAttribute('data-state', 'paid', { timeout: 40_000 })
})
