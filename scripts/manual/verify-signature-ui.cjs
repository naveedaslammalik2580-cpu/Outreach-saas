/** UI-only smoke test against a completed .next-signatures-build build.
 * Starts its own local server with database, email and background jobs disabled.
 * Browser API requests use in-memory fixtures; no real session is impersonated.
 * Run: node scripts/manual/verify-signature-ui.cjs
 */
require('dotenv').config()
const { spawn } = require('child_process')
const fs = require('fs')
const { chromium } = require('playwright')
const { expect } = require('playwright/test')
const jwt = require('jsonwebtoken')

const origin = 'http://127.0.0.1:3117'
const brand = { id: '11111111-1111-4111-8111-111111111111', name: 'Fixture Brand', status: 'ACTIVE', slug: 'fixture-brand' }
const user = { id: 'signature-ui-fixture', workspaceId: 'signature-ui-workspace', name: 'Fixture Admin', email: 'fixture@example.invalid', role: 'ADMIN', emailVerified: true }
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3117'], {
  windowsHide: true,
  env: { ...process.env, NEXT_DIST_DIR: '.next-signatures-build', NEXT_TELEMETRY_DISABLED: '1', DATABASE_OPERATIONS_ENABLED: 'false',
    // Fabricated values only in this isolated process satisfy the existing
    // production startup checks; provider calls and all API traffic stay off.
    RESEND_WEBHOOK_SECRET: 'signature-ui-fixture-not-a-real-secret', INBOUND_REPLY_ADDRESS: 'fixture@example.invalid',
    BACKGROUND_JOBS_ENABLED: 'false', EMAIL_DELIVERY_ENABLED: 'false', TRANSACTIONAL_EMAIL_ENABLED: 'false', NEXT_PUBLIC_SENTRY_DSN: '', SENTRY_AUTH_TOKEN: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverOutput = ''
for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { serverOutput = (serverOutput + chunk).slice(-8000) })
function safeServerOutput() {
  let output = serverOutput
  for (const [key, value] of Object.entries(process.env)) {
    if (/SECRET|TOKEN|KEY|DATABASE_URL|DIRECT_URL|SENTRY_DSN|PASSWORD/.test(key) && value) output = output.split(value).join('[REDACTED]')
  }
  return output.replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED-DSN]').slice(-2000)
}

let browser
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
    // The edge sees only a fabricated fixture principal. Every /api request is
    // intercepted below, and database access is disabled in the server process.
    await context.addCookies([{ name: 'access_token', value: jwt.sign({ userId: user.id, workspaceId: user.workspaceId, email: user.email, sv: 0 }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' }), url: origin }])
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let rows = []
    let bytes
    let deletes = 0
    await page.route('**/api/**', async route => {
      const request = route.request()
      const pathname = new URL(request.url()).pathname
      if (pathname === '/api/auth/me') return route.fulfill({ json: { user } })
      if (pathname === '/api/brands') return route.fulfill({ json: { success: true, data: [brand] } })
      if (pathname.startsWith('/api/signature-banners/')) return route.fulfill({ contentType: 'image/png', body: bytes })
      if (pathname.startsWith('/api/signatures')) {
        if (request.method() === 'GET') return route.fulfill({ json: { success: true, data: rows } })
        if (request.method() === 'DELETE') { rows = []; deletes++; return route.fulfill({ json: { success: true, data: { deleted: true } } }) }
        const form = await new Response(request.postDataBuffer(), { headers: { 'content-type': request.headers()['content-type'] } }).formData()
        const metadata = JSON.parse(form.get('metadata'))
        const file = form.get('banner')
        if (file) bytes = Buffer.from(await file.arrayBuffer())
        const row = { ...metadata, id: 'fixture-signature', brand, bannerImageUrl: `${origin}/api/signature-banners/11111111-1111-4111-8111-111111111111`, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
        rows = [row]
        return route.fulfill({ json: { success: true, data: row } })
      }
      return route.fulfill({ json: { success: true, data: { count: 0, avatarUrl: null, items: [] } } })
    })
    await page.goto(`${origin}/signatures`)
    await expect(page.getByRole('heading', { name: 'Email Signatures', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Add Signature', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Add Signature' })
    await dialog.getByLabel('Brand', { exact: false }).filter({ hasNotText: 'Default' }).first().selectOption(brand.id)
    await dialog.getByLabel('Signature Name').fill('Fixture Team')
    await dialog.getByLabel('Banner Alt Text').fill('Fixture Team banner')
    // A synthetic raster fixture only, to exercise uploading a finished banner.
    const fixture = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 140
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#183153'; ctx.fillRect(0, 0, 600, 140)
      ctx.fillStyle = '#ffffff'; ctx.font = 'bold 28px sans-serif'; ctx.fillText('Fixture Team', 30, 65)
      ctx.font = '18px sans-serif'; ctx.fillText('Existing banner upload', 30, 100)
      return canvas.toDataURL('image/png').split(',')[1]
    })
    const upload = dialog.locator('input[type=file]')
    await upload.setInputFiles({ name: 'invalid.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') })
    await expect(dialog.getByRole('alert')).toContainText('PNG, JPG, or WebP')
    await upload.setInputFiles({ name: 'banner.png', mimeType: 'image/png', buffer: Buffer.from(fixture, 'base64') })
    await dialog.getByLabel('Whole Banner Link').fill('https://example.invalid/banner')
    for (const label of ['Website URL', 'LinkedIn URL', 'Facebook URL', 'Instagram URL', 'X URL']) await dialog.getByLabel(label, { exact: true }).fill('https://example.invalid')
    await dialog.getByRole('switch', { name: 'Make Brand Default' }).check()
    await expect(dialog.getByRole('region', { name: 'Signature preview' }).getByRole('link', { name: 'LinkedIn' })).toBeVisible()
    await dialog.getByRole('switch', { name: 'Show Social Links' }).uncheck()
    await expect(dialog.getByRole('link', { name: 'LinkedIn', exact: true })).toHaveCount(0)
    await dialog.getByRole('switch', { name: 'Show Social Links' }).check()
    await page.screenshot({ path: `test-results/signatures-form-${viewport.width}.png`, fullPage: true })
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText('Default', { exact: true }).filter({ visible: true }).first()).toBeVisible()
    await expect.poll(() => page.getByAltText('Fixture Team banner').filter({ visible: true }).first().evaluate(image => image.naturalWidth)).toBe(600)
    await page.screenshot({ path: `test-results/signatures-list-${viewport.width}.png`, fullPage: true })
    await page.getByRole('button', { name: 'Edit', exact: true }).filter({ visible: true }).first().click()
    const edit = page.getByRole('dialog', { name: 'Edit Signature' })
    await expect(edit.getByLabel('Signature Name')).toHaveValue('Fixture Team')
    await expect(edit.locator('select')).toBeDisabled()
    await edit.getByRole('button', { name: 'Remove image' }).click()
    await edit.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(edit.getByRole('alert')).toContainText('Upload a banner')
    await edit.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Edit', exact: true }).filter({ visible: true }).first().click()
    await edit.getByRole('switch', { name: 'Active', exact: true }).uncheck()
    await edit.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(edit).toHaveCount(0)
    await expect(page.getByText('Inactive', { exact: true }).filter({ visible: true }).first()).toBeVisible()
    await page.getByRole('button', { name: 'Delete', exact: true }).filter({ visible: true }).first().click()
    const confirmation = page.getByRole('dialog', { name: 'Delete signature?' })
    await expect(confirmation).toContainText('no default signature')
    if (deletes !== 0) throw new Error('Delete ran before confirmation')
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
    await page.getByRole('button', { name: 'Delete', exact: true }).filter({ visible: true }).first().click()
    await confirmation.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(confirmation).toHaveCount(0)
    await expect(page.getByText('No signatures yet for this brand selection.').filter({ visible: true }).first()).toBeVisible()
    if (deletes !== 1 || errors.length) throw new Error(`UI checks failed: ${errors.join('; ')}`)
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error('Page overflows horizontally')
    console.log(`PASS ${viewport.width}px: create, upload rejection, preview, social toggle, edit, required banner, status, delete confirmation, responsive layout`)
    await context.close()
  }
}

run().catch(error => { console.error(error.message); console.error(safeServerOutput()); process.exitCode = 1 }).finally(async () => {
  if (browser) await browser.close()
  server.kill()
})
