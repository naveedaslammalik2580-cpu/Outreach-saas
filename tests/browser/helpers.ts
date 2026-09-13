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
