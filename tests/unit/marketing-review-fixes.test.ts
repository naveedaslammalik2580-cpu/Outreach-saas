import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const read = (p: string) => readFileSync(join(root, p), 'utf8')

test('sample numbers on homepage carry a sample label', () => {
  const home = read('app/page.tsx')
  assert.match(home, /236 leads ready/)
  assert.match(home, /38\/50/)
  assert.match(home, /Daniel Smith/)
  const labels = home.match(/Sample data shown for illustration\./g) ?? []
  assert.ok(labels.length >= 3, `expected >=3 sample labels, got ${labels.length}`)
})

test('mobile nav includes Pricing like desktop nav', () => {
  const home = read('app/page.tsx')
  const mobile = home.split('p2-mobile-nav')[1] ?? ''
  assert.match(mobile, /href="\/pricing">Pricing</)
})

test('pricing table has a horizontal scroll wrapper for small screens', () => {
  const pricing = read('app/pricing/page.tsx')
  assert.match(pricing, /pricing-table-wrap/)
  const css = read('app/globals.css')
  assert.match(css, /\.pricing-table-wrap \{ overflow-x:auto; \}/)
})

test('marketing sections share one width and radius scale', () => {
  const css = read('app/globals.css')
  assert.match(css, /\.sl-section \{ max-width:1120px;/)
  assert.match(css, /\.sl-cta, \.sl-gmail-panel, \.sl-card \{ border-radius:14px; \}/)
  assert.match(css, /\.sl-reveal \{ transform:none;/)
})
