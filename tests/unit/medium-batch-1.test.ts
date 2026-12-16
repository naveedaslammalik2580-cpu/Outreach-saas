import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { hashAuthToken } from '@/lib/auth/tokenHash'

const read = (p: string) => readFileSync(p, 'utf8')

test('hashAuthToken is deterministic sha256 hex, never the token', () => {
  const h = hashAuthToken('secret-token')
  assert.match(h, /^[0-9a-f]{64}$/)
  assert.notEqual(h, 'secret-token')
  assert.equal(h, hashAuthToken('secret-token'))
})

test('#16 non-connected Gmail fails closed, lookup error too', () => {
  const s = read('lib/email/sendEmail.ts')
  assert.match(s, /gmail_not_connected/)
  assert.match(s, /gmail_connection_check_failed/)
  assert.doesNotMatch(s, /mailboxConnection\.findFirst\([\s\S]{0,200}\.catch\(\(\) => null\)/)
})

test('#44 GET unsubscribe only confirms; POST performs', () => {
  const s = read('app/api/unsubscribe/route.ts')
  const get = s.slice(s.indexOf('export async function GET'), s.indexOf('export async function POST'))
  assert.doesNotMatch(get, /unsubscribeLead\(/)
  assert.match(get, /confirm=/)
  assert.match(s, /browserConfirm/)
})

test('#36 approval blocks cross-batch overlap', () => {
  const s = read('lib/server/batches.ts')
  assert.match(s, /already in the active batch/)
  assert.match(s, /leadEmail: \{/)
})

test('#2 workspace PATCH admin-only, member GET hides users', () => {
  const s = read('app/api/workspace/route.ts')
  assert.match(s, /requireAdmin/)
  assert.match(s, /users: _users/)
})

test('#3 forgot-password identical body, no resetUrl key', () => {
  const s = read('app/api/auth/forgot-password/route.ts')
  assert.doesNotMatch(s, /resetUrl: null/)
  assert.equal(s.match(/If that email is registered/g)?.length, 2)
})

test('#4 tokens stored hashed at every site', () => {
  for (const p of [
    'app/api/auth/forgot-password/route.ts',
    'app/api/auth/reset-password/route.ts',
    'app/api/auth/verify-email/route.ts',
    'app/api/auth/register/route.ts',
    'app/api/auth/refresh/route.ts',
    'lib/auth/session.ts',
    'lib/db/registration.ts',
    'lib/db/invites.ts',
  ]) assert.match(read(p), /hashAuthToken\(/, p)
})
