import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createHarness } from './helpers/service-harness'
import { buildLeadVariables, NAME_FALLBACK, renderTemplate } from '@/lib/email/renderer'
import { renderEmailTemplate } from '@/lib/email/renderTemplate'
import { isAmbiguousProviderError } from '@/lib/email/providerAmbiguity'

const ROOT = path.resolve(__dirname, '..', '..', '..')
const BUILD = path.resolve(__dirname, '..', '..')
function stub(rel: string, exports: object) {
  const file = path.join(BUILD, rel)
  require.cache[file] = { id: file, filename: file, loaded: true, exports } as NodeJS.Module
}

for (const provider of ['brevo', 'resend', null]) {
  test('standalone retries refuse original provider ' + provider, async () => {
    const h = createHarness()
    await h.prisma.emailLog.create({ data: {
      id: 'legacy', provider, status: 'FAILED', outcome: 'FAILED',
      campaignId: null, batchId: null, source: 'MANUAL', senderAccountId: 's1',
    } })
    const failed: string[] = []
    stub('lib/db/retries.js', {
      getPendingRetriesForWorker: async () => [{ id: 'pending', emailLogId: 'legacy' }],
      markRetryFailed: async (id: string) => { failed.push(id) },
    })
    const engine = h.load<typeof import('@/lib/retry/engine')>('lib/retry/engine.js')
    assert.equal((await engine.scheduleFailedEmailRetries()).scheduled, 0)
    assert.equal((await engine.executePendingRetries()).failed, 1)
    assert.deepEqual(failed, ['pending'])
    assert.equal(h.provider.calls.length, 0)
  })
}

test('dispatch treats an ambiguous provider result as uncertain, not failed', () => {
  const source = fs.readFileSync(path.join(ROOT, 'lib', 'server', 'dispatch.ts'), 'utf8')
  assert.match(source, /if \(!ambiguous && providerResult\.ambiguous\) ambiguous = true/)
})

test('timeouts and dropped connections are ambiguous; provider answers are not', () => {
  for (const e of [new Error('socket hang up'), new Error('fetch failed'), Object.assign(new Error('x'), { name: 'AbortError' }), new Error('ETIMEDOUT')]) {
    assert.equal(isAmbiguousProviderError(e), true, String(e))
  }
  for (const e of [new Error('Sender not verified'), new Error('Invalid recipient'), 'Resend error 400']) {
    assert.equal(isAmbiguousProviderError(e), false, String(e))
  }
})

// ── lead picker ─────────────────────────────────────────────────────────────

test('the follow-up form searches leads as you type instead of preloading 100', () => {
  const page = fs.readFileSync(path.join(ROOT, 'components', 'followups', 'MyTasksPanel.tsx'), 'utf8')
  assert.match(page, /<LeadSearchPicker\s+id="followup-lead"/)
  assert.ok(!/limit: 100/.test(page) && !/<select\s+id="followup-lead"/.test(page), 'the preloaded dropdown is still there')

  const picker = fs.readFileSync(path.join(ROOT, 'components', 'leads', 'LeadSearchPicker.tsx'), 'utf8')
  assert.match(picker, /LEAD_SEARCH_DEBOUNCE_MS = 300/)
  assert.match(picker, /listLeads\(\{ search: debounced \|\| undefined, limit: RESULT_LIMIT \}\)/)
  assert.match(picker, /role="combobox"/)
  // Each row shows name, email and company.
  assert.match(picker, /\{leadDisplayName\(lead\)\}/)
  assert.match(picker, /\{lead\.email\}/)
  assert.match(picker, /lead\.company \? ` · \$\{lead\.company\}` : ''/)
})

test('the leads API search the picker uses is the existing ?q= parameter', () => {
  const client = fs.readFileSync(path.join(ROOT, 'lib', 'client', 'leads.ts'), 'utf8')
  assert.match(client, /if \(params\?\.search\) url\.searchParams\.set\('q', params\.search\)/)
  assert.match(fs.readFileSync(path.join(ROOT, 'app', 'api', 'leads', 'route.ts'), 'utf8'), /searchParams\.get\('q'\)/)
})

// ── template fallbacks ──────────────────────────────────────────────────────

const lead = (o: Partial<{ firstName: string; lastName: string; email: string; company: string }> = {}) => ({
  firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.invalid', company: 'Engines', phone: null, linkedinUrl: null, ...o,
})

test('a lead with a name renders normally', () => {
  const out = renderEmailTemplate({ subject: 'For {{fullName}}', body: 'Hi {{firstName}} at {{company}}' }, lead())
  assert.deepEqual(out, { subject: 'For Ada Lovelace', body: 'Hi Ada at Engines' })
})

test('missing name fields fall back to "there"', () => {
  assert.equal(NAME_FALLBACK, 'there')
  const noName = lead({ firstName: '', lastName: '' })
  assert.equal(renderTemplate('Hi {{firstName}},', buildLeadVariables(noName)), 'Hi there,')
  assert.equal(renderTemplate('Dear {{fullName}}', buildLeadVariables(noName)), 'Dear there')
  // Whitespace-only is empty too.
  assert.equal(renderTemplate('Hi {{firstName}}', buildLeadVariables(lead({ firstName: '   ', lastName: '' }))), 'Hi there')
})

test('a lead with only a last name keeps it in fullName, but firstName falls back', () => {
  const vars = buildLeadVariables(lead({ firstName: '', lastName: 'Lovelace' }))
  assert.equal(vars.firstName, 'there')
  assert.equal(vars.fullName, 'Lovelace')
})

test('other variables render empty, never "there"', () => {
  const blank = lead({ firstName: '', lastName: '', company: '', email: '' })
  const out = renderTemplate('[{{company}}][{{email}}][{{lastName}}][{{phone}}][{{unknownVar}}]', buildLeadVariables(blank))
  assert.equal(out, '[][][][][]')
})
