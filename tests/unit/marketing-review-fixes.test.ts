import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const read = (p: string) => readFileSync(join(root, p), 'utf8')

test('the interactive preview labels sample data and uses the product batch rows', () => {
  const home = read('app/page.tsx')
  const tour = read('components/marketing/HomeInteractive.tsx')
  assert.match(home, /<ProductTour \/>/)
  assert.match(tour, /<BatchRows batches=\{samples\}/)
  assert.match(tour, /Sample data shown for illustration\./)
  assert.match(tour, /className="tm-demo">Sample data/)
  assert.doesNotMatch(read('components/marketing/Hero.tsx'), /screenshot coming here/i)
})

test('desktop and mobile share the free product navigation', () => {
  const nav = read('components/marketing/HomeInteractive.tsx')
  assert.match(nav, /aria-controls="tm-links"/)
  assert.match(nav, /<nav id="tm-links"/)
  assert.match(nav, /links\.map/)
  for (const id of ['features', 'how-it-works', 'safety', 'faq']) assert.ok(nav.includes('#' + id))
  assert.doesNotMatch(nav + read('app/page.tsx'), /\/pricing|<PricingCards/)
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
