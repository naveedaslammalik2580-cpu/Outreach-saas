import { test, expect } from 'playwright/test'
import { login, navigate, openTab } from './helpers'

test('mock login and logout', async ({ page }) => {
  await login(page)
  await expect(page.getByLabel('Sidebar').getByText('Ada Admin', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).evaluate((button: HTMLButtonElement) => button.click())
  await expect(page).toHaveURL(/\/login$/)
})

test('ADMIN and USER role switching updates visibility', async ({ page }) => {
  await login(page)
  await expect(page.getByRole('link', { name: /Settings/ })).toBeVisible()
  await page.getByRole('button', { name: /Development Mock Mode/i }).click()
  await page.getByRole('button', { name: 'Use Member' }).click()
  await expect(page.getByRole('link', { name: /Settings/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Use Admin' }).click()
  await expect(page.getByRole('link', { name: /Settings/ })).toBeVisible()
})

test('dashboard renders', async ({ page }) => {
  await login(page)
  await expect(page.getByRole('heading', { name: 'Dashboard' }).first()).toBeVisible()
  await expect(page.getByText('Leads by Stage')).toBeVisible()
  await expect(page.getByText('Workspace (Admin)')).toBeVisible()
})

test('lead search and pagination work', async ({ page }) => {
  await login(page); await navigate(page, 'Leads')
  await page.getByLabel('Search leads').fill('Nadia')
  await expect(page.getByRole('table').getByText('Nadia Okafor')).toBeVisible()
  await page.getByLabel('Search leads').fill('')
  await expect(page.getByText(/1–20 of 26 records/)).toBeVisible()
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.getByText(/21–26 of 26 records/)).toBeVisible()
})

test('lead create, edit, and delete work', async ({ page }) => {
  await login(page); await navigate(page, 'Leads')
  await page.getByRole('button', { name: /New Lead/ }).first().click()
  await page.getByLabel('First Name').fill('Browser')
  await page.getByLabel('Last Name').fill('Tester')
  await page.getByLabel('Email').fill('browser.tester@example.test')
  await page.getByLabel('Company').fill('QA Works')
  await page.getByRole('button', { name: 'Create Lead' }).click()
  await page.getByLabel('Search leads').fill('browser.tester')
  const row = page.getByRole('row', { name: /Browser Tester/ })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Company').fill('QA Works Updated')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await expect(page.getByRole('cell', { name: 'QA Works Updated' })).toBeVisible()
  await page.getByRole('row', { name: /Browser Tester/ }).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('button', { name: 'Delete Lead' }).click()
  await expect(page.getByText('Browser Tester')).toHaveCount(0)
})

// Lead import accepts Excel workbooks only. Building a valid .xlsx here would
// need a spreadsheet writer, so this covers the entry point and the rejection
// path; the happy path is exercised in the Phase 9 suite with a real fixture.
test('Excel import opens and rejects a CSV file', async ({ page }) => {
  await login(page); await navigate(page, 'Leads')
  await page.getByRole('button', { name: 'Import Excel' }).click()
  await expect(page.getByText(/Drop your Excel workbook here/)).toBeVisible()
  await page.locator('input[type="file"]').setInputFiles({
    name: 'leads.csv', mimeType: 'text/csv',
    buffer: Buffer.from('firstName,lastName,email,company'),
  })
  await expect(page.getByText(/CSV is no longer supported/i)).toBeVisible()
})

test('a one-off email is composed, reviewed and only then sent', async ({ page }) => {
  await login(page); await navigate(page, 'Leads')
  const row = page.getByRole('row', { name: /Nadia Okafor/ })

  // Optional manual sending now lives behind "More actions".
  await row.getByRole('button', { name: /More actions for Nadia Okafor/ }).click()
  await page.getByRole('menuitem', { name: 'Send one-off email' }).click()

  await page.getByLabel(/Start from a template/).selectOption({ index: 1 })
  // Opening the composer must not send anything on its own.
  await expect(page.getByRole('button', { name: 'Review before sending' })).toBeVisible()
  await page.getByRole('button', { name: 'Review before sending' }).click()

  await expect(page.getByText('Nothing has been sent yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Send this email' }).click()
  await expect(page.getByText(/Email sent to Nadia Okafor/)).toBeVisible({ timeout: 20_000 })
})

test('campaign creation uses sender and template', async ({ page }) => {
  await login(page); await openTab(page, 'Outreach', 'Campaigns')
  await page.getByRole('button', { name: /New Campaign/ }).first().click()
  await page.getByLabel('Campaign Name').fill('Browser Campaign')
  await page.getByLabel('Sender Account').selectOption({ index: 1 })
  await page.getByLabel('Template').selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByRole('table').getByText('Browser Campaign')).toBeVisible()
})

test('campaign lead assignment and simulated send work', async ({ page }) => {
  await login(page); await openTab(page, 'Outreach', 'Campaigns')
  const campaignRow = page.getByRole('row', { name: /Q3 SaaS founders/ })
  await campaignRow.click()
  await page.getByRole('button', { name: /Add Lead/ }).click()
  await page.getByPlaceholder('Search leads…').fill('Victor')
  await page.getByRole('button', { name: /Victor Almeida/ }).click()
  await expect(page.getByText('Lead added to campaign')).toBeVisible()
  await page.getByRole('button', { name: 'Send Campaign' }).click()
  await page.getByRole('button', { name: 'Send Now' }).click()
  await expect(page.getByText(/Sent:/)).toBeVisible()
})

test('template CRUD and preview work', async ({ page }) => {
  await login(page); await openTab(page, 'Resources', 'Templates')
  await page.getByRole('button', { name: /New Template/ }).first().click()
  await page.getByLabel('Name').fill('Browser Template')
  await page.getByLabel('Subject').fill('Hello {{firstName}}')
  await page.getByLabel('Body').fill('A note for {{company}}')
  await expect(page.getByLabel('Template preview')).toContainText('Hello Alex')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  const row = page.getByRole('row', { name: /Browser Template/ })
  await row.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Subject').fill('Updated subject')
  await page.getByRole('button', { name: 'Update' }).click()
  await page.getByRole('row', { name: /Browser Template/ }).getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('button', { name: 'Delete Template' }).click()
  await expect(page.getByText('Browser Template')).toHaveCount(0)
})

test('sender-account CRUD, status, and simulated verification work', async ({ page }) => {
  await login(page); await openTab(page, 'Resources', 'Senders')
  await page.getByRole('button', { name: /Add Account/ }).first().click()
  await page.getByLabel('Display Name').fill('Browser Sender')
  await page.getByLabel('Sender Email').fill('sender@example.test')
  await page.getByRole('button', { name: 'Add Account', exact: true }).click()
  let row = page.getByRole('row', { name: /Browser Sender/ })
  await row.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Display Name').fill('Browser Sender Updated')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  row = page.getByRole('row', { name: /Browser Sender Updated/ })
  await row.getByRole('button', { name: /Verify/ }).click()
  await expect(page.getByText(/simulated/i).last()).toBeVisible()
  await row.getByRole('button', { name: 'Disable' }).click()
  await expect(row).toContainText('Inactive')
  await row.getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('button', { name: 'Remove Account' }).click()
})

test('follow-up task editing and completion work', async ({ page }) => {
  await login(page); await navigate(page, 'Dashboard')
  // Manual tasks live on the Dashboard, separate from automated follow-up emails.
  await expect(page.getByRole('heading', { name: /My tasks/ })).toBeVisible()
  const firstCard = page.locator('main').getByText('Mark Done').first().locator('..').locator('..')
  await firstCard.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Note').fill('Updated in browser')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await expect(page.getByText('Updated in browser')).toBeVisible()
  await page.getByRole('button', { name: 'Mark Done' }).first().click()
  await expect(page.getByText('Marked as done')).toBeVisible()
})

test('qualification is set independently of the pipeline stage', async ({ page }) => {
  await login(page); await navigate(page, 'Replies')

  // Qualification is its own control now; it must not move the lead to Meeting.
  await page.getByLabel(/Qualification for Leila Mansouri/).selectOption('QUALIFIED')
  await expect(page.getByText('Set to Qualified')).toBeVisible()
  await expect(page.getByText(/moved to Meeting/)).toHaveCount(0)

  // Marking handled is bookkeeping only, and lives under More actions.
  await page.getByRole('button', { name: /More actions for Leila Mansouri/ }).click()
  await page.getByRole('menuitem', { name: 'Mark handled' }).click()
  await expect(page.getByText('Marked as handled')).toBeVisible()
})

test('member management adds and removes a member', async ({ page }) => {
  await login(page); await navigate(page, 'Settings')
  await page.getByRole('tab', { name: 'Members' }).click()
  await page.getByRole('button', { name: /Add Member/ }).first().click()
  await page.getByLabel('Full Name').fill('Browser Member')
  await page.getByLabel('Email').fill('member@example.test')
  await page.getByLabel('Password').fill('password123')
  await page.getByRole('button', { name: 'Add Member', exact: true }).click()
  const row = page.getByRole('row', { name: /Browser Member/ })
  await row.getByRole('button', { name: 'Remove' }).click()
  await page.getByRole('button', { name: 'Remove Member' }).click()
  await expect(page.getByText('Browser Member')).toHaveCount(0)
})

test('modal traps focus, closes with Escape, and restores focus', async ({ page }) => {
  await login(page); await navigate(page, 'Leads')
  const opener = page.getByRole('button', { name: /New Lead/ }).first()
  await opener.focus(); await opener.click()
  const dialog = page.getByRole('dialog', { name: 'New Lead' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Close dialog' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()
})

test('loading, empty, validation, and server-error states render', async ({ page }) => {
  await login(page); await navigate(page, 'Leads')
  await page.getByLabel('Search leads').fill('no-result-for-browser-test')
  await expect(page.getByText('No leads yet')).toBeVisible()
  await page.getByRole('button', { name: /New Lead/ }).first().click()
  await page.getByRole('button', { name: 'Create Lead' }).click()
  await expect(page.getByText('Required').first()).toBeVisible()
  await page.getByLabel('First Name').fill('!error')
  await page.getByLabel('Last Name').fill('Tester')
  await page.getByLabel('Email').fill('error@example.test')
  await page.getByLabel('Company').fill('QA')
  await page.getByRole('button', { name: 'Create Lead' }).click()
  await expect(page.getByText('Internal server error')).toBeVisible()
})

test('public authentication and policy pages render', async ({ page }) => {
  for (const [path, text] of [
    ['/forgot-password', 'Reset your password'], ['/reset-password', 'Set a new password'],
    ['/verify-email', 'Verification failed'], ['/privacy', 'Privacy Policy'],
    ['/terms', 'Terms of Service'], ['/unsubscribed', 'unsubscribed'],
  ]) {
    await page.goto(path)
    await expect(page.getByText(text, { exact: false }).first()).toBeVisible()
  }
})

test('activity, email history, and provider settings render and update', async ({ page }) => {
  await login(page)
  await navigate(page, 'Dashboard')
  await expect(page.getByRole('heading', { name: 'Recent Activity' })).toBeVisible()
  await openTab(page, 'Outreach', 'Email History')
  await expect(page).toHaveURL(/\/outreach\?tab=email-history$/)
  await expect(page.getByLabel('Filter email history by member')).toBeVisible()
  await openTab(page, 'Settings', 'Settings')
  await expect(page.getByLabel('Workspace Name')).toHaveValue('Northwind Outreach')
  await page.getByLabel('Email Provider').selectOption('resend')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await expect(page.getByText('Workspace settings saved')).toBeVisible()
})

test('password recovery and verification interactions work in mock mode', async ({ page }) => {
  await page.goto('/forgot-password')
  await page.getByLabel('Email').fill('ada.admin@example.com')
  await page.getByRole('button', { name: 'Send Reset Link' }).click()
  await expect(page.getByText(/Check your inbox/)).toBeVisible()
  await page.goto('/reset-password?token=mock-reset-token')
  await page.getByLabel('New Password').fill('new-password-123')
  await page.getByLabel('Confirm Password').fill('new-password-123')
  await page.getByRole('button', { name: 'Update Password' }).click()
  await expect(page.getByText(/Password updated/)).toBeVisible()
  await page.goto('/verify-email?token=mock-verify-token')
  await expect(page.getByText('Email verified!', { exact: true })).toBeVisible()
})
