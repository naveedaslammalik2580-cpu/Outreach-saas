import { expect, type Page } from 'playwright/test'

export async function login(page: Page, role: 'ADMIN' | 'USER' = 'ADMIN') {
  await page.goto('/login')
  await page.getByLabel('Email').fill(role === 'ADMIN' ? 'ada.admin@example.com' : 'uma.user@example.com')
  await page.getByLabel('Password').fill('password123')
  await page.getByRole('button', { name: 'Sign In' }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
}

export async function navigate(page: Page, name: string) {
  await page.getByLabel('Sidebar').getByRole('link', { name: new RegExp(`^${name}(?: \\d+)?$`) }).click()
}

/** Opens a sidebar section, then one of its tabs — e.g. `openTab(page, 'Outreach', 'Batches')`. */
export async function openTab(page: Page, section: string, tab: string) {
  await navigate(page, section)
  await page.getByRole('tab', { name: tab, exact: true }).click()
  await expect(page.getByRole('tab', { name: tab, exact: true })).toHaveAttribute('aria-selected', 'true')
}
