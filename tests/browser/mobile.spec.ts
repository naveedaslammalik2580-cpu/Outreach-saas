import { test, expect } from 'playwright/test'
import { login } from './helpers'

test('mobile navigation opens, navigates, and closes with Escape', async ({ page }) => {
  await login(page)
  const menu = page.getByRole('button', { name: 'Open navigation menu' })
  await menu.click()
  await expect(menu).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(menu).toHaveAttribute('aria-expanded', 'false')
  await menu.click()
  await page.getByLabel('Sidebar').getByRole('link', { name: 'Leads', exact: true }).click()
  await expect(page).toHaveURL(/\/leads$/)
  await expect(page.locator('main')).toHaveCSS('overflow-x', 'visible')
})
