/**
 * Provider failover, the searchable lead picker, and template name fallbacks.
 *
 * Failover runs the real `sendEmail` with the two provider adapters, recipient
 * validation (a DNS lookup) and the database replaced — so the routing logic
 * under test is exactly what production runs.
 */
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createHarness, type Harness } from './helpers/service-harness'
import { buildLeadVariables, NAME_FALLBACK, renderTemplate } from '@/lib/email/renderer'
import { renderEmailTemplate } from '@/lib/email/renderTemplate'
import { isAmbiguousProviderError } from '@/lib/email/providerAmbiguity'

const ROOT = path.resolve(__dirname, '..', '..', '..')
const BUILD = path.resolve(__dirname, '..', '..')
const env = process.env as Record<string, string | undefined>

// ── failover ────────────────────────────────────────────────────────────────

type Outcome = { success: boolean; providerMessageId?: string; error?: string; ambiguous?: boolean }
interface Rig {
  h: Harness
  calls: string[]
  brevo: Outcome
  resend: Outcome
  send: typeof import('@/lib/email/sendEmail')['sendEmail']
  mod: typeof import('@/lib/email/sendEmail')
}

function stub(rel: string, exports: object) {
  const file = path.join(BUILD, rel)
  require.cache[file] = { id: file, filename: file, loaded: true, exports } as NodeJS.Module
}

function rig(): Rig {
  const h = createHarness()
  const calls: string[] = []
  const state = { brevo: { success: true, providerMessageId: 'b-1' } as Outcome, resend: { success: true, providerMessageId: 'r-1' } as Outcome }
  stub('lib/email/providers/brevo.js', { sendViaBrevo: async () => { calls.push('brevo'); return state.brevo } })
  stub('lib/email/providers/resend.js', { sendViaResend: async () => { calls.push('resend'); return state.resend } })
  stub('lib/email/validateEmail.js', { validateEmail: async () => ({ valid: true }) })
  // The harness replaces sendEmail with a fake; this suite needs the real one.
  delete require.cache[path.join(BUILD, 'lib/email/sendEmail.js')]
  const mod = h.load<typeof import('@/lib/email/sendEmail')>('lib/email/sendEmail.js')
  return {
    h, calls, mod, send: mod.sendEmail,
    get brevo() { return state.brevo }, set brevo(v) { state.brevo = v },
    get resend() { return state.resend }, set resend(v) { state.resend = v },
  }
}

const message = { to: 'lead@example.invalid', from: 'Me <me@example.invalid>', subject: 's', html: '<p>h</p>', text: 't', workspaceId: 'ws1' }
const today = () => new Date().toISOString().slice(0, 10)
const month = () => new Date().toISOString().slice(0, 7)
const usage = (h: Harness, provider: string, periodKey: string) =>
  (h.prisma.emailUsage.rows.find((r) => r['provider'] === provider && r['periodKey'] === periodKey)?.['count'] as number | undefined) ?? 0

beforeEach(() => {
  env.EMAIL_DELIVERY_ENABLED = 'true'
  env.BREVO_API_KEY = 'brevo-test-key-not-real'
  env.RESEND_API_KEY = 're_test_key_not_real'
  delete env.BREVO_DAILY_LIMIT
  delete env.RESEND_DAILY_LIMIT
  delete env.RESEND_MONTHLY_LIMIT
})

test('auto: Brevo is tried first, and usage is counted on success', async () => {
  const r = rig()
  const out = await r.send(message)
  assert.deepEqual(r.calls, ['brevo'])
  assert.equal(out.success, true)
  assert.equal(out.provider, 'brevo')
  assert.equal(usage(r.h, 'brevo', today()), 1)
})

test('auto: a definite Brevo rejection fails over to Resend', async () => {
  const r = rig()
  r.brevo = { success: false, error: 'Sender not verified' }
  const out = await r.send(message)
  assert.deepEqual(r.calls, ['brevo', 'resend'])
  assert.equal(out.provider, 'resend')
  assert.equal(usage(r.h, 'resend', today()), 1)
  assert.equal(usage(r.h, 'resend', month()), 1)
  assert.equal(usage(r.h, 'brevo', today()), 0, 'a rejected send must not count')
})

test('auto: Brevo at its daily limit is skipped before any attempt', async () => {
  const r = rig()
  env.BREVO_DAILY_LIMIT = '2'
  r.h.prisma.emailUsage.rows.push({ id: 'u1', workspaceId: null, provider: 'brevo', periodKey: today(), count: 2 })
  const out = await r.send(message)
  assert.deepEqual(r.calls, ['resend'], 'Brevo must not be called once its limit is reached')
  assert.equal(out.provider, 'resend')
})

test('the default limits are 300 for Brevo and 100 per day for Resend', async () => {
  const r = rig()
  assert.equal(r.mod.brevoDailyLimit(), 300)
  assert.equal(r.mod.resendDailyLimit(), 100)
  assert.equal(r.mod.resendMonthlyLimit(), 3000)
  env.RESEND_DAILY_LIMIT = 'nonsense'
  assert.equal(r.mod.resendDailyLimit(), 100, 'an unparseable limit falls back to the default')
})

test('Resend at its daily limit is not used even when it is the fallback', async () => {
  const r = rig()
  r.h.prisma.emailUsage.rows.push(
    { id: 'u1', workspaceId: null, provider: 'brevo', periodKey: today(), count: 300 },
    { id: 'u2', workspaceId: null, provider: 'resend', periodKey: today(), count: 100 },
  )
  const out = await r.send(message)
  assert.deepEqual(r.calls, [])
  assert.equal(out.success, false)
  assert.equal(out.reason, 'quota_exhausted')
  assert.match(out.error!, /Brevo daily limit reached \(300\/300\).*Resend daily limit reached \(100\/100\)/)
})

test('both providers rejecting reports both errors and no success', async () => {
  const r = rig()
  r.brevo = { success: false, error: 'bad sender' }
  r.resend = { success: false, error: 'domain not verified' }
  const out = await r.send(message)
  assert.deepEqual(r.calls, ['brevo', 'resend'])
  assert.equal(out.success, false)
  assert.equal(out.ambiguous, undefined)
  assert.match(out.error!, /Brevo: bad sender \| Resend: domain not verified/)
})

test('an ambiguous Brevo failure never fails over — the email may already be delivered', async () => {
  const r = rig()
  r.brevo = { success: false, error: 'socket hang up', ambiguous: true }
  const out = await r.send(message)
  assert.deepEqual(r.calls, ['brevo'], 'sending through Resend here could deliver the same email twice')
  assert.equal(out.success, false)
  assert.equal(out.ambiguous, true)
  assert.equal(out.provider, 'brevo')
})

test('a forced provider is used alone, but its limit is still enforced', async () => {
  const r = rig()
  r.brevo = { success: false, error: 'rejected' }
  const out = await r.send({ ...message, forceProvider: 'brevo' })
  assert.deepEqual(r.calls, ['brevo'], 'a forced provider must not fall back')
  assert.equal(out.success, false)

  const r2 = rig()
  r2.h.prisma.emailUsage.rows.push({ id: 'u1', workspaceId: null, provider: 'brevo', periodKey: today(), count: 300 })
  const out2 = await r2.send({ ...message, forceProvider: 'brevo' })
  assert.deepEqual(r2.calls, [], 'a forced provider at its limit must not be called')
  assert.equal(out2.reason, 'quota_exhausted')
})

test('a provider without an API key is skipped', async () => {
  const r = rig()
  delete env.BREVO_API_KEY
  const out = await r.send(message)
  assert.deepEqual(r.calls, ['resend'])
  assert.equal(out.provider, 'resend')
})

test('account email sent through Resend counts against Resend’s allowance', () => {
  const source = fs.readFileSync(path.join(ROOT, 'lib', 'email', 'transactional.ts'), 'utf8')
  assert.ok(!/await getResend\(\)\.emails\.send\(/.test(source.replace(/async function sendAndCount[\s\S]*?\n\}/, '')),
    'an account email bypasses the usage counter')
  assert.match(source, /await recordProviderUsage\('resend'\)/)
})

test('dispatch treats an ambiguous provider result as uncertain, not failed', () => {
  const source = fs.readFileSync(path.join(ROOT, 'lib', 'server', 'dispatch.ts'), 'utf8')
  assert.match(source, /if \(!ambiguous && providerResult\.ambiguous\) ambiguous = true/)
})

test('timeouts and dropped connections are ambiguous; provider answers are not', () => {
  for (const e of [new Error('socket hang up'), new Error('fetch failed'), Object.assign(new Error('x'), { name: 'AbortError' }), new Error('ETIMEDOUT')]) {
    assert.equal(isAmbiguousProviderError(e), true, String(e))
  }
  for (const e of [new Error('Sender not verified'), new Error('Invalid recipient'), 'Brevo error 400']) {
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
