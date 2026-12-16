import test from 'node:test'
import assert from 'node:assert/strict'
import { createHarness, seedBasics } from './helpers/service-harness'

async function setup() {
  const h = createHarness()
  await seedBasics(h.prisma)
  const invites = h.load<typeof import('@/lib/db/invites')>('lib/db/invites.js')
  return { h, invites }
}

const inviteInput = {
  adminId: 'admin1',
  workspaceId: 'ws1',
  email: 'New.Person@Example.com ',
  role: 'USER' as const,
  brandIds: ['brand1'],
}

function acceptInput(token: string, overrides: Record<string, unknown> = {}) {
  return {
    token,
    name: 'New Person',
    passwordHash: 'fabricated-test-hash',
    userId: 'invited-user-1',
    refreshToken: 'fabricated-refresh-token',
    refreshTokenExpiry: new Date(Date.now() + 60_000),
    ...overrides,
  }
}

test('invite stores only the token hash, normalized email, and a 7-day expiry', async () => {
  const { h, invites } = await setup()
  const before = Date.now()
  const { invite, token, resent } = await invites.createOrRotateInvite(inviteInput)

  assert.equal(resent, false)
  assert.equal(invite.email, 'new.person@example.com')
  const row = h.prisma.workspaceInvite.rows[0]
  assert.equal(row?.tokenHash, invites.hashInviteToken(token))
  assert.ok(!JSON.stringify(row).includes(token), 'raw token must not be stored')
  const ttlMs = new Date(invite.expiresAt).getTime() - before
  assert.ok(ttlMs > 6.9 * 24 * 3600_000 && ttlMs <= 7 * 24 * 3600_000 + 60_000)
  // The safe invite shape never carries the hash either.
  assert.ok(!('tokenHash' in invite))
})

test('only an admin of the workspace can invite', async () => {
  const { invites } = await setup()
  await assert.rejects(
    invites.createOrRotateInvite({ ...inviteInput, adminId: 'owner1' }),
    /Administrator access required/,
  )
  await assert.rejects(
    invites.createOrRotateInvite({ ...inviteInput, workspaceId: 'ws2' }),
    /Administrator access required/,
  )
})

test('inviting an already-registered email is refused clearly', async () => {
  const { invites } = await setup()
  await assert.rejects(
    invites.createOrRotateInvite({ ...inviteInput, email: 'ada@example.com' }),
    /already exists/,
  )
})

test('re-inviting the same address rotates the token and kills the old link', async () => {
  const { h, invites } = await setup()
  const first = await invites.createOrRotateInvite(inviteInput)
  const second = await invites.createOrRotateInvite({ ...inviteInput, role: 'ADMIN' as const, brandIds: [] })

  assert.equal(second.resent, true)
  assert.equal(second.invite.id, first.invite.id)
  assert.notEqual(second.token, first.token)
  assert.equal(h.prisma.workspaceInvite.rows.length, 1)
  assert.equal(await invites.previewInvite(first.token), null)
  const preview = await invites.previewInvite(second.token)
  assert.equal(preview?.email, 'new.person@example.com')
  assert.equal(preview?.role, 'ADMIN')
  assert.equal(preview?.workspaceName, 'Workspace One')
})

test('accept creates the account with role, brands, verified email and session', async () => {
  const { h, invites } = await setup()
  const { token } = await invites.createOrRotateInvite(inviteInput)
  const { user, workspaceName } = await invites.acceptInvite(acceptInput(token))

  assert.equal(workspaceName, 'Workspace One')
  assert.equal(user.email, 'new.person@example.com')
  assert.equal(user.role, 'USER')
  assert.equal(user.workspaceId, 'ws1')
  assert.equal(user.emailVerified, true)
  assert.equal(
    h.prisma.brandMembership.rows.filter((r) => r.userId === user.id && r.brandId === 'brand1').length,
    1,
  )
  assert.equal(h.prisma.refreshToken.rows.filter((r) => r.userId === user.id).length, 1)
  assert.ok(h.prisma.workspaceInvite.rows[0]?.acceptedAt)
})

test('an invite token is single-use', async () => {
  const { invites } = await setup()
  const { token } = await invites.createOrRotateInvite(inviteInput)
  await invites.acceptInvite(acceptInput(token))
  await assert.rejects(
    invites.acceptInvite(acceptInput(token, { userId: 'invited-user-2', refreshToken: 'other' })),
    /invalid or has expired/,
  )
})

test('expired and revoked invites cannot be previewed or accepted', async () => {
  const { h, invites } = await setup()
  const expired = await invites.createOrRotateInvite(inviteInput)
  await h.prisma.workspaceInvite.update({
    where: { id: expired.invite.id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  })
  assert.equal(await invites.previewInvite(expired.token), null)
  await assert.rejects(invites.acceptInvite(acceptInput(expired.token)), /invalid or has expired/)

  const revoked = await invites.createOrRotateInvite({
    ...inviteInput,
    email: 'second@example.com',
  })
  await invites.revokeInvite({ adminId: 'admin1', workspaceId: 'ws1', inviteId: revoked.invite.id })
  assert.equal(await invites.previewInvite(revoked.token), null)
  await assert.rejects(invites.acceptInvite(acceptInput(revoked.token)), /invalid or has expired/)
  assert.deepEqual(await invites.listPendingInvites('ws1'), [
    // The expired one stays listed until resent or revoked; the revoked one is gone.
    await invites.listPendingInvites('ws1').then((rows) => rows[0]),
  ])
})

test('resend rotates the token; the old link dies', async () => {
  const { invites } = await setup()
  const { invite, token } = await invites.createOrRotateInvite(inviteInput)
  const resent = await invites.resendInvite({
    adminId: 'admin1',
    workspaceId: 'ws1',
    inviteId: invite.id,
  })
  assert.notEqual(resent.token, token)
  assert.equal(await invites.previewInvite(token), null)
  assert.ok(await invites.previewInvite(resent.token))
})

test('acceptance is refused if the address registered after the invite', async () => {
  const { h, invites } = await setup()
  const { token } = await invites.createOrRotateInvite(inviteInput)
  await h.prisma.user.create({
    data: {
      id: 'squatter',
      name: 'Squatter',
      email: 'new.person@example.com',
      role: 'USER',
      workspaceId: 'ws1',
    },
  })
  await assert.rejects(invites.acceptInvite(acceptInput(token)), /already exists/)
  // The invite is not consumed and the existing account is untouched.
  assert.equal(h.prisma.workspaceInvite.rows[0]?.acceptedAt, null)
  assert.equal(h.prisma.user.rows.filter((r) => r.email === 'new.person@example.com').length, 1)
})

test('brands archived after the invite are dropped; none left refuses acceptance', async () => {
  const { h, invites } = await setup()
  const { token } = await invites.createOrRotateInvite(inviteInput)
  await h.prisma.brand.update({ where: { id: 'brand1' }, data: { status: 'ARCHIVED' } })
  await assert.rejects(invites.acceptInvite(acceptInput(token)), /no longer available/)
  assert.equal(h.prisma.workspaceInvite.rows[0]?.acceptedAt, null)
})

test('accepting revokes other pending invites for the same address', async () => {
  const { h, invites } = await setup()
  await h.prisma.workspace.create({ data: { id: 'ws2', name: 'Workspace Two' } })
  await h.prisma.user.create({
    data: { id: 'admin2', name: 'Other Admin', email: 'other-admin@example.com', role: 'ADMIN', workspaceId: 'ws2' },
  })
  await h.prisma.brand.create({ data: { id: 'brand-ws2', workspaceId: 'ws2', name: 'Other Brand', slug: 'other-brand' } })

  const mine = await invites.createOrRotateInvite(inviteInput)
  const theirs = await invites.createOrRotateInvite({
    adminId: 'admin2',
    workspaceId: 'ws2',
    email: 'new.person@example.com',
    role: 'USER' as const,
    brandIds: ['brand-ws2'],
  })

  await invites.acceptInvite(acceptInput(mine.token))
  assert.equal(await invites.previewInvite(theirs.token), null)
})

test('invite API responses never carry the token or link', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const root = path.resolve(__dirname, '..', '..', '..')
  for (const rel of [
    'app/api/workspace/invites/route.ts',
    'app/api/workspace/invites/[id]/resend/route.ts',
  ]) {
    // Source lives beside the compiled tests in the repo root.
    const source = fs.readFileSync(path.join(root, rel), 'utf8')
    assert.ok(!/successResponse\([^)]*token/.test(source), `${rel} must not return the token`)
    assert.ok(!source.includes('accept-invite?token='), `${rel} must not build the invite link`)
  }
})
