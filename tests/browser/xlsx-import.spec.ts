import { test, expect, type Page } from 'playwright/test'
import { login, navigate } from './helpers'
import { buildSimpleWorkbook, buildWorkbook } from '../fixtures/xlsx'

const HEADERS = ['Email Address', 'First Name', 'last_name', 'Company', 'LinkedIn URL', 'Notes']

/** Uploads bytes as a file through the wizard's hidden input. */
async function upload(page: Page, bytes: Uint8Array, name = 'leads.xlsx') {
  await page.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(bytes),
  })
}

async function openImporter(page: Page) {
  await login(page)
  await navigate(page, 'Leads')
  await page.getByRole('button', { name: 'Import Leads' }).click()
  await expect(page.getByText(/Drop your Excel workbook here/)).toBeVisible()
}

/** Fails the test if the page logs an error or throws. */
function watchForErrors(page: Page) {
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`)
  })
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
  return problems
}

test('imports a genuine XLSX workbook end to end', async ({ page }) => {
  const problems = watchForErrors(page)

  // Any request that actually leaves for /api/ would mean mock mode was bypassed.
  const apiRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) apiRequests.push(request.url())
  })

  await openImporter(page)

  const bytes = buildSimpleWorkbook(HEADERS, [
    ['browser.one@example.com', 'Browser', 'One', 'Playwright Ltd', 'https://example.com/in/one', 'note'],
    ['browser.two@example.com', 'Browser', 'Two', 'Playwright Ltd', '', ''],
    ['not-an-email', 'Bad', 'Row', 'Nowhere', '', ''],
  ])
  await upload(page, bytes)

  // Mapping step auto-guesses the headers.
  await expect(page.getByRole('button', { name: /Validate 3 rows/ })).toBeVisible()
  await expect(page.getByLabel('Map Email Address')).toHaveValue('email')
  await expect(page.getByLabel('Map last_name')).toHaveValue('lastName')
  await page.getByRole('button', { name: /Validate 3 rows/ }).click()

  // Review step: totals must reconcile with the listed rows.
  await expect(page.getByText('Total rows')).toBeVisible()
  await expect(page.getByRole('button', { name: /Import 2 leads/ })).toBeVisible()
  await expect(page.getByText('Email format is not valid')).toBeVisible()

  await page.getByRole('button', { name: /Import 2 leads/ }).click()

  // Done step reports what happened and offers the review batch.
  await expect(page.getByRole('button', { name: 'Create review batch' })).toBeVisible()
  await expect(page.getByText('Imported', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Done' }).click()

  // The imported leads are really there.
  await page.getByPlaceholder(/Search/i).fill('browser.one@example.com')
  await expect(page.getByRole('table').getByText('browser.one@example.com')).toBeVisible()

  expect(apiRequests, 'mock mode must not issue real /api/ requests').toEqual([])
  expect(problems).toEqual([])
})

test('offers a worksheet selector for multi-sheet workbooks', async ({ page }) => {
  await openImporter(page)

  const bytes = buildWorkbook([
    { name: 'Contacts', rows: [HEADERS, ['sheet.one@example.com', 'One', '', '', '', '']] },
    { name: 'Archive', rows: [HEADERS, ['sheet.two@example.com', 'Two', '', '', '', '']] },
  ])
  await upload(page, bytes)

  await expect(page.getByRole('radiogroup', { name: 'Worksheet' })).toBeVisible()
  await page.getByRole('radio', { name: /Archive/ }).click()
  await page.getByRole('button', { name: 'Continue' }).click()

  await page.getByRole('button', { name: /Validate 1 row/ }).click()
  await expect(page.getByText('sheet.two@example.com')).toBeVisible()
  await expect(page.getByText('sheet.one@example.com')).toHaveCount(0)
})

test('rejects a formula-backed email even with a valid cached result', async ({ page }) => {
  await openImporter(page)

  const bytes = buildWorkbook([
    {
      name: 'Sheet1',
      rows: [
        HEADERS,
        [
          { formula: 'CONCATENATE(B2,"@example.com")', value: 'looksfine@example.com' },
          'Derived', '', '', '', '',
        ],
        ['plain@example.com', 'Plain', '', '', '', ''],
      ],
    },
  ])
  await upload(page, bytes)
  await page.getByRole('button', { name: /Validate 2 rows/ }).click()

  await expect(page.getByText('Cell contains a formula instead of a plain value')).toBeVisible()
  await expect(page.getByRole('button', { name: /Import 1 lead/ })).toBeVisible()
})

test('rejects unsupported formats with an actionable message', async ({ page }) => {
  await openImporter(page)

  await page.locator('input[type="file"]').setInputFiles({
    name: 'leads.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('email,firstName\na@example.com,A\n'),
  })
  await expect(page.getByText(/Plain text files are not supported/i)).toBeVisible()

  // A CSV renamed to .xlsx is caught by content, not by name.
  await page.locator('input[type="file"]').setInputFiles({
    name: 'disguised.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('email,firstName\na@example.com,A\n'),
  })
  await expect(page.getByText(/could not be read|not a valid/i)).toBeVisible()
})

test('imported spreadsheet markup is shown as text, never executed', async ({ page }) => {
  const problems = watchForErrors(page)
  let dialogOpened = false
  page.on('dialog', async (dialog) => {
    dialogOpened = true
    await dialog.dismiss()
  })

  await openImporter(page)

  const bytes = buildSimpleWorkbook(HEADERS, [
    ['xss@example.com', '<img src=x onerror=alert(1)>', '', '<script>alert(2)</script>', '', ''],
  ])
  await upload(page, bytes)
  await page.getByRole('button', { name: /Validate 1 row/ }).click()

  await expect(page.getByText('<img src=x onerror=alert(1)>')).toBeVisible()
  expect(dialogOpened, 'no script from a cell may run').toBe(false)
  expect(problems).toEqual([])
})

test('the wizard is operable by keyboard and labelled for assistive tech', async ({ page }) => {
  await openImporter(page)

  const dropZone = page.getByRole('button', { name: 'Choose an Excel workbook to import' })
  await expect(dropZone).toBeVisible()
  await dropZone.focus()
  await expect(dropZone).toBeFocused()

  await upload(page, buildSimpleWorkbook(HEADERS, [['kb@example.com', 'K', '', '', '', '']]))

  // Every mapping control carries an accessible name.
  for (const header of HEADERS) {
    await expect(page.getByLabel(`Map ${header}`)).toBeVisible()
  }

  // Escape closes the modal and returns to the page.
  await page.keyboard.press('Escape')
  await expect(page.getByText(/Drop your Excel workbook here/)).toHaveCount(0)
})
