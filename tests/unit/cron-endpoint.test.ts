import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isCronAuthorized } from '../../lib/security/cronAuth'

test('cron auth fails closed when CRON_SECRET is unset or empty', () => {
  assert.equal(isCronAuthorized('Bearer anything', undefined), false)
  assert.equal(isCronAuthorized('Bearer anything', ''), false)
  assert.equal(isCronAuthorized(null, undefined), false)
})

test('cron auth accepts only the exact bearer secret', () => {
  assert.equal(isCronAuthorized('Bearer s3cret-value', 's3cret-value'), true)
  assert.equal(isCronAuthorized('Bearer wrong-value', 's3cret-value'), false)
  assert.equal(isCronAuthorized('Bearer s3cret-value-extra', 's3cret-value'), false)
  assert.equal(isCronAuthorized('s3cret-value', 's3cret-value'), false)
  assert.equal(isCronAuthorized('bearer s3cret-value', 's3cret-value'), false)
  assert.equal(isCronAuthorized('', 's3cret-value'), false)
  assert.equal(isCronAuthorized(null, 's3cret-value'), false)
})

test('cron route checks secret, then safety flag, then runs sequence worker once', () => {
  const src = readFileSync(
    path.join(process.cwd(), 'app', 'api', 'cron', 'run', 'route.ts'),
    'utf8',
  )
  const authAt = src.indexOf('isCronAuthorized')
  const flagAt = src.indexOf('isBackgroundJobsEnabled()')
  const runAt = src.indexOf('sequenceWorkerJob(')
  assert.ok(authAt > -1 && flagAt > authAt && runAt > flagAt, 'guard order: secret, flag, run')
  assert.match(src, /triggeredBy: 'cron'/)
  assert.equal(src.match(/sequenceWorkerJob\(/g)?.length, 1, 'worker runs exactly once')
  assert.doesNotMatch(src, /console\.(log|error|warn)/, 'route logs nothing, secret included')
})
