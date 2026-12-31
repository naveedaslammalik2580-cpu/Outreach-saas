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

test('the current homepage uses its responsive layout and honours reduced motion', () => {
  const css = read('app/home.css')
  assert.match(css, /\.tm \.tm-wrap \{ width:min\(/)
  assert.match(css, /prefers-reduced-motion:\s*reduce/)
  assert.doesNotMatch(read('app/globals.css'), /\.sl-section|\.home-reveal|\.p2-hero/)
})
