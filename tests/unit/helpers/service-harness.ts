/**
 * Loads a real service module with its I/O replaced.
 *
 * The services import `@/lib/db/client` and the email provider directly. Rather
 * than refactoring every one of them to take an injected client — which would
 * change production code purely for testability — the module registry is
 * primed with fakes before the service is first required.
 *
 * The result is that the tests run the *actual* production functions, with the
 * database and provider swapped out.
 */
import path from 'node:path'
import { createFakePrisma, type FakePrisma } from './fake-prisma'

const BUILD_ROOT = path.resolve(__dirname, '..', '..', '..')

function resolveBuilt(relative: string): string {
  // Tests run from .test-build, so service paths resolve alongside them.
  return require.resolve(path.join(BUILD_ROOT, relative))
}

export interface ProviderCall {
  to: string
  from: string
  subject: string
  idempotencyKey?: string
  replyTo?: string
  html?: string
  /** The plain-text alternative, recorded so tests can assert on both parts. */
  text?: string
  /** Header-only; the adapters turn it into the List-Unsubscribe pair. */
  unsubscribeToken?: string
}

export interface FakeProvider {
  calls: ProviderCall[]
  /** What the next provider call should do. */
  behaviour: 'accept' | 'reject' | 'timeout' | 'daily-limit' | 'disconnected'
  onRefresh?: () => void
  providerMessageId: string
}

/** A received message as Resend's Received Emails API would return it. */
export interface FakeReceivedEmail {
  headers: Record<string, string>
  text: string | null
  html: string | null
}

export interface FakeReceiving {
  /** Every `email_id` fetched, in order. */
  calls: string[]
  /** Messages by `email_id`. An id not listed fails with `failure`. */
  messages: Record<string, FakeReceivedEmail>
  failure: 'not-configured' | 'restricted-key' | 'not-found' | 'http-error' | 'network-error'
}

export interface Harness {
  prisma: FakePrisma
  provider: FakeProvider
  /** Stands in for Resend's Received Emails API; never touches the network. */
  receiving: FakeReceiving
  /** Requires a service module with the fakes already installed. */
  load: <T = Record<string, unknown>>(relative: string) => T
}

/**
 * Installs fakes and returns a harness.
 *
 * Call at the start of each test: the module cache is cleared so services pick
 * up the new fakes rather than a previous test's state.
 */
export function createHarness(): Harness {
  const prisma = createFakePrisma()
  const provider: FakeProvider = {
    calls: [],
    behaviour: 'accept',
    providerMessageId: 'provider-msg-1',
  }

  // Drop anything previously loaded so each test gets clean module state.
  for (const key of Object.keys(require.cache)) {
    if (key.includes('.test-build') && !key.includes('helpers')) {
      delete require.cache[key]
    }
  }

  const clientPath = resolveBuilt('lib/db/client.js')
  require.cache[clientPath] = {
    id: clientPath,
    filename: clientPath,
    loaded: true,
    exports: { prisma },
  } as unknown as NodeJS.Module

  const sendEmailPath = resolveBuilt('lib/email/sendEmail.js')
  require.cache[sendEmailPath] = {
    id: sendEmailPath,
    filename: sendEmailPath,
    loaded: true,
    exports: {
      sendEmail: async (input: ProviderCall & { beforeSend?: () => Promise<boolean> }) => {
        if (provider.onRefresh) {
          provider.onRefresh()
          if (!await input.beforeSend?.()) return { success: false, provider: 'gmail', reason: 'SEND_STOPPED' }
        }
        provider.calls.push({
          to: input.to,
          from: input.from,
          subject: input.subject,
          idempotencyKey: input.idempotencyKey,
          replyTo: input.replyTo,
          html: input.html,
          text: input.text,
          unsubscribeToken: input.unsubscribeToken,
        })
        if (provider.behaviour === 'timeout') {
          // Models the genuinely ambiguous case: the provider may or may not
          // have accepted the message before the socket died.
          throw new Error('ETIMEDOUT: socket hang up')
        }
        if (provider.behaviour === 'daily-limit' || provider.behaviour === 'disconnected') {
          return { success: false, provider: 'gmail', reason: provider.behaviour === 'daily-limit'
            ? 'GMAIL_DAILY_LIMIT' : 'GMAIL_DISCONNECTED' }
        }
        if (provider.behaviour === 'reject') {
          return { success: false, error: 'Invalid recipient', provider: 'gmail' }
        }
        return {
          success: true,
          provider: 'gmail',
          providerMessageId: provider.providerMessageId,
        }
      },
    },
  } as unknown as NodeJS.Module

  // Received-mail reads. Defaults to "not configured", which is what a unit
  // test environment genuinely is, so no test can reach Resend by accident.
  const receiving: FakeReceiving = { calls: [], messages: {}, failure: 'not-configured' }
  const receivingPath = resolveBuilt('lib/email/inbound/resendReceiving.js')
  require.cache[receivingPath] = {
    id: receivingPath,
    filename: receivingPath,
    loaded: true,
    exports: {
      RECEIVING_KEY_VAR: 'RESEND_INBOUND_API_KEY',
      receivingApiKey: () => undefined,
      fetchReceivedEmail: async (emailId: string) => {
        receiving.calls.push(emailId)
        const message = receiving.messages[emailId]
        if (!message) return { ok: false, reason: receiving.failure }
        const headers: Record<string, string> = {}
        for (const [k, v] of Object.entries(message.headers)) headers[k.toLowerCase()] = v
        return { ok: true, headers, text: message.text, html: message.html }
      },
    },
  } as unknown as NodeJS.Module

  // Delivery is gated by the Phase 0 control; tests enable it explicitly so the
  // pipeline under test actually runs.
  process.env['EMAIL_DELIVERY_ENABLED'] = 'true'

  // lib/auth/jwt reads its secrets at import time. These are fabricated,
  // test-only values — never a real secret, and never read from an env file.
  process.env['JWT_ACCESS_SECRET'] ??= 'test-only-access-secret-not-a-real-key'
  process.env['JWT_REFRESH_SECRET'] ??= 'test-only-refresh-secret-not-a-real-key'

  return {
    prisma,
    provider,
    receiving,
    load: <T = Record<string, unknown>>(relative: string): T =>
      require(resolveBuilt(relative)) as T,
  }
}

/** Minimal workspace + user + sender + lead, wired together consistently. */
export async function seedBasics(prisma: FakePrisma, overrides: { timezone?: string } = {}) {
  await prisma.workspace.create({
    data: {
      id: 'ws1',
      name: 'Workspace One',
      timezone: overrides.timezone ?? 'UTC',
      emailProvider: 'auto',
    },
  })
  await prisma.user.create({
    data: {
      id: 'owner1',
      name: 'Olive Owner',
      email: 'olive@example.com',
      role: 'USER',
      workspaceId: 'ws1',
      defaultSenderAccountId: 'snd1',
    },
  })
  await prisma.user.create({
    data: {
      id: 'admin1',
      name: 'Ada Admin',
      email: 'ada@example.com',
      role: 'ADMIN',
      workspaceId: 'ws1',
      defaultSenderAccountId: 'snd2',
    },
  })
  await prisma.brand.create({ data: { id: 'brand1', workspaceId: 'ws1', name: 'Tetragenuis', slug: 'tetragenuis' } })
  await prisma.brandMembership.create({ data: { workspaceId: 'ws1', userId: 'owner1', brandId: 'brand1' } })
  await prisma.senderAccount.create({
    data: {
      id: 'snd1',
      brandId: 'brand1',
      name: 'Owner Sender',
      email: 'owner-sender@example.com',
      ownerId: 'owner1',
      mailboxConnection: { ownerId: 'owner1', status: 'CONNECTED' },
      workspaceId: 'ws1',
      isActive: true,
      dailySent: 0,
      dailyLimit: 200,
    },
  })
  await prisma.senderAccount.create({
    data: {
      id: 'snd2',
      brandId: 'brand1',
      name: 'Admin Sender',
      email: 'admin-sender@example.com',
      ownerId: 'admin1',
      mailboxConnection: { ownerId: 'admin1', status: 'CONNECTED' },
      workspaceId: 'ws1',
      isActive: true,
      dailySent: 0,
      dailyLimit: 200,
    },
  })
  await prisma.lead.create({
    data: {
      id: 'lead1',
      brandId: 'brand1',
      firstName: 'Lea',
      lastName: 'Dee',
      email: 'lea.dee@example.com',
      normalizedEmail: 'lea.dee@example.com',
      company: 'Dee Ltd',
      ownerId: 'owner1',
      workspaceId: 'ws1',
      unsubscribed: false,
      emailStatus: 'ok',
      stage: 'NEW',
    },
  })
}
