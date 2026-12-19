import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('nested batch recipient/step creates omit brandId (Prisma fills composite FK)', () => {
  const src = readFileSync('lib/server/batches.ts', 'utf8')
  assert.doesNotMatch(src, /recipients:\s*\{\s*create: leads\.map\(\(lead\) => \(\{\s*brandId:/)
  assert.doesNotMatch(src, /state: RecipientStepState\.PENDING, brandId:/)
  assert.doesNotMatch(src, /state: RecipientStepState\.PENDING,\s*brandId:/)
})
