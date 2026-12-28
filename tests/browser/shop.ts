import { expect, type Page } from '@playwright/test'

export const SHOP = 'http://localhost:8787'

export async function control(body: object = {}): Promise<{ orders: number[] }> {
  const response = await fetch(`${SHOP}/wp-json/tresen-fixture/v1/control`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  return await response.json() as { orders: number[] }
}

/** Puts one item into the cart and goes to the payment step. */
export async function toPayment(page: Page): Promise<void> {
  await page.goto('/')
  await page.getByRole('button', { name: 'Add Tea' }).click()
  await expect(page.getByTestId('quantity')).toHaveText('1')
  await page.getByRole('link', { name: 'Go to the checkout' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByTestId('total')).toBeVisible()
}

/** Stops matching requests until `release` runs. Then they go on, or they fail like a lost connection. */
export async function hold(page: Page, url: string): Promise<{ arrived: Promise<void>; release: (action?: 'continue' | 'abort') => Promise<void> }> {
  let arrive = () => {}
  let open: (action: 'continue' | 'abort') => void = () => {}
  const arrived = new Promise<void>((resolve) => { arrive = resolve })
  const opened = new Promise<'continue' | 'abort'>((resolve) => { open = resolve })
  await page.route(url, async (route) => {
    arrive()
    await route[await opened]()
  })
  return { arrived, release: async (action = 'continue') => { open(action); await page.unrouteAll({ behavior: 'wait' }) } }
}

export const pay = (page: Page) => page.getByRole('button', { name: 'Order and pay' }).click()
export const result = (page: Page) => page.getByTestId('result')
export const session = (page: Page) => page.evaluate(() => localStorage.getItem('tresen:session'))
