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

test('cron route checks secret, then safety flag, then dispatches by job name', () => {
  const src = readFileSync(
    path.join(process.cwd(), 'app', 'api', 'cron', 'run', 'route.ts'),
    'utf8',
  )
  const authAt = src.indexOf('isCronAuthorized')
  const flagAt = src.indexOf('isBackgroundJobsEnabled()')
  const runAt = src.indexOf('JOB_FUNCTIONS[job](')
  assert.ok(authAt > -1 && flagAt > authAt && runAt > flagAt, 'guard order: secret, flag, run')
  assert.match(src, /triggeredBy: 'cron'/)
  assert.match(src, /isJobName\(requested\)/, 'unknown job names are rejected')
  assert.match(src, /'sequence-worker'/, 'no job in body defaults to sequence worker')
  assert.doesNotMatch(src, /console\.(log|error|warn)/, 'route logs nothing, secret included')
})

test('registry covers the four remaining jobs and every job runs under the JobLock runner', () => {
  const registry = readFileSync(path.join(process.cwd(), 'lib', 'jobs', 'registry.ts'), 'utf8')
  const jobs: Array<[string, string]> = [
    ['sequence-worker', 'sequence-worker.ts'],
    ['warmup-checker', 'warmup-checker.ts'],
    ['reset-daily-limits', 'reset-daily-limits.ts'],
    ['retry-emails', 'retry-emails.ts'],
  ]
  for (const [name, file] of jobs) {
    assert.match(registry, new RegExp(`'${name}':`), `registry has ${name}`)
    const jobSrc = readFileSync(path.join(process.cwd(), 'lib', 'jobs', file), 'utf8')
    assert.match(jobSrc, /runJob\(/, `${name} goes through runJob (JobLock)`)
  }
  // Legacy Campaigns retired 2026-12-20: its job must not come back.
  assert.doesNotMatch(registry, /send-campaigns/, 'send-campaigns is retired with Campaigns')
  const schedule = readFileSync(path.join(process.cwd(), 'lib', 'jobs', 'schedule.ts'), 'utf8')
  assert.doesNotMatch(schedule, /name: 'send-campaigns'/, 'send-campaigns is not scheduled')
})

test('server startup validates the environment without registering jobs or timers', () => {
  const startup = readFileSync(path.join(process.cwd(), 'instrumentation.ts'), 'utf8')
  assert.match(startup, /validateEnv\(\)/)
  assert.doesNotMatch(startup, /lib\/jobs\/|node-cron|cron\.schedule|setInterval\(/)
  const manifest = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))
  assert.equal(manifest.dependencies['node-cron'], undefined)
})

test('jobs status reports last run per job from JobLock rows', () => {
  const src = readFileSync(
    path.join(process.cwd(), 'app', 'api', 'jobs', 'status', 'route.ts'),
    'utf8',
  )
  assert.match(src, /jobLock\.findMany/)
  assert.match(src, /lastRunAt/)
  assert.match(src, /external-cron/)
})
