/** Phase 2 browser checks. Uses a completed .next-template-signatures-build,
 * an isolated local server, fixture API responses and blocked external traffic.
 * Run: node scripts/verify-template-signature-ui.cjs
 */
require('dotenv').config()
const { spawn } = require('child_process')
const fs = require('fs')
const { chromium } = require('playwright')
const { expect } = require('playwright/test')
const jwt = require('jsonwebtoken')

const origin = 'http://127.0.0.1:3118'
const brands = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Fixture Brand A', status: 'ACTIVE', slug: 'fixture-a' },
  { id: '22222222-2222-4222-8222-222222222222', name: 'Fixture Brand B', status: 'ACTIVE', slug: 'fixture-b' },
]
const user = { id: 'template-signature-ui-fixture', workspaceId: 'template-signature-workspace', name: 'Fixture Admin', email: 'fixture@example.invalid', role: 'ADMIN', emailVerified: true }
const ids = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd']
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3118'], {
  windowsHide: true,
  env: { ...process.env, NEXT_DIST_DIR: '.next-template-signatures-build', NEXT_TELEMETRY_DISABLED: '1', DATABASE_OPERATIONS_ENABLED: 'false',
    RESEND_WEBHOOK_SECRET: 'template-signature-ui-fixture-not-a-real-secret', INBOUND_REPLY_ADDRESS: 'fixture@example.invalid',
    BACKGROUND_JOBS_ENABLED: 'false', EMAIL_DELIVERY_ENABLED: 'false', TRANSACTIONAL_EMAIL_ENABLED: 'false', NEXT_PUBLIC_SENTRY_DSN: '', SENTRY_AUTH_TOKEN: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-4000) })
let browser
let currentPage
async function run() {
  let ready = false
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null) throw new Error('Isolated UI server could not start')
    try { if ((await fetch(origin, { signal: AbortSignal.timeout(2000) })).ok) { ready = true; break } } catch { /* startup */ }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  if (!ready) throw new Error('Isolated UI server did not become ready')
  browser = await chromium.launch({ headless: true })
  fs.mkdirSync('test-results', { recursive: true })
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport })
    await context.addCookies([{ name: 'access_token', value: jwt.sign({ userId: user.id, workspaceId: user.workspaceId, email: user.email, sv: 0 }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' }), url: origin }])
    const page = await context.newPage()
    currentPage = page
    const errors = []
    const writes = []
    let imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
    const signatures = ids.map((id, index) => ({
      id, brandId: brands[index === 3 ? 1 : 0].id, brand: brands[index === 3 ? 1 : 0],
      name: ['A Main Signature', 'A Sales Signature', 'Inactive Signature', 'B Main Signature'][index],
      bannerImageUrl: `https://public.example.invalid/api/signature-banners/${id}`, bannerAltText: 'Finished fixture banner',
      bannerLink: 'https://example.invalid/banner', websiteUrl: 'https://example.invalid', linkedinUrl: 'https://example.invalid/linkedin',
      facebookUrl: null, instagramUrl: null, xUrl: null,
      showSocialLinks: index !== 1, isBrandDefault: index === 0, isActive: index !== 2,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }))
    let rows = [{ id: 'legacy', brandId: brands[0].id, ownerId: user.id, workspaceId: user.workspaceId,
      name: 'Legacy Template', subject: 'Legacy subject', body: 'Legacy copy', variables: [],
      signatureMode: 'NONE', signatureId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }]
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await page.route('**/api/**', async route => {
      const request = route.request()
      const url = new URL(request.url())
      const pathname = url.pathname
      if (pathname === '/api/auth/me') return route.fulfill({ json: { user } })
      if (pathname === '/api/brands') return route.fulfill({ json: { success: true, data: brands } })
      if (pathname.startsWith('/api/signature-banners/')) return route.fulfill({ contentType: 'image/png', body: imageBytes })
      if (pathname === '/api/signatures') {
        if (url.searchParams.get('active') !== 'true' || !url.searchParams.get('brandId')) throw new Error('Picker request is not scoped to an active brand')
        return route.fulfill({ json: { success: true, data: signatures.filter(s => s.brandId === url.searchParams.get('brandId') && s.isActive) } })
      }
      if (pathname.startsWith('/api/templates')) {
        if (request.method() === 'GET') return route.fulfill({ json: { success: true, data: { items: rows, pagination: { page: 1, limit: 20, total: rows.length, totalPages: 1 } } } })
        const body = request.postDataJSON()
        writes.push(body)
        if (request.method() === 'POST') rows.unshift({ ...body, id: 'created', ownerId: user.id, workspaceId: user.workspaceId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
        else if (request.method() === 'PATCH') Object.assign(rows.find(row => row.id === pathname.split('/').pop()), body)
        return route.fulfill({ json: { success: true, data: rows.find(row => row.id === pathname.split('/').pop()) ?? rows[0] } })
      }
      if (request.method() !== 'GET') throw new Error(`Unexpected mutation: ${pathname}`)
      return route.fulfill({ json: { success: true, data: { count: 0, avatarUrl: null, items: [] } } })
    })
    await page.goto(`${origin}/templates`)
    await expect(page.getByRole('heading', { name: 'Templates', exact: true })).toBeVisible()
    const canvasImage = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 140
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#183153'; ctx.fillRect(0, 0, 600, 140)
      ctx.fillStyle = '#fff'; ctx.font = 'bold 28px sans-serif'; ctx.fillText('Existing signature banner', 28, 65)
      ctx.font = '18px sans-serif'; ctx.fillText('Fixture Brand A', 28, 101)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    imageBytes = Buffer.from(canvasImage, 'base64')
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
    let dialog = page.getByRole('dialog', { name: 'Edit Template' })
    await expect(dialog.getByLabel('Signature', { exact: true })).toHaveValue('NONE')
    await dialog.getByRole('button', { name: 'Preview Signature' }).click()
    await expect(dialog.getByText('No signature selected', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

    await page.getByRole('button', { name: '+ New Template', exact: true }).click()
    dialog = page.getByRole('dialog', { name: 'New Template' })
    await expect(dialog.getByLabel('Signature', { exact: true })).toHaveValue('BRAND_DEFAULT')
    await expect(dialog.getByLabel('Signature', { exact: true })).toBeDisabled()
    await dialog.getByLabel('Brand', { exact: false }).selectOption(brands[0].id)
    const selection = dialog.getByLabel('Signature', { exact: true })
    await expect(selection.locator('option', { hasText: 'A Sales Signature' })).toHaveCount(1)
    await expect(selection.locator('option', { hasText: 'Inactive Signature' })).toHaveCount(0)
    await expect(selection.locator('option', { hasText: 'B Main Signature' })).toHaveCount(0)
    await dialog.getByLabel('Name', { exact: true }).fill('Phase 2 Template')
    await dialog.getByLabel('Subject', { exact: false }).fill('Hello {{company}}')
    await dialog.getByLabel('Body', { exact: false }).fill('The original body stays unchanged.')
    await dialog.getByRole('button', { name: 'Preview Signature' }).click()
    const preview = dialog.getByRole('region', { name: 'Signature preview' })
    await expect(preview.getByText('A Main Signature', { exact: true })).toBeVisible()
    await expect(preview.getByRole('link', { name: 'LinkedIn', exact: true })).toBeVisible()
    await expect(preview.getByText('Whole banner link:', { exact: false })).toBeVisible()
    await expect.poll(() => preview.getByRole('img').evaluate(image => image.naturalWidth)).toBe(600)
    await page.screenshot({ path: `test-results/template-signature-preview-${viewport.width}.png`, fullPage: true })
    await selection.selectOption(ids[1])
    await dialog.getByRole('button', { name: 'Preview Signature' }).click()
    await expect(preview.getByText('A Sales Signature', { exact: true })).toBeVisible()
    await expect(preview.getByRole('link', { name: 'LinkedIn', exact: true })).toHaveCount(0)
    await dialog.getByLabel('Brand', { exact: false }).selectOption(brands[1].id)
    await expect(selection).toHaveValue('BRAND_DEFAULT')
    await expect(selection.locator(`option[value="${ids[1]}"]`)).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Preview Signature' }).click()
    await expect(preview.getByText('No default signature configured for this brand.', { exact: true })).toBeVisible()
    await dialog.getByLabel('Brand', { exact: false }).selectOption(brands[0].id)
    await expect(selection.locator(`option[value="${ids[1]}"]`)).toHaveCount(1)
    await selection.selectOption(ids[1])
    // Signature is physically between Body and Variables, without moving either.
    const order = await dialog.evaluate(root => {
      const body = root.querySelector('#template-body')
      const selects = root.querySelectorAll('select')
      const variables = Array.from(root.querySelectorAll('label')).find(label => label.textContent.includes('Variables'))
      return Boolean(body.compareDocumentPosition(selects[1]) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(selects[1].compareDocumentPosition(variables) & Node.DOCUMENT_POSITION_FOLLOWING)
    })
    if (!order) throw new Error('Signature field is not between Body and Variables')
    await dialog.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    if (writes.at(-1).signatureMode !== 'SPECIFIC' || writes.at(-1).signatureId !== ids[1] || writes.at(-1).body !== 'The original body stays unchanged.') throw new Error('Create payload lost signature configuration or changed the body')

    await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
    dialog = page.getByRole('dialog', { name: 'Edit Template' })
    await expect(dialog.getByLabel('Signature', { exact: true })).toHaveValue(ids[1])
    await expect(dialog.getByLabel('Brand', { exact: false })).toBeDisabled()
    await dialog.getByLabel('Subject', { exact: false }).fill('Only the subject changed')
    await dialog.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    if ('signatureMode' in writes.at(-1) || 'signatureId' in writes.at(-1)) throw new Error('Copy-only edit unexpectedly overwrote signature settings')
    for (const mode of ['NONE', 'BRAND_DEFAULT']) {
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
      await dialog.getByLabel('Signature', { exact: true }).selectOption(mode)
      await dialog.getByRole('button', { name: 'Update', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      if (writes.at(-1).signatureMode !== mode || writes.at(-1).signatureId !== null) throw new Error('Mode transition did not clear signatureId')
    }
    // A default changed elsewhere is resolved afresh when previewing.
    signatures[0].isBrandDefault = false; signatures[1].isBrandDefault = true
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
    await dialog.getByRole('button', { name: 'Preview Signature' }).click()
    await expect(dialog.getByRole('region', { name: 'Signature preview' }).getByText('A Sales Signature', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

    // Deactivation retains the saved id, hides it from active options and does
    // not rewrite it when an unrelated field is saved.
    rows[0].signatureMode = 'SPECIFIC'; rows[0].signatureId = ids[0]; signatures[0].isActive = false
    await page.reload()
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
    await expect(dialog.getByLabel('Signature', { exact: true })).toHaveValue(ids[0])
    await expect(dialog.getByText('The saved signature is inactive or unavailable. Its setting is retained until you choose another option.', { exact: true })).toBeVisible()
    await expect(dialog.getByLabel('Signature', { exact: true }).locator('option', { hasText: 'A Main Signature' })).toHaveCount(0)
    await dialog.getByLabel('Subject', { exact: false }).fill('Retain inactive selection')
    await dialog.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    if ('signatureMode' in writes.at(-1) || rows[0].signatureId !== ids[0]) throw new Error('Inactive selection changed on an unrelated edit')
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error('Horizontal page overflow')
    if (errors.length) throw new Error(errors.join('; '))
    console.log(`PASS ${viewport.width}px: legacy NONE, new Brand Default, active brand options, all previews, brand reset, saved selection, mode changes, partial edits and inactive references`)
    await context.close()
    currentPage = null
  }
}
run().catch(async error => {
  if (currentPage) await currentPage.screenshot({ path: 'test-results/template-signature-failure.png', fullPage: true }).catch(() => {})
  console.error(error.message)
  for (const [key, value] of Object.entries(process.env)) {
    if (/SECRET|TOKEN|KEY|DATABASE_URL|DIRECT_URL|SENTRY_DSN|PASSWORD/.test(key) && value) output = output.split(value).join('[REDACTED]')
  }
  console.error(output.replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED-DSN]').slice(-2000))
  process.exitCode = 1
}).finally(async () => { if (browser) await browser.close(); server.kill() })
