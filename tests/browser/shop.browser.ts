import { expect, test } from '@playwright/test'
import { control, hold, pay, productId, result, session, toPayment } from './shop.ts'

test('orders with a bank transfer and still knows the order after a reload', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (message) => {
    // In a production build, React reports a failed hydration only with these numbers.
    if (/hydration|React error #4(18|2[1-5])/i.test(message.text())) problems.push(message.text())
  })
  await toPayment(page)
  await page.getByLabel('Bank transfer').check()
  await pay(page)
  await expect(result(page)).toHaveAttribute('data-state', 'awaiting-transfer')
  await expect(result(page)).toBeFocused()
  await expect(page.getByTestId('transfer')).toContainText('as the reference')
  await page.reload()
  await expect(result(page)).toHaveAttribute('data-state', 'awaiting-transfer')
  expect(await session(page)).toBeNull()
  expect(problems).toEqual([])
})

test('shows the order before the payment and orders only after a click', async ({ page }) => {
  await toPayment(page)
  await expect(page.getByTestId('summary')).toContainText('1 × Tea')
  await expect(page.getByTestId('summary')).toContainText('Shipping')
  await page.getByLabel('Bank transfer').check()
  const before = (await control()).orders.length
  await page.getByRole('button', { name: 'Change the address' }).click()
  await page.getByLabel('Street').fill('Street 2')
  await page.getByLabel('Street').press('Enter')
  await expect(page.getByText('Street 2')).toBeVisible()
  await page.getByLabel('Bank transfer').press('Enter')
  await page.waitForTimeout(1_000)
  expect((await control()).orders).toHaveLength(before)
})

test('asks again if another tab swapped the items', async ({ page, context }) => {
  await toPayment(page)
  await page.getByLabel('Bank transfer').check()
  const other = await context.newPage()
  await other.goto('/')
  await expect(other.getByTestId('quantity')).toHaveText('1')
  await other.getByRole('button', { name: 'Add Changing price' }).click()
  await expect(page.getByTestId('summary')).toContainText('1 × Changing price')
  await other.getByRole('button', { name: 'Remove' }).first().click()
  await expect(page.getByTestId('summary')).not.toContainText('1 × Tea')
  const before = (await control()).orders.length
  await pay(page)
  await expect(page.getByTestId('problem')).toContainText('Your cart changed')
  expect((await control()).orders).toHaveLength(before)
  await pay(page)
  await expect(result(page)).toHaveAttribute('data-state', 'awaiting-transfer')
})

test('names the wrong postcode and keeps the address after a visit to the products', async ({ page }) => {
  await toPayment(page)
  await page.getByRole('button', { name: 'Change the address' }).click()
  await page.getByLabel('City').fill('Hamburg')
  await page.getByLabel('Postcode').fill('1')
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('main').getByRole('alert')).toContainText(/postcode/i)
  await expect(page.getByLabel('Postcode')).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByLabel('Postcode')).toBeFocused()
  await page.getByRole('link', { name: 'Tresen example shop' }).click()
  await page.getByRole('link', { name: 'Go to the checkout' }).click()
  await expect(page.getByLabel('City')).toHaveValue('Hamburg')
})

test('two tabs show the same cart and do not refresh each other forever', async ({ page, context }) => {
  await page.goto('/')
  const other = await context.newPage()
  await other.goto('/')
  await page.getByRole('button', { name: 'Add Tea' }).click()
  await expect(other.getByTestId('quantity')).toHaveText('1')
  await other.getByRole('button', { name: 'One Tea more' }).click()
  await expect(page.getByTestId('quantity')).toHaveText('2')
  let requests = 0
  for (const tab of [page, other]) tab.on('request', (request) => { if (request.url().includes('/cart')) requests += 1 })
  await page.waitForTimeout(3_000)
  expect(requests).toBeLessThanOrEqual(1)
})

test('locks the cart in every tab after a lost reply and finds the order without a second one', async ({ page, context }) => {
  await toPayment(page)
  const other = await context.newPage()
  await other.goto('/')
  await page.getByLabel('Bank transfer').check()
  const before = (await control()).orders.length
  // The order arrives, but the shop gets no reply and cannot ask what became of it.
  await page.route('**/wc/store/v1/checkout', async (route) => {
    if (route.request().method() === 'POST') await route.fetch()
    await route.abort()
  })
  await page.route('**/tresen/v1/attempt', (route) => route.abort())
  await pay(page)
  await expect(page.getByTestId('unfinished')).toBeVisible({ timeout: 30_000 })
  await expect(other.getByText('A payment is still open')).toBeVisible()
  await expect(other.getByRole('button', { name: 'Add Tea' })).toBeDisabled()
  await page.unrouteAll()
  await page.reload()
  await expect(result(page)).toHaveAttribute('data-state', 'awaiting-transfer')
  expect((await control()).orders).toHaveLength(before + 1)
  await expect(other.getByText('The cart is empty.')).toBeVisible()
})

test('asks again if the total rose', async ({ page }) => {
  await toPayment(page)
  await page.getByLabel('Bank transfer').check()
  const tea = await productId('Tea')
  const before = (await control({ price: { id: tea, value: '14.90' } })).orders.length
  await pay(page)
  await expect(page.getByTestId('problem')).toContainText('The total changed')
  await expect(page.getByTestId('problem')).toBeInViewport()
  await expect(page.getByTestId('problem')).toBeFocused()
  expect((await control({ price: { id: tea, value: '11.90' } })).orders).toHaveLength(before)
})

test('takes the order from the return link and removes the key from the address', async ({ page }) => {
  await page.goto('/checkout/complete#tresen_order=999999&tresen_key=wc_order_wrong')
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible()
  await expect(page).toHaveURL('/checkout/complete')
  // A router can keep its own copy of the address and write it back later.
  await page.getByRole('link', { name: 'Go to the checkout' }).click()
  await expect(page).toHaveURL('/checkout')
  await page.goBack()
  await expect(page).toHaveURL('/checkout/complete')
  await page.waitForTimeout(500)
  expect(page.url()).not.toContain('tresen_key')
})

test('the server sends no session and no secret', async ({ page, request }) => {
  await toPayment(page)
  const token = (JSON.parse(await session(page) ?? '{}') as { token: string }).token
  expect(token).toBeTruthy()
  const html = await (await request.get('/checkout')).text()
  expect(html).not.toContain(token)
  expect(html).not.toMatch(/sk_test_|rk_test_|tresen:session/)
})

test('locks the address while the shop saves it', async ({ page }) => {
  await toPayment(page)
  await page.getByRole('button', { name: 'Change the address' }).click()
  const saving = await hold(page, '**/cart/update-customer')
  await page.getByRole('button', { name: 'Continue' }).click()
  await saving.arrived
  await expect(page.locator('form')).toHaveJSProperty('inert', true)
  await saving.release()
  await expect(page.getByTestId('total')).toBeVisible()
})

test('locks the cart in the tab that orders and shows a failure that came after the customer left', async ({ page }) => {
  await toPayment(page)
  await page.getByLabel('Bank transfer').check()
  const before = (await control()).orders.length
  const order = await hold(page, '**/wc/store/v1/checkout')
  await pay(page)
  await order.arrived
  await page.getByRole('link', { name: 'Tresen example shop' }).click()
  await expect(page.getByText('A payment is still open')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add Tea' })).toBeDisabled()
  await order.release('abort')
  await expect(page.getByRole('button', { name: 'Add Tea' })).toBeEnabled()
  await page.getByRole('link', { name: 'Go to the checkout' }).click()
  await expect(page.getByTestId('problem')).toContainText('did not answer')
  expect((await control()).orders).toHaveLength(before)
})

test('shows the true quantity after a lost reply', async ({ page }) => {
  await page.goto('/')
  await page.route('**/cart/add-item', async (route) => {
    if (route.request().method() === 'POST') await route.fetch()
    await route.abort()
  })
  await page.getByRole('button', { name: 'Add Tea' }).click()
  await expect(page.getByRole('main').getByRole('alert')).toContainText('did not answer')
  await expect(page.getByTestId('quantity')).toHaveText('1')
})

/** The JavaScript shop has other words for it on the checkout page. */
const EMPTY = /The cart is empty|There is nothing to pay/

test('two tabs order at the same time: one order, and the other tab says so', async ({ page, context }) => {
  await toPayment(page)
  await page.getByLabel('Bank transfer').check()
  const other = await context.newPage()
  await other.goto('/checkout')
  await other.getByRole('button', { name: 'Continue' }).click()
  await other.getByLabel('Bank transfer').check()
  const before = (await control()).orders.length
  const check = await hold(other, '**/tresen/v1/version')
  await pay(other)
  await check.arrived
  const order = await hold(page, '**/wc/store/v1/checkout')
  await pay(page)
  await order.arrived
  await check.release()
  await expect(other.getByTestId('problem')).toContainText('already being ordered')
  await order.release()
  await expect(result(page)).toHaveAttribute('data-state', 'awaiting-transfer')
  await expect(other.getByRole('main')).toContainText(EMPTY, { useInnerText: true })
  await expect(other.getByRole('main')).not.toContainText('still open', { useInnerText: true })
  expect((await control()).orders).toHaveLength(before + 1)
})

test('explains that a checkout in a second tab stopped the order', async ({ page, context }) => {
  await toPayment(page)
  await page.getByLabel('Bank transfer').check()
  const before = (await control()).orders.length
  const order = await hold(page, '**/wc/store/v1/checkout')
  await pay(page)
  await order.arrived
  const other = await context.newPage()
  await other.goto('/checkout')
  await expect(other.getByTestId('problem')).toContainText('did not reach the shop')
  await order.release()
  await expect(page.getByTestId('problem')).toContainText('You can safely try again')
  expect((await control()).orders).toHaveLength(before)
})

test('does not call the cart empty if the shop does not answer', async ({ page }) => {
  await toPayment(page)
  await page.route('**/wc/store/v1/cart', (route) => route.abort())
  for (const path of ['/', '/checkout']) {
    await page.goto(path)
    await expect(page.getByRole('main').getByRole('alert')).toContainText('did not answer')
    await expect(page.getByRole('main')).not.toContainText(EMPTY, { useInnerText: true })
  }
  await page.unrouteAll()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
})

test('names the item that sold out', async ({ page }) => {
  const last = await productId('Last piece')
  await toPayment(page, 'Last piece')
  await page.getByLabel('Bank transfer').check()
  const before = (await control({ stock: { id: last, value: 0 } })).orders.length
  await pay(page)
  await expect(page.getByTestId('problem')).toContainText('was not sent')
  await expect(page.getByTestId('issues')).toContainText('Last piece')
  await page.reload()
  await expect(page.getByTestId('issues')).toContainText('Last piece')
  expect((await control({ stock: { id: last, value: 1 } })).orders).toHaveLength(before)
})

test('says that the order stays valid if the cancellation came too late', async ({ page }) => {
  await toPayment(page)
  await page.getByLabel('Bank transfer').check()
  await page.route('**/wc/store/v1/checkout', async (route) => {
    if (route.request().method() === 'POST') await route.fetch()
    await route.abort()
  })
  await page.route('**/tresen/v1/attempt', (route) => route.abort())
  await pay(page)
  await expect(page.getByTestId('unfinished')).toBeVisible({ timeout: 30_000 })
  await page.unrouteAll()
  await page.getByRole('button', { name: 'Cancel the payment' }).click()
  await expect(result(page)).toHaveAttribute('data-state', 'awaiting-transfer')
  await expect(page.getByTestId('kept')).toContainText('stays valid')
})

test('keeps the focus of the keyboard after each step', async ({ page }) => {
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name })
  await button('Add Tea').press('Enter')
  await expect(page.getByTestId('quantity')).toHaveText('1')
  await expect(button('Add Tea')).toBeFocused()
  await button('One Tea more').focus()
  for (const quantity of ['2', '3']) {
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('quantity')).toHaveText(quantity)
    await expect(button('One Tea more')).toBeEnabled()
  }
  await button('Remove').press('Enter')
  await expect(page.getByRole('heading', { name: 'Cart' })).toBeFocused()

  await toPayment(page)
  await expect(page.locator('legend:focus')).toHaveText('1. Address')
  await page.getByLabel('Express').press('Space')
  await expect(page.getByTestId('summary')).toContainText('14.28')
  await expect(page.getByLabel('Express')).toBeFocused()
  await button('Change the address').press('Enter')
  await expect(page.getByLabel('Email')).toBeFocused()
})
