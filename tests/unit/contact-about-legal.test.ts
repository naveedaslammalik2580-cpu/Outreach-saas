import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const read = (p: string) => readFileSync(join(root, p), 'utf8')

test('contact, about and refund pages exist with footer', () => {
  for (const p of ['app/contact/page.tsx', 'app/about/page.tsx', 'app/refund/page.tsx']) {
    assert.ok(existsSync(join(root, p)), p)
    assert.match(read(p), /<Footer \/>/)
  }
})

test('contact API validates with zod and rate limits', () => {
  const route = read('app/api/contact/route.ts')
  assert.match(route, /contactSchema/)
  assert.match(route, /consumeRateLimit\('contact'/)
  assert.match(route, /consumeRateLimit\(\s*'contact-email'/)
  assert.match(route, /SUPPORT_EMAIL/)
})

test('legal pages have effective date, brackets, no old email', () => {
  for (const p of ['app/privacy/page.tsx', 'app/terms/page.tsx', 'app/refund/page.tsx']) {
    assert.match(read(p), /Effective date: 20 December 2026/)
    assert.doesNotMatch(read(p), /privacy@outreach\.app/)
  }
  assert.match(read('app/refund/page.tsx'), /TO BE FILLED IN/)
})

test('footer links only existing pages', () => {
  const footer = read('components/marketing/Footer.tsx')
  for (const href of ['/pricing', '/about', '/contact', '/terms', '/privacy', '/refund']) {
    assert.ok(footer.includes(`href="${href}"`), href)
  }
})
