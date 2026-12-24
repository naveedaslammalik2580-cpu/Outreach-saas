import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(__dirname, '..', '..', '..')
const read = (...parts: string[]) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8')

test('user-visible branding says Tetramagnet, not Outreach', () => {
  const sidebar = read('components', 'layout', 'Sidebar.tsx')
  assert.match(sidebar, /Tetra<span className="text-accent">magnet<\/span>/)
  assert.doesNotMatch(sidebar, /out<span className="text-accent">reach<\/span>/)
  assert.match(read('app', 'layout.tsx'), /title: 'Tetramagnet'/)
  for (const page of ['login/LoginForm.tsx', 'register/page.tsx', 'forgot-password/page.tsx']) {
    assert.doesNotMatch(read('app', ...page.split('/')), /out<span className="text-accent">reach<\/span>/, page)
  }
  const mail = read('lib', 'email', 'transactional.ts')
  assert.match(mail, /subject: 'Reset your Tetramagnet password'/)
  assert.doesNotMatch(mail, /Outreach </)
})

test('brand refresh consumes the early fetch once so edits appear', () => {
  const ctx = read('lib', 'context', 'brand-context.tsx')
  assert.match(ctx, /const early = earlyBrands\.current\s*\n\s*earlyBrands\.current = null/)
  assert.doesNotMatch(ctx, /await \(earlyBrands\.current \?\?/)
  const panel = read('components', 'brands', 'BrandsPanel.tsx')
  assert.match(panel, /scrollIntoView/, 'Edit must bring the form into view')
})

test('avatar upload accepts WebP and larger photos, resized client-side', () => {
  const profile = read('lib', 'client', 'profile.ts')
  assert.match(profile, /image\/webp/)
  assert.match(profile, /AVATAR_INPUT_MAX_BYTES = 10 \* 1024 \* 1024/)
  assert.match(read('components', 'layout', 'UserMenu.tsx'), /accept="image\/jpeg,image\/png,image\/webp"/)
})
