import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const read = (p: string) => readFileSync(join(root, p), 'utf8')

const PUBLIC_PAGES: Array<[string, string]> = [
  ['app/page.tsx', '/'],
  ['app/pricing/page.tsx', '/pricing'],
  ['app/about/page.tsx', '/about'],
  ['app/contact/page.tsx', '/contact'],
  ['app/terms/page.tsx', '/terms'],
  ['app/privacy/page.tsx', '/privacy'],
  ['app/refund/page.tsx', '/refund'],
]

test('robots and sitemap list only live public pages', () => {
  assert.ok(existsSync(join(root, 'app/robots.ts')))
  assert.ok(existsSync(join(root, 'app/sitemap.ts')))
  const sitemap = read('app/sitemap.ts')
  for (const [, path] of PUBLIC_PAGES.slice(1)) assert.ok(sitemap.includes(`'${path}'`), path)
  assert.doesNotMatch(sitemap, /login|register|dashboard/)
  const robots = read('app/robots.ts')
  assert.match(robots, /disallow/)
  assert.match(robots, /sitemap\.xml/)
})

test('every public page exports metadata with title and description', () => {
  for (const [file, path] of PUBLIC_PAGES) {
    const src = read(file)
    assert.match(src, /export const metadata/, file)
    assert.match(src, /pageMetadata\(\{/, file)
    assert.match(src, /title:/, file)
    assert.match(src, /description:/, file)
    assert.ok(src.includes(`path: '${path}'`), `${file} canonical path`)
  }
  const helper = read('lib/marketing/metadata.ts')
  assert.match(helper, /alternates: \{ canonical/)
  assert.match(helper, /openGraph/)
  assert.match(helper, /twitter/)
})

test('homepage has Organization and SoftwareApplication JSON-LD, no invented ratings', () => {
  const home = read('app/page.tsx')
  assert.match(home, /application\/ld\+json/)
  assert.match(home, /'Organization'/)
  assert.match(home, /'SoftwareApplication'/)
  assert.doesNotMatch(home, /aggregateRating|reviewCount/)
})

test('no Connect Gmail label links to /register', () => {
  const home = read('app/page.tsx')
  assert.doesNotMatch(home, /href="\/register"[^>]*>Connect/)
  assert.match(home, /href="\/register" className="tm-action">Create workspace/)
  assert.match(read('components/marketing/Hero.tsx'), /href="\/register" className="tm-action">Get started free/)
})
