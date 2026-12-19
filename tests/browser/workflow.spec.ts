import { test, expect, type Page } from 'playwright/test'
import { login, navigate, openTab } from './helpers'

/** Opens the seeded batch that is still awaiting review. */
async function openReviewBatch(page: Page) {
  await openTab(page, 'Outreach', 'Batches')
  await page.getByRole('link', { name: /Q3 founders/ }).click()
  await expect(page.getByRole('button', { name: 'Leads', exact: true })).toBeVisible()
}

test('batch review wizard runs through to approval', async ({ page }) => {
  await login(page, 'USER')
  await openReviewBatch(page)

  // 1 — leads
  await expect(page.getByText(/lead(s)? in this\s+batch/)).toBeVisible()
  await page.getByRole('button', { name: 'Continue' }).click()

  // 2 — template
  await page.getByLabel('Template').selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Continue' }).click()

  // 3 — copy; editing here must not touch the template
  const subject = page.getByLabel('Subject')
  await expect(subject).not.toHaveValue('')
  await subject.fill('Reviewed subject for {{firstName}}')
  await page.getByRole('button', { name: 'Continue' }).click()

  // 4 — personalization preview renders real lead values
  await expect(page.getByText(/^To /).first()).toBeVisible()
  await expect(page.getByText('Reviewed subject for').first()).toBeVisible()
  await expect(page.getByText('{{firstName}}')).toHaveCount(0)
  await page.getByRole('button', { name: 'Continue' }).click()

  // 5 — sender
  await expect(page.getByLabel('Sending account')).toBeVisible()
  await page.getByRole('button', { name: 'Continue' }).click()

  // 6 — schedule
  await page.getByLabel('Start sending at').fill('2027-01-04T09:00')
  await page.getByRole('button', { name: 'Continue' }).click()

  // 7 — summary, then the single explicit approval
  await expect(page.getByText('Approve and schedule')).toBeVisible()
  await page.getByRole('button', { name: 'Approve and schedule' }).click()

  await expect(page.getByText('Scheduled', { exact: true }).first()).toBeVisible()
  // Approved batches are no longer editable.
  await expect(page.getByRole('button', { name: 'Leads', exact: true })).toHaveCount(0)
})

test('the original template is unchanged after editing batch copy', async ({ page }) => {
  await login(page, 'USER')
  await openTab(page, 'Resources', 'Templates')
  const templateRow = page.getByRole('row', { name: /Meeting confirmation/ }).first()
  await expect(templateRow).toBeVisible()
  const before = (await templateRow.textContent()) ?? ''

  await openReviewBatch(page)
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('Template').selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('Subject').fill('Batch-only rewrite')
  await page.getByRole('button', { name: 'Continue' }).click()

  await openTab(page, 'Resources', 'Templates')
  const after = page.getByRole('row', { name: /Meeting confirmation/ }).first()
  await expect(after).toBeVisible()
  expect(await after.textContent()).toBe(before)
  await expect(page.getByText('Batch-only rewrite')).toHaveCount(0)
})

test('a paused batch shows the sender-change requirement and its daily usage', async ({ page }) => {
  await login(page, 'USER')
  await openTab(page, 'Outreach', 'Batches')
  await page.getByRole('link', { name: /Agency partners/ }).click()

  await expect(page.getByText('Manual sender change required')).toBeVisible()
  await expect(page.getByText(/10 \/ 10/)).toBeVisible()
  await expect(page.getByRole('progressbar', { name: /Successful sends/ })).toBeVisible()
  await expect(page.getByText(/never switched automatically/i)).toBeVisible()
})

test('notification bell, panel, page and filters work for a member', async ({ page }) => {
  await login(page, 'USER')

  const bell = page.getByRole('button', { name: /Notifications, \d+ unread/ })
  await expect(bell).toBeVisible()
  await bell.click()

  const panel = page.getByRole('dialog', { name: 'Notifications' })
  await expect(panel).toBeVisible()
  await expect(panel.getByText('Sender change required')).toBeVisible()

  await panel.getByRole('link', { name: 'View all notifications' }).click()
  await expect(page).toHaveURL(/\/notifications$/)

  // Filters narrow the list.
  await page.getByLabel('Filter by type').selectOption('SENDER_CHANGE_REQUIRED')
  await expect(
    page.getByRole('listitem').filter({ hasText: 'Sender change required' }).first(),
  ).toBeVisible()

  await page.getByLabel('Filter by type').selectOption('NEW_REPLY')
  await expect(
    page.getByRole('listitem').filter({ hasText: 'Sender change required' }),
  ).toHaveCount(0)
})

test('a notification deep link opens the exact record', async ({ page }) => {
  await login(page, 'USER')
  await page.goto('/notifications')
  await page.getByRole('link', { name: /Batch ready for review/ }).click()
  await expect(page).toHaveURL(/\/batches\/bat_0001$/)
})

test('marking all read clears the badge', async ({ page }) => {
  await login(page, 'USER')
  await page.goto('/notifications')
  await page.getByRole('button', { name: 'Mark all read' }).click()
  await expect(page.getByRole('button', { name: /Notifications, \d+ unread/ })).toHaveCount(0)
})

test('team performance is admin-only and reports per-user rows', async ({ page }) => {
  await login(page)
  await openTab(page, 'Settings', 'Performance')

  await expect(page).toHaveURL(/\/settings\?tab=performance$/)
  await expect(page.getByText('Per-user outreach results across this workspace')).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Uma User' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Ada Admin' })).toBeVisible()
  // The second workspace must not appear.
  await expect(page.getByRole('cell', { name: 'Bea Other' })).toHaveCount(0)

  await page.getByLabel('User').selectOption({ label: 'Uma User' })
  await expect(page.getByRole('cell', { name: 'Ada Admin' })).toHaveCount(0)
})

test('a member cannot reach performance, which is now a tab of admin-only Settings', async ({ page }) => {
  await login(page, 'USER')
  // /team-performance → /settings?tab=performance → the member is sent to the dashboard.
  await page.goto('/team-performance')
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.getByRole('cell', { name: 'Ada Admin' })).toHaveCount(0)
})

test('admins assign a member default sender from settings', async ({ page }) => {
  await login(page)
  await page.goto('/settings')
  // The page renders nothing until the admin check resolves.
  await expect(page.getByText('Manage brands, your team and workspace settings')).toBeVisible()
  await page.getByRole('tab', { name: 'Team', exact: true }).click()

  // The members list renders a hidden card view alongside the table.
  const select = page.getByRole('table').getByLabel('Default sender for Owen Ops')
  await expect(select).toBeVisible()
  await expect(select).toHaveValue('')
  await select.selectOption({ index: 1 })
  await expect(page.getByText(/Default sender updated for Owen Ops/)).toBeVisible()
})

test('switching role does not leave the previous user’s data on screen', async ({ page }) => {
  await login(page)
  await navigate(page, 'Leads')
  await expect(page.getByRole('table').getByText('Priya Raman')).toBeVisible()

  await page.getByRole('button', { name: /Development Mock Mode/i }).click()
  await page.getByRole('button', { name: 'Use Member' }).click()

  await page.goto('/leads')
  // Every visible lead now belongs to the member; the admin's are gone.
  await expect(page.getByText('Priya Raman')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Settings/ })).toHaveCount(0)
})

test('signing out clears cached data for the next visitor', async ({ page }) => {
  await login(page)
  await navigate(page, 'Leads')
  await expect(page.getByRole('row').nth(1)).toBeVisible()

  await page.getByRole('button', { name: 'Sign out' }).evaluate((b: HTMLButtonElement) => b.click())
  await expect(page).toHaveURL(/\/login$/)

  await page.goto('/leads')
  // Without a session the app must not render the previous user's rows.
  await expect(page.getByText('Priya Raman')).toHaveCount(0)
})

test('batch list shows states, and empty/loading states render', async ({ page }) => {
  await login(page)
  await openTab(page, 'Outreach', 'Batches')

  await expect(page.getByRole('cell', { name: 'Ready for review' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Sender change required' })).toBeVisible()

  await page.getByLabel('Filter by state').selectOption('DRAFT')
  await expect(page.getByText('No batches yet')).toBeVisible()
})

test('follow-ups list automated emails only; manual tasks are on the dashboard', async ({ page }) => {
  await login(page, 'USER')
  await openTab(page, 'Outreach', 'Follow-ups')

  // One list, filter chips and search — no inner tabs, nothing to tick off.
  await expect(page.getByRole('button', { name: 'Waiting' })).toBeVisible()
  await expect(page.getByLabel('Search follow-ups')).toBeVisible()
  await expect(page.getByRole('tab', { name: 'My tasks' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Mark Done' })).toHaveCount(0)

  await navigate(page, 'Dashboard')
  await expect(page.getByRole('heading', { name: /My tasks/ })).toBeVisible()
  await expect(page.getByRole('button', { name: '+ New task' })).toBeVisible()
})

test('sending one email is the primary action, batch lives in More', async ({ page }) => {
  await login(page, 'USER')
  await navigate(page, 'Leads')

  const row = page.getByRole('row', { name: /Nadia Okafor/ })
  await expect(row.getByRole('button', { name: 'Send email' })).toBeVisible()

  await row.getByRole('button', { name: /More actions for Nadia Okafor/ }).click()
  await page.getByRole('menuitem', { name: 'Add to batch' }).click()
  await expect(page.getByText(/Nothing sends until the batch is approved/)).toBeVisible()
})

test('detail pages offer predictable back navigation', async ({ page }) => {
  await login(page, 'USER')
  await openTab(page, 'Outreach', 'Batches')
  await page.getByRole('link', { name: /Q3 founders/ }).click()

  await page.getByRole('link', { name: 'Back to batches' }).click()
  await expect(page).toHaveURL(/\/outreach\?tab=batches$/)
})

test('the review wizard builds a multi-step sequence', async ({ page }) => {
  await login(page, 'USER')
  await openTab(page, 'Outreach', 'Batches')
  await page.getByRole('link', { name: /Q3 founders/ }).click()

  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('Template').selectOption({ index: 1 })
  await page.getByRole('button', { name: 'Continue' }).click()

  // Sequence step: add a follow-up and give it copy.
  await expect(page.getByText('Step 1 — initial email')).toBeVisible()
  await page.getByRole('button', { name: '+ Add follow-up step' }).click()
  await expect(page.getByText('Step 2 — follow-up')).toBeVisible()
  await page.locator('#wizard-subject-1').fill('Second touch')
  await page.locator('#wizard-body-1').fill('A short nudge.')
  await page.getByRole('button', { name: 'Continue' }).click()

  // Preview shows both steps for each sampled lead.
  await expect(page.getByText('Step 2', { exact: false }).first()).toBeVisible()
})
