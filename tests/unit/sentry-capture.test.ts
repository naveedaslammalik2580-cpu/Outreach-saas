import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { scrubForReport } from '../../lib/observability/capture'

describe('sentry capture scrubbing', () => {
  it('removes emails, bearer tokens, key values, long secrets and URL queries', () => {
    const out = scrubForReport(
      'send to lead@example.com failed Bearer abc.def token=xyz123 ' +
        'key abcdefghijklmnopqrstuvwxyz0123456789 https://x.test/hook?token=secret',
    )
    assert.ok(!out.includes('lead@example.com'))
    assert.ok(!out.includes('abc.def'))
    assert.ok(!out.includes('xyz123'))
    assert.ok(!out.includes('abcdefghijklmnopqrstuvwxyz0123456789'))
    assert.ok(!out.includes('token=secret'))
  })

  it('send, job, webhook and Gmail paths report through the wrapper', () => {
    for (const file of [
      'lib/server/dispatch.ts',
      'lib/server/worker.ts',
      'lib/jobs/runner.ts',
      'lib/email/sendEmail.ts',
      'lib/email/providers/gmail.ts',
      'app/api/webhooks/email/route.ts',
      'app/api/webhooks/inbound/route.ts',
    ]) {
      const src = readFileSync(file, 'utf8')
      assert.ok(src.includes('captureServer'), file)
      assert.ok(!src.includes('console.error'), file)
    }
  })

  it('tags carry workspace and job, never an address field', () => {
    const src = readFileSync('lib/observability/capture.ts', 'utf8')
    assert.ok(src.includes('workspace_id'))
    assert.ok(src.includes('job: context.job'))
    assert.ok(!/email\??:/.test(src.split('interface CaptureContext')[1]?.split('}')[0] ?? ''))
  })
})
