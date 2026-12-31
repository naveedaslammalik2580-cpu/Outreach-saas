/**
 * Speed pass (2026-12-16): query-count reductions must stay reduced.
 *
 * The database is remote (Supabase Mumbai) and the runtime pool is small, so
 * page latency is dominated by how many queries a request issues and how
 * many sequential stages precede the data. These source assertions pin the
 * shapes that keep those counts down; value parity is covered by
 * metrics-batching and performance-grouping tests.
 */
import test from 'node:test'
import { listPagination } from '@/lib/api/request'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(__dirname, '..', '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('metrics email counts come from aggregates, not five counts', () => {
  const source = read('lib/db/metrics.ts')
  assert.match(source, /emailLog\.aggregate/)
  assert.doesNotMatch(source, /emailLog\.count/)
})

test('performance counts come from one outcome-split groupBy', () => {
  const source = read('lib/server/performance.ts')
  assert.match(source, /by: \['sentById', 'outcome'\]/)
  assert.match(source, /by: \['outcome'\]/)
})

test('prisma query logging is opt-in', () => {
  const source = read('lib/db/client.ts')
  assert.match(source, /PRISMA_QUERY_LOG === 'true'/)
})

test('brands fetch starts in parallel with session resolution', () => {
  const source = read('lib/context/brand-context.tsx')
  assert.match(source, /earlyBrands\.current = apiRequest/)
})

test('list requests keep their default size and bound the number of rows read', () => {
  const page = (query: string) => listPagination(new URLSearchParams(query))
  assert.deepEqual(page(''), { page: 1, limit: 20, skip: 0 })
  assert.deepEqual(page('page=3&limit=999'), { page: 3, limit: 100, skip: 200 })
  assert.deepEqual(page('page=-1&limit=-1'), { page: 1, limit: 1, skip: 0 })
  assert.deepEqual(page('page=bad&limit=bad'), page(''))
})
