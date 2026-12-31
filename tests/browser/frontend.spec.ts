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

// Lead import accepts Excel workbooks and CSV files. A header-only CSV is
// rejected with guidance; a CSV with rows proceeds to column mapping.
test('import opens, accepts CSV and rejects a header-only CSV', async ({ page }) => {
  await login(page); await navigate(page, 'Leads')
  await page.getByRole('button', { name: 'Import Leads' }).click()
  await expect(page.getByText(/Drop your Excel or CSV file here/)).toBeVisible()
  await page.locator('input[type="file"]').setInputFiles({
    name: 'leads.csv', mimeType: 'text/csv',
    buffer: Buffer.from('firstName,lastName,email,company'),
  })
  await expect(page.getByText(/no lead rows/i)).toBeVisible()
})

test('a one-off email is composed, reviewed and only then sent', async ({ page }) => {
  await login(page); await navigate(page, 'Leads')
  const row = page.getByRole('row', { name: /Nadia Okafor/ })

  await row.getByRole('button', { name: 'Send email' }).click()

  await page.getByLabel(/Start from a template/).selectOption({ index: 1 })
  // Opening the composer must not send anything on its own.
  await expect(page.getByRole('button', { name: 'Review before sending' })).toBeVisible()
  await page.getByRole('button', { name: 'Review before sending' }).click()

  await expect(page.getByText('Nothing has been sent yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Send this email' }).click()
  await expect(page.getByText(/Email sent to Nadia Okafor/)).toBeVisible({ timeout: 20_000 })
})

test('legacy Campaigns is retired: no tab, old URL lands on Batches', async ({ page }) => {
  await login(page); await navigate(page, 'Outreach')
  await expect(page.getByRole('tab', { name: 'Campaigns', exact: true })).toHaveCount(0)
  await page.goto('/campaigns')
  await expect(page).toHaveURL(/\/outreach\?tab=batches/)
  await expect(page.getByRole('tab', { name: 'Batches', exact: true })).toHaveAttribute('aria-selected', 'true')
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

test('Gmail setup can be cancelled and a disconnected sender can be edited and removed', async ({ page }) => {
  let sender = {
    id: 'fixture', ownerId: 'fixture-owner', name: 'Browser Sender', email: 'sender@example.test',
    dailyLimit: 30, dailySent: 0, isActive: true, mailboxConnection: null,
  }
  let removed = false
  const writes: string[] = []
  await page.route('**/api/sender-accounts**', async route => {
    const req = route.request()
    const method = req.method()
    if (method === 'GET' && new URL(req.url()).pathname === '/api/sender-accounts') {
      const items = removed ? [] : [sender]
      const pagination = { page: 1, limit: 20, total: items.length, totalPages: 1 }
      return route.fulfill({ json: { success: true, data: { items, pagination } } })
    }
    writes.push(method)
    if (!req.url().endsWith('/fixture')) return route.abort()
    if (method === 'PATCH') sender = { ...sender, ...req.postDataJSON() }
    else if (method === 'DELETE') removed = true
    else return route.abort()
    return route.fulfill({ json: { success: true, data: removed ? { deleted: true } : sender } })
  })
  await login(page)
  await openTab(page, 'Resources', 'Senders')
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Connect Gmail', exact: true }).first().click()
  await expect(page.getByLabel('Sender Email')).toHaveValue('ada.admin@example.com')
  await expect(page.getByRole('button', { name: 'Continue to Google' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(writes).toEqual([])

  const menu = page.getByRole('button', { name: 'More actions' })
  await menu.click()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByLabel('Display Name').fill('Browser Sender Updated')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await expect(page.getByText('Browser Sender Updated', { exact: true })).toBeVisible()
  await menu.click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('button', { name: 'Remove Account' }).click()
  await expect(page.getByText('sender@example.test')).toHaveCount(0)
  expect(writes).toEqual(['PATCH', 'DELETE'])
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
    ['/forgot-password', 'Reset your password'], ['/reset-password', 'Choose a new password'],
    ['/verify-email', 'Verification failed'], ['/privacy', 'Privacy Policy'],
    ['/terms', 'Terms of Service'], ['/unsubscribed', 'Email preferences'],
  ]) {
    await page.goto(path)
    await expect(page.getByText(text, { exact: false }).first()).toBeVisible()
  }
})

test('activity, email history, and general settings render and update', async ({ page }) => {
  await login(page)
  await navigate(page, 'Dashboard')
  await expect(page.getByRole('heading', { name: 'Recent Activity' })).toBeVisible()
  await openTab(page, 'Outreach', 'Email History')
  await expect(page).toHaveURL(/\/outreach\?tab=email-history$/)
  await expect(page.getByLabel('Filter email history by member')).toBeVisible()
  await openTab(page, 'Settings', 'General')
  await expect(page.getByLabel('Workspace Name')).toHaveValue('Northwind Outreach')
  await expect(page.getByLabel('Email Provider')).toHaveCount(0)
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await expect(page.getByText('Workspace settings saved')).toBeVisible()
})

test('password recovery and verification interactions work in mock mode', async ({ page }) => {
  await page.goto('/forgot-password')
  await page.getByLabel('Email').fill('ada.admin@example.com')
  await page.getByRole('button', { name: 'Send Reset Link' }).click()
  await expect(page.getByText(/check your inbox/i)).toBeVisible()
  await page.goto('/reset-password?token=mock-reset-token')
  await page.getByLabel('New Password').fill('New-password-123')
  await page.getByLabel('Confirm Password').fill('New-password-123')
  await page.getByRole('button', { name: 'Update Password' }).click()
  await expect(page.getByText(/Password updated/)).toBeVisible()
  await page.goto('/verify-email?token=mock-verify-token')
  await expect(page.getByText('Email verified!', { exact: true })).toBeVisible()
})
