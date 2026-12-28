/**
 * The one path every outbound outreach message travels.
 *
 * Batch sequences, one-off manual messages and retries all call
 * `dispatchOutreach`. There is no second route to the provider, so eligibility,
 * suppression, quota and attribution cannot be bypassed by using a different
 * endpoint.
 *
 * Ordering matters and is deliberate:
 *
 *   1. eligibility + suppression   (cheap refusals, no side effects)
 *   2. render subject/body         (a render failure must not leak capacity)
 *   3. reserve capacity            (atomic counters, before any provider call)
 *   4. claim the send              (EmailLog row, unique idempotency key)
 *   5. call the provider           (no transaction held open)
 *   6. finalise the claim          (ACCEPTED / FAILED / UNCERTAIN) and settle
 *                                   the capacity reservation
 *
 * The claim in step 4 is what makes the idempotency key mean something under
 * concurrency. The row is created *before* the provider is touched, in the
 * claimed state (`status: SCHEDULED`, `outcome: UNCERTAIN`), so of two
 * concurrent calls with the same key exactly one creates it and sends; the
 * other gets the unique-key violation, releases its capacity reservation and
 * returns the existing row's outcome without sending. A crash after the
 * provider accepted but before finalisation leaves that claimed/uncertain
 * row behind, and a retry returns UNCERTAIN rather than blindly duplicating
 * the message. No new column or status was needed: SCHEDULED + UNCERTAIN is
 * the claimed state, and finalisation is a conditional update out of it.
 *
 * An ambiguous provider outcome — a timeout after the message may already have
 * been accepted — is recorded as UNCERTAIN and the reservation is *kept*. Such
 * a message is never blindly resent; it must be reconciled against the provider
 * first. See `reconcileUncertain` below.
 */
import crypto from 'crypto'
import { nextWindow, type SendWindow } from '@/lib/time/sendWindow'
import { EmailSource, SendOutcome, type Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/client'
import { sendEmail as dispatchToProvider } from '@/lib/email/sendEmail'
import type { Provider } from '@/lib/email/sendEmail'
import { renderTemplate, renderSubjectTemplate, buildLeadVariables } from '@/lib/email/renderer'
import { normalizeProviderMessageId, generateRfcMessageId } from '@/lib/email/messageId'
import { captureServerError } from '@/lib/observability/capture'
import { generateReplyToken, inboundReplyAddressForToken } from '@/lib/email/replyAddress'
import { openPixelHtml } from '@/lib/email/openTracking'
import { rewriteLinksForClickTracking } from '@/lib/email/clickTracking'
import { formatFromHeader } from '@/lib/email/fromAddress'
import { appBaseUrl } from '@/lib/config/appUrl'
import { leadDisplayName } from '@/lib/names/leadName'
import { notifyUser, notifyOwnerAndAdmins } from './notifications'
import {
  EMAIL_DELIVERY_DISABLED_MESSAGE,
  isEmailDeliveryEnabled,
} from '@/lib/safety/controls'
import { checkLeadSendable, checkSenderEligibility } from './senderPolicy'
import { principalBrandAccessWithin } from './brandAccess'
import { resolveSignatureForSend } from './signatureResolution'
import { renderSignatureHtml, renderSignatureText, type SignatureForRender } from '@/lib/email/signatureRenderer'
import { simplifyEmailHtml, htmlToPlainText } from '@/lib/email/bodyHtml'
import {
  commitDispatchCapacity,
  effectiveSenderDailyLimit,
  releaseDispatchCapacity,
  reserveDispatchCapacity,
  workspaceDay,
  type DispatchQuota,
} from './quota'
import { isAmbiguousProviderError } from '@/lib/email/providerAmbiguity'

export interface DispatchInput {
  workspaceId: string
  /**
   * The brand this message is sent as.
   *
   * Re-validated here against the lead and the sender rather than trusted from
   * the caller: a work item may have been queued before a brand changed, and
   * the message that actually goes out must carry the identity that was
   * approved for it.
   */
  brandId: string
  /** The member whose outreach this is. Quota and sender eligibility use this. */
  ownerId: string
  /** Set when an admin sends on the owner's behalf. Never replaces ownerId. */
  actingUserId?: string | null
  leadId: string
  senderAccountId: string
  subject: string
  body: string
  source: EmailSource
  batchId?: string | null
  batchStepNumber?: number | null
  inReplyToEmailLogId?: string | null
  /**
   * Stable across retries of the same logical send. Two calls with the same key
   * produce one message; the second returns the original result.
   */
  idempotencyKey: string
  /**
   * Manual sends only: the user explicitly confirmed sending a message
   * identical to a recent one to the same lead. Without it, a suspicious
   * identical repeat is refused with DUPLICATE_CONFIRMATION_REQUIRED
   * instead of silently delivering a second copy after a refresh, a
   * reopened compose dialog, or a lost response.
   */
  confirmDuplicate?: boolean
  workerClaim?: { id: string; workerId: string; approvalVersion: number | null; sendWindow: SendWindow | null; approvedAddress: string | null }
}

export interface DispatchResult {
  ok: boolean
  outcome: SendOutcome
  emailLogId?: string
  providerMessageId?: string
  provider?: Provider
  /** Machine-readable refusal, for callers that must react (e.g. pause a batch). */
  reason?: string
  /** Provider-supplied minimum wait before retrying, when it gave one. */
  retryAfterMs?: number
  /** Human-readable detail. Classify on `reason`, never on this prose. */
  error?: string
}

/** Sends one message, or explains precisely why it did not. */
export async function dispatchOutreach(input: DispatchInput): Promise<DispatchResult> {
  if (!isEmailDeliveryEnabled()) {
    return {
      ok: false,
      outcome: SendOutcome.FAILED,
      reason: 'DELIVERY_DISABLED',
      error: EMAIL_DELIVERY_DISABLED_MESSAGE,
    }
  }

  if (input.source === EmailSource.CAMPAIGN || ('campaignId' in input && input.campaignId)) {
    return { ok: false, outcome: SendOutcome.FAILED, reason: 'CAMPAIGN_RETIRED', error: 'Use Batches in Outreach.' }
  }
  const brandAllowed = await prisma.$transaction(async (tx) => {
    if (!await principalBrandAccessWithin(tx, input.ownerId, input.workspaceId, input.brandId)) return false
    if (input.actingUserId) {
      const admin = await tx.user.findFirst({ where: { id: input.actingUserId, workspaceId: input.workspaceId, role: 'ADMIN' } })
      if (!admin) return false
    }
    const lead = await tx.lead.findFirst({ where: {
      id: input.leadId, workspaceId: input.workspaceId, brandId: input.brandId, ownerId: input.ownerId,
    } })
    if (!lead) return false
    if (input.batchId) {
      const batch = await tx.outreachBatch.findFirst({
        where: { id: input.batchId, workspaceId: input.workspaceId, brandId: input.brandId, ownerId: input.ownerId },
        select: { approvedById: true },
      })
      if (!batch || batch.approvedById !== input.ownerId) return false
    }
    if (input.inReplyToEmailLogId && !await tx.emailLog.findFirst({ where: {
      id: input.inReplyToEmailLogId, workspaceId: input.workspaceId, brandId: input.brandId, leadId: input.leadId,
    } })) return false
    return true
  })
  if (!brandAllowed) return { ok: false, outcome: SendOutcome.FAILED, reason: 'BRAND_ACCESS_DENIED' }

  // Replaying the same logical send returns the original result rather than
  // producing a second message. This read is only the fast path — the atomic
  // claim below is what actually decides between concurrent callers, because
  // two of them can both pass this check.
  const existing = await findExistingLog(input)
  // Manual replays are settled after rendering, below, so the stored
  // message can be compared with what this request would send: reusing a
  // nonce with different content must be rejected, not silently answered
  // with the first message's result.
  if (existing && input.source !== EmailSource.MANUAL) return existingResult(existing)

  const workspace = await prisma.workspace.findUnique({
    where: { id: input.workspaceId },
    select: { timezone: true },
  })
  if (!workspace) {
    return { ok: false, outcome: SendOutcome.FAILED, reason: 'WORKSPACE_NOT_FOUND' }
  }

  // ── 1. eligibility, before anything with a side effect ──────────────────
  // The brand is part of the lead lookup, so a lead that has since moved brand
  // — or a caller naming the wrong one — fails here rather than being mailed
  // under an identity nobody approved.
  const leadCheck = await checkLeadSendable({
    leadId: input.leadId,
    workspaceId: input.workspaceId,
    brandId: input.brandId,
  })
  if (!leadCheck.ok) {
    return { ok: false, outcome: SendOutcome.FAILED, reason: leadCheck.reason, error: leadCheck.message }
  }

  const senderCheck = await checkSenderEligibility({
    actingUserId: input.actingUserId,
    senderAccountId: input.senderAccountId,
    ownerId: input.ownerId,
    workspaceId: input.workspaceId,
    brandId: input.brandId,
    timezone: workspace.timezone,
  })
  if (!senderCheck.ok || !senderCheck.sender) {
    return {
      ok: false,
      outcome: SendOutcome.FAILED,
      reason: senderCheck.reason,
      error: senderCheck.message,
    }
  }
  const sender = senderCheck.sender

  const lead = await prisma.lead.findUnique({ where: { id: input.leadId } })
  if (!lead) {
    return { ok: false, outcome: SendOutcome.FAILED, reason: 'LEAD_NOT_FOUND' }
  }
  // Belt and braces alongside the composite key on EmailLog: the write would
  // fail anyway, but a machine-readable refusal is better than a constraint
  // violation surfacing as an unexplained 500.
  if (input.workerClaim?.approvedAddress &&
      input.workerClaim.approvedAddress.trim().toLowerCase() !== lead.email.trim().toLowerCase()) {
    return { ok: false, outcome: SendOutcome.FAILED, reason: 'SEND_STOPPED', error: 'Recipient address changed.' }
  }
  if (lead.brandId !== input.brandId) {
    return {
      ok: false,
      outcome: SendOutcome.FAILED,
      reason: 'LEAD_WRONG_BRAND',
      error: 'This lead belongs to a different brand than the one being sent as.',
    }
  }

  // Which signature this message goes out under: the sender's own selection,
  // else the brand default, else none. Resolved here, before the provider is
  // touched, so the value recorded on the log is the one that was true at send
  // time rather than whatever the settings say by the time the log is written.
  //
  // Phase 3 renders it into the body. Nothing below appends it — the message
  // handed to the provider is byte-for-byte what it was before this column
  // existed — and a failure to resolve must never block a send.
  let resolvedSignatureId: string | null = null
  let resolvedSignatureVersion: number | null = null
  let signature: SignatureForRender | null = null
  try {
    resolvedSignatureId = await resolveSignatureForSend({
      senderAccountId: sender.id,
      workspaceId: input.workspaceId,
      brandId: input.brandId,
    })
    if (resolvedSignatureId) {
      // Never `bannerImageData`. The bytes are served by their own public route
      // from the token, so pulling megabytes of image into the send path just
      // to build a URL would be pure waste.
      // Two primary-key lookups in parallel rather than a join: the brand name
      // is wanted only for the plain-text footer, and keeping it separate means
      // the signature projection stays a flat list of the columns that are
      // actually rendered.
      const [row, brand] = await Promise.all([
        prisma.emailSignature.findUnique({
          where: { id: resolvedSignatureId },
          select: {
            bannerToken: true, bannerAltText: true, bannerLink: true, websiteUrl: true,
            linkedinUrl: true, facebookUrl: true, instagramUrl: true, xUrl: true,
            youtubeUrl: true, showSocialLinks: true, layoutManifest: true, renderVersion: true,
          },
        }),
        prisma.brand.findUnique({ where: { id: input.brandId }, select: { name: true } }),
      ])
      if (row) {
        const { layoutManifest, renderVersion, ...core } = row
        resolvedSignatureVersion = renderVersion > 0 ? renderVersion : null
        let assetTokens: string[] | null = null
        // Phase A: only load piece tokens for the version this signature is
        // currently on. Freezing `resolvedSignatureVersion` alongside the id on
        // the log means a later re-render can find the exact pieces this
        // message went out with, even after the signature is edited.
        if (layoutManifest && renderVersion > 0) {
          const assets = await prisma.signatureAsset.findMany({
            where: { signatureId: resolvedSignatureId, version: renderVersion },
            select: { pieceIndex: true, token: true },
            orderBy: { pieceIndex: 'asc' },
          })
          if (assets.length) {
            assetTokens = []
            for (const asset of assets) assetTokens[asset.pieceIndex] = asset.token
          }
        }
        signature = {
          ...core,
          brandName: brand?.name ?? null,
          // A row missing its assets falls back to the legacy path — the whole
          // banner is still served by `/api/signature-banners/<token>`.
          layoutManifest: assetTokens ? (layoutManifest as unknown as import('@/lib/server/signatureSlicer').LayoutManifest) : null,
          assetTokens,
        }
      }
    }
  } catch (error) {
    // A signature is decoration on a message that still has to go out. The id
    // stays on the log either way, so the failure is visible without having
    // cost anyone a send.
    console.warn('[dispatch:signature] could not resolve or load the signature; sending without it', error)
    signature = null
  }

  // ── 2. render before reserving, so a render throw leaks no capacity ─────
  // Everything that can throw while building the message happens here,
  // before any capacity is taken: a template or signature rendering failure
  // then costs nothing and needs no compensating release.
  const variables = {
    ...buildLeadVariables(lead),
    // `{{senderName}}` falls back to the address, so a template that signs off
    // with it never renders a blank.
    senderName: sender.name?.trim() || sender.email,
    senderEmail: sender.email,
  }
  const renderedSubject = renderSubjectTemplate(input.subject, variables)
  const renderedBody = renderTemplate(input.body, variables)
  // The display name is optional; without one the message goes out from the
  // bare address rather than an empty quoted name.
  const fromHeader = formatFromHeader(sender.name, sender.email)

  // Still minted and still stored on the log, although no link to it goes out
  // any more: `/api/unsubscribe` resolves a token to its EmailLog, so every
  // link already in someone's inbox has to keep working, and a header-based
  // List-Unsubscribe would need exactly this token if it is ever added.
  const unsubscribeToken = crypto.randomBytes(32).toString('hex')
  const appUrl = appBaseUrl()
  // The signature is appended at send time only; the body stored on EmailLog
  // stays the copy that was actually written.
  const signatureHtml = signature ? renderSignatureHtml(signature) : ''
  const signatureText = signature ? renderSignatureText(signature) : ''

  // Nothing wraps the message: no container, no background, no font override.
  // What reaches the provider is the paragraphs themselves, so the classifier
  // sees mail a person could have typed rather than a newsletter.
  const htmlBody = simplifyEmailHtml(renderedBody.replace(/\n/g, '<br>'))
  // Derived from the same HTML rather than from the raw template: a template
  // written with markup would otherwise put literal `<p>` tags in the part
  // that is meant to be prose, which is exactly what a filter looks for.
  const textBody = htmlToPlainText(htmlBody) + (signatureText ? `\n\n${signatureText}` : '')

  // Keep the RFC identifier and inbound reply token with the same claim.
  const rfcMessageId = generateRfcMessageId()
  const replyToken = generateReplyToken()
  // Pixel first, then the signature. A client that clips a long message clips
  // from the bottom, and an unloaded pixel records no open at all.
  // Links in the body and signature are wrapped through the click redirect
  // Unsubscribe and mailto links are untouched.
  const trackedHtmlBody =
    rewriteLinksForClickTracking(htmlBody, appUrl, rfcMessageId) +
    openPixelHtml(appUrl, rfcMessageId) +
    rewriteLinksForClickTracking(signatureHtml, appUrl, rfcMessageId)

  // ── 2b. manual replay and content verification ──
  const replayResult = (prior: NonNullable<Awaited<ReturnType<typeof findExistingLog>>>): DispatchResult => {
    const sameMessage =
      prior.subject === renderedSubject &&
      prior.body === renderedBody &&
      prior.senderAccountId === sender.id &&
      prior.to.trim().toLowerCase() === lead.email.trim().toLowerCase()
    if (!sameMessage) {
      return {
        ok: false,
        outcome: SendOutcome.FAILED,
        reason: 'IDEMPOTENCY_KEY_REUSED',
        error:
          'This send operation was already used for a different message. ' +
          'Nothing was sent; compose the new message and send it as its own operation.',
      }
    }
    return existingResult(prior)
  }
  if (input.source === EmailSource.MANUAL) {
    const prior = existing ?? (await findExistingLog(input))
    if (prior) {
      return replayResult(prior)
    }
  }

  // ── 3. reserve capacity before the provider is touched ──────────────────
  // Manual sends and batch steps share the mailbox limit and warmup ramp.
  const reservedAt = new Date()
  const day = workspaceDay(reservedAt, workspace.timezone)
  const quota: DispatchQuota = {
    sender: {
      workspaceId: input.workspaceId,
      senderAccountId: sender.id,
      day,
      limit: effectiveSenderDailyLimit(sender),
    },
  }
  const reservation = await reserveDispatchCapacity(quota)
  if (!reservation.ok) {
    return {
      ok: false,
      outcome: SendOutcome.FAILED,
      reason: 'SENDER_THRESHOLD_REACHED',
      error:
        `“${sender.name}” has reached its daily limit of ${reservation.limit} sends today. ` +
        'Choose another sender assigned to this user, or wait for the daily reset.',
    }
  }

  // ── 4. claim the send atomically, before the provider is touched ────────
  // Creating the EmailLog row is the claim: `idempotencyKey` is unique, so
  // exactly one concurrent caller creates it. The loser releases the capacity
  // it reserved and returns the winner's row as UNCERTAIN (it may still be
  // in flight) without calling the provider. The claimed row already carries
  // the unsubscribe/reply tokens and Message-ID, so if this process dies
  // after the provider accepted, the message that went out is still
  // recognisable and its List-Unsubscribe link still resolves.
  let claim: { id: string }
  try {
    const fields: LogFields = {
      to: lead.email,
      subject: renderedSubject,
      body: renderedBody,
      status: 'SCHEDULED',
      outcome: SendOutcome.UNCERTAIN,
      senderAccountId: sender.id,
      from: fromHeader,
      unsubscribeToken,
      providerMessageId: null,
      rfcMessageId,
      replyToken,
      provider: null,
      resolvedSignatureId,
      resolvedSignatureVersion,
    }
    // Different tabs use different nonces. Serialize comparison and insert
    // on the lead row, then release the lock before contacting Gmail.
    const result = input.source === EmailSource.MANUAL
      ? await prisma.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Lead" WHERE "id" = ${input.leadId} AND "workspaceId" = ${input.workspaceId} FOR UPDATE`
          if (!rows.length) throw new Error('Lead no longer available')
          const replay = await findExistingLog(input, tx)
          if (replay) return { replay }
          if (!input.workerClaim && await tx.sendWorkItem.findFirst({
            where: {
              workspaceId: input.workspaceId, ownerId: input.ownerId, brandId: input.brandId,
              leadId: input.leadId, source: 'MANUAL', state: { in: ['PENDING', 'CLAIMED'] },
              OR: [{ subject: input.subject, body: input.body }, { idempotencyKey: { startsWith: 'scheduled:' + input.idempotencyKey + ':' } }],
            },
            select: { id: true },
          })) return { queued: true } as const
          const duplicate = await findRecentIdenticalManualSend(input, fields, tx)
          if (duplicate) {
            return { duplicate }
          }
          return writeLog(input, fields, reservedAt, tx)
        }, { isolationLevel: 'ReadCommitted' })
      : await writeLog(input, fields, reservedAt, prisma)
    if ('queued' in result && result.queued) {
      await releaseDispatchCapacity(quota)
      return { ok: false, outcome: SendOutcome.FAILED, reason: 'ALREADY_QUEUED',
        error: 'This email is already queued. Open Scheduled to review it.' }
    }
    if ('replay' in result && result.replay) {
      await releaseDispatchCapacity(quota).catch(() => undefined)
      return replayResult(result.replay)
    }
    if ('duplicate' in result) {
      await releaseDispatchCapacity(quota).catch(() => undefined)
      const pending = result.duplicate.outcome === SendOutcome.UNCERTAIN
      return {
        ok: false, emailLogId: result.duplicate.id,
        outcome: pending ? SendOutcome.UNCERTAIN : SendOutcome.FAILED,
        reason: pending ? 'PROVIDER_UNCERTAIN' : 'DUPLICATE_CONFIRMATION_REQUIRED',
        error: pending
          ? 'An identical send is in progress or unverified. Check Gmail Sent before taking further action.'
          : 'An identical email was sent recently. Confirm if you want to send another copy.',
      }
    }
    claim = result
  } catch (error) {
    // Nothing was sent. Give the capacity back either way; a release failure
    // must not mask why the claim failed.
    await releaseDispatchCapacity(quota).catch(() => undefined)
    if (!isUniqueViolation(error)) throw error
    const winner = await findExistingLog(input)
    if (winner) return input.source === EmailSource.MANUAL ? replayResult(winner) : existingResult(winner)
    // The key is claimed outside this workspace/brand/lead scope (the unique
    // index is global). Sending anyway could duplicate that message, so this
    // is reported as uncertain and nothing goes out.
    return {
      ok: false,
      outcome: SendOutcome.UNCERTAIN,
      reason: 'IDEMPOTENCY_CONFLICT',
      error: 'This idempotency key has already been claimed; the message was not sent again.',
    }
  }

  let providerResult: Awaited<ReturnType<typeof dispatchToProvider>>
  let ambiguous = false
  try {
    providerResult = await dispatchToProvider({
      mailboxOwnerId: input.ownerId,
      to: lead.email,
      from: fromHeader,
      subject: renderedSubject,
      html: trackedHtmlBody,
      text: textBody,
      senderAccountId: sender.id,
      workspaceId: input.workspaceId,
      brandId: input.brandId,
      // `replies+<token>@domain`: the reply comes back to the address that
      // names this exact message. Falls back to the plain address when the
      // configured one cannot take a sub-address.
      replyTo: inboundReplyAddressForToken(replyToken),
      rfcMessageId,
      // Becomes the `List-Unsubscribe` pair in the message headers. The body
      // carries no unsubscribe link — this is the invisible control the mail
      // client offers instead, and Gmail and Yahoo expect it from bulk senders.
      unsubscribeToken,
      idempotencyKey: input.idempotencyKey,
      // Final fence inside the provider, after token refresh: a pause,
      // cancel, sender/brand change, reply or suppression that landed
      // while dispatch was preparing must stop this send.
      beforeSend: async () => {
        const [leadNow, suppressedNow] = await Promise.all([
          prisma.lead.findFirst({
            where: { id: input.leadId, workspaceId: input.workspaceId },
            select: { repliedAt: true, unsubscribed: true, email: true, ownerId: true, brandId: true },
          }),
          prisma.emailSuppression.findUnique({
            where: {
              workspaceId_email: {
                workspaceId: input.workspaceId,
                email: lead.email.trim().toLowerCase(),
              },
            },
            select: { reason: true },
          }),
        ])
        if (!leadNow || leadNow.unsubscribed || suppressedNow || leadNow.email !== lead.email ||
            leadNow.ownerId !== input.ownerId || leadNow.brandId !== input.brandId) {
          return false
        }
        if (input.batchId) {
          const batchNow = await prisma.outreachBatch.findFirst({
            where: { id: input.batchId, workspaceId: input.workspaceId },
            select: {
              state: true, brandId: true, ownerId: true,
              senderAccountId: true, scheduledAt: true, approvalVersion: true,
            },
          })
          if (leadNow.repliedAt) return false
          if (
            !batchNow ||
            (batchNow.state !== 'SCHEDULED' && batchNow.state !== 'SENDING') ||
            (input.workerClaim && batchNow.approvalVersion !== input.workerClaim.approvalVersion) ||
            batchNow.brandId !== input.brandId ||
            batchNow.ownerId !== input.ownerId ||
            batchNow.senderAccountId !== sender.id ||
            (batchNow.scheduledAt && batchNow.scheduledAt.getTime() > Date.now())
          ) {
            return false
          }
        }
        if (input.workerClaim && input.source === EmailSource.MANUAL) {
          const queued = await prisma.sendWorkItem.findUnique({
            where: { id: input.workerClaim.id }, select: { createdAt: true },
          })
          if (!queued || (leadNow.repliedAt && leadNow.repliedAt >= queued.createdAt)) return false
        }
        if (input.workerClaim) {
          const now = new Date()
          if (nextWindow(now, input.workerClaim.sendWindow) > now) return false
          const held = await prisma.sendWorkItem.findFirst({
            where: {
              id: input.workerClaim.id, workspaceId: input.workspaceId, state: 'CLAIMED',
              claimedBy: input.workerClaim.workerId, leaseExpiresAt: { gt: new Date() },
            },
            select: { id: true },
          })
          if (!held) return false
        }
        return !!await prisma.emailLog.findFirst({
          where: { id: claim.id, status: 'SCHEDULED', outcome: SendOutcome.UNCERTAIN },
          select: { id: true },
        })
      },
    })
  } catch (error) {
    // The call did not complete. The provider may still have accepted it, so
    // this is explicitly *not* a failure we may retry blindly.
    ambiguous = isAmbiguousProviderError(error)
    providerResult = {
      success: false,
      error: error instanceof Error ? error.message : 'Provider call failed',
      reason: ambiguous ? 'PROVIDER_UNCERTAIN' : 'PROVIDER_REJECTED',
    } as Awaited<ReturnType<typeof dispatchToProvider>>
  }

  // The adapters catch their own network errors, so an ambiguous failure usually
  // arrives as a result rather than a throw. Either way it is the same outcome:
  // the message may have gone out, and it must not be treated as failed.
  if (!ambiguous && providerResult.ambiguous) ambiguous = true

  // ── 6. finalise the claim and settle the reservation ────────────────────
  // From here on, nothing may throw back to the caller in a way that invites
  // a blind retry: once the provider has answered, a throw would leave the
  // caller unable to tell whether the message went out, and retrying is
  // exactly how duplicates happen. A finalise/settlement failure after
  // provider success or an ambiguous outcome therefore returns UNCERTAIN
  // (the claim row is still SCHEDULED + UNCERTAIN, so a replay of this key
  // returns UNCERTAIN too and reconciliation decides). After a definite
  // rejection the provider has proved non-acceptance, so a finalise failure
  // still returns FAILED with the structured reason: a later new attempt is
  // the first delivery, not a duplicate.
  const finalFields = (
    status: LogFields['status'],
    outcome: SendOutcome,
    providerMessageId: string | null,
  ): LogFields => ({
    to: lead.email,
    subject: renderedSubject,
    body: renderedBody,
    status,
    outcome,
    senderAccountId: sender.id,
    from: fromHeader,
    // Kept in every outcome: the headers carried this token, and if any copy
    // of the message was delivered anyway (provider said no but sent, a
    // forwarded original) its List-Unsubscribe link must still resolve.
    unsubscribeToken,
    providerMessageId,
    // Recorded even on a failed or uncertain attempt: the message may still
    // have gone out, and if a reply arrives we must be able to recognise it.
    rfcMessageId,
    replyToken,
    // Which provider to check when reconciling, when it is known.
    provider: providerResult.provider ?? null,
    resolvedSignatureId,
    resolvedSignatureVersion,
  })

  if (ambiguous) {
    try {
      await finalizeLog(claim.id, finalFields('FAILED', SendOutcome.UNCERTAIN, null))
    } catch (error) {
      // The claim row stays SCHEDULED + UNCERTAIN, which a replay already
      // treats as uncertain. Never throw: the message may have gone out.
      captureServerError(error, { area: 'dispatch:finalizeUncertain', workspaceId: input.workspaceId })
    }
    // Reservation deliberately kept: the message may have gone out.
    return {
      ok: false,
      outcome: SendOutcome.UNCERTAIN,
      emailLogId: claim.id,
      provider: providerResult.provider,
      reason: 'PROVIDER_UNCERTAIN',
      error:
        'The provider did not confirm this message. It is recorded as uncertain and will be ' +
        'reconciled before any resend.',
    }
  }

  if (!providerResult.success) {
    let finalized = true
    try {
      finalized = (await finalizeLog(claim.id, finalFields('FAILED', SendOutcome.FAILED, null))).finalized
    } catch (error) {
      // The provider definitively rejected the message, so this is still a
      // definite failure even though the claim row could not be finalised
      // out of SCHEDULED + UNCERTAIN. A later attempt under a new key is the
      // first delivery. (A replay of *this* key returns UNCERTAIN from the
      // unfinalised claim, which is safe: it never resends.)
      captureServerError(error, { area: 'dispatch:finalizeFailed', workspaceId: input.workspaceId })
    }
    if (!finalized) {
      // Reconciled by an administrator while this attempt was in flight:
      // settlement (quota, step, evidence) is theirs. Releasing quota or
      // notifying again here would double-settle.
      return {
        ok: false,
        outcome: SendOutcome.UNCERTAIN,
        emailLogId: claim.id,
        provider: providerResult.provider,
        reason: 'PROVIDER_UNCERTAIN',
        error: 'This send was reconciled while it was in flight; no further action was taken.',
      }
    }
    // A quota release failure must not throw or mask the provider's answer.
    await releaseDispatchCapacity(quota).catch((error) => {
      captureServerError(error, { area: 'dispatch:releaseCapacity', workspaceId: input.workspaceId })
    })
    // A rejected send is rare and actionable, so it is always reported —
    // whatever path produced it. Keyed on the EmailLog so a retry of the same
    // attempt cannot notify twice.
    await announceSendOutcome(input, {
      failed: true,
      emailLogId: claim.id,
      leadName: leadDisplayName(lead),
      error: providerResult.error ?? 'Send failed',
    })
    return {
      ok: false,
      outcome: SendOutcome.FAILED,
      emailLogId: claim.id,
      provider: providerResult.provider,
      reason: providerResult.reason ?? 'PROVIDER_REJECTED',
      retryAfterMs: providerResult.retryAfterMs,
      error: providerResult.error ?? 'Send failed',
    }
  }

  try {
    const log = await finalizeLog(
      claim.id,
      finalFields(
        'SENT',
        SendOutcome.ACCEPTED,
        normalizeProviderMessageId(providerResult.providerMessageId),
      ),
    )
    if (!log.finalized) {
      // Already reconciled by an administrator: their settlement stands.
      // The provider did accept, so report ACCEPTED without repeating
      // quota, counter, lead or notification side effects.
      return {
        ok: true,
        outcome: SendOutcome.ACCEPTED,
        emailLogId: claim.id,
        providerMessageId: providerResult.providerMessageId,
        provider: providerResult.provider,
      }
    }

    await commitDispatchCapacity(quota)

    // dailySent is the sender panel's display counter; the enforced limit is
    // the SenderAccountDayUsage reservation above.
    await prisma.senderAccount
      .update({ where: { id: sender.id }, data: { dailySent: { increment: 1 } } })
      .catch(() => undefined)

    await prisma.lead
      .update({
        where: { id: lead.id },
        data: { lastContact: new Date(), stage: lead.stage === 'NEW' ? 'CONTACTED' : lead.stage },
      })
      .catch(() => undefined)

    await announceSendOutcome(input, {
      failed: false,
      emailLogId: log.id,
      leadName: leadDisplayName(lead),
    })

    return {
      ok: true,
      outcome: SendOutcome.ACCEPTED,
      emailLogId: log.id,
      providerMessageId: providerResult.providerMessageId,
      provider: providerResult.provider,
    }
  } catch (error) {
    // The provider accepted the message but finalising/settling it failed.
    // Throwing here would invite a retry and a duplicate, so this is
    // UNCERTAIN: the claim row stays SCHEDULED + UNCERTAIN (when finalisation
    // itself failed) and a replay of this key returns UNCERTAIN rather than
    // resending. The reservation is kept — the message did go out.
    captureServerError(error, { area: 'dispatch:finalizeAccepted', workspaceId: input.workspaceId })
    return {
      ok: false,
      outcome: SendOutcome.UNCERTAIN,
      emailLogId: claim.id,
      providerMessageId: providerResult.providerMessageId,
      provider: providerResult.provider,
      reason: 'PROVIDER_UNCERTAIN',
      error:
        'The provider accepted this message, but recording the result failed. It is treated ' +
        'as uncertain and will be reconciled before any resend.',
    }
  }
}

/**
 * Raises a notification for a send, when the send is one a person should hear
 * about.
 *
 * The restraint here is the point. A sequence step happens
 * hundreds of times an hour and already reports itself through the batch
 * notifications (`BATCH_READY_FOR_REVIEW`, `SEQUENCE_COMPLETED`) and the email
 * log, so announcing each one individually would bury everything else in the
 * bell. What actually warrants an entry is:
 *
 *   - a **failure**, on any path — rare, and someone has to act on it;
 *   - a **manual one-off send**, which is a single deliberate act by a person
 *     and whose confirmation is genuinely useful.
 *
 * Automated successes stay silent by design. `dedupeKey` is the EmailLog id, so
 * a replayed dispatch of the same attempt updates nothing and notifies nobody a
 * second time.
 */
async function announceSendOutcome(
  input: DispatchInput,
  outcome: { failed: boolean; emailLogId: string; leadName: string; error?: string },
): Promise<void> {
  const manual = input.source === EmailSource.MANUAL
  if (!outcome.failed && !manual) return

  try {
    if (outcome.failed) {
      await notifyOwnerAndAdmins({
        workspaceId: input.workspaceId,
        brandId: input.brandId ?? null,
        ownerId: input.ownerId,
        type: 'EMAIL_FAILED',
        severity: 'WARNING',
        title: `Email to ${outcome.leadName || 'a lead'} could not be sent`,
        message: outcome.error ?? 'The email provider rejected the message.',
        href: `/leads/${input.leadId}`,
        dedupeKey: `email-failed:${outcome.emailLogId}`,
      })
      return
    }

    // Success, manual only: the person who sent it, not the whole workspace.
    await notifyUser({
      workspaceId: input.workspaceId,
      brandId: input.brandId ?? null,
      userId: input.ownerId,
      type: 'EMAIL_SENT',
      severity: 'SUCCESS',
      title: `Email sent to ${outcome.leadName || 'a lead'}`,
      message: 'Your one-off email was accepted by the provider.',
      href: `/leads/${input.leadId}`,
      dedupeKey: `email-sent:${outcome.emailLogId}`,
    })
  } catch (error) {
    // A notification must never turn a delivered email into a failed one.
    captureServerError(error, { area: 'dispatch:announceSendOutcome', workspaceId: input.workspaceId })
  }
}

interface LogFields {
  to: string
  subject: string
  body: string
  /** SCHEDULED is the claimed/in-flight state; SENT/FAILED are final. */
  status: 'SCHEDULED' | 'SENT' | 'FAILED'
  outcome: SendOutcome
  senderAccountId: string
  /// The literal from-header. Stored because `senderAccountId` is SetNull on
  /// sender deletion, and a log that no longer says who sent it is not a
  /// record of anything.
  from: string
  unsubscribeToken: string | null
  providerMessageId: string | null
  /// Ours, not the provider's. Stored alongside rather than instead of
  /// `providerMessageId`: the two answer different questions.
  rfcMessageId: string | null
  /// The token in this message's Reply-To; the primary reply-matching key.
  replyToken: string | null
  provider: string | null
  /// Frozen attribution, like `from`: which signature was in effect for this
  /// message. Recorded on failed and uncertain attempts too, because those
  /// may still have reached the recipient.
  resolvedSignatureId: string | null
  /// The `renderVersion` the signature was on at send. Together with the id
  /// this pins the message to one exact set of `SignatureAsset` pieces even
  /// after later slice runs replace them. Null on legacy signatures with no
  /// hotspots.
  resolvedSignatureVersion: number | null
}

/**
 * Creates the claimed EmailLog row. This insert is the atomic pre-send claim:
 * the unique `idempotencyKey` admits exactly one caller.
 */
function writeLog(input: DispatchInput, fields: LogFields, reservedAt: Date, db: Prisma.TransactionClient) {
  return db.emailLog.create({
    data: {
      createdAt: reservedAt,
      brandId: input.brandId,
      to: fields.to,
      subject: fields.subject,
      from: fields.from,
      body: fields.body,
      status: fields.status,
      outcome: fields.outcome,
      uncertainAt: fields.outcome === SendOutcome.UNCERTAIN ? new Date() : null,
      leadId: input.leadId,
      // Attribution is frozen here and never rewritten by later reassignment.
      sentById: input.ownerId,
      ownerId: input.ownerId,
      actingUserId: input.actingUserId ?? null,
      workspaceId: input.workspaceId,
      senderAccountId: fields.senderAccountId,
      source: input.source,
      batchId: input.batchId ?? null,
      batchStepNumber: input.batchStepNumber ?? null,
      inReplyToEmailLogId: input.inReplyToEmailLogId ?? null,
      provider: fields.provider,
      unsubscribeToken: fields.unsubscribeToken,
      providerMessageId: fields.providerMessageId,
      rfcMessageId: fields.rfcMessageId,
      replyToken: fields.replyToken,
      resolvedSignatureId: fields.resolvedSignatureId,
      resolvedSignatureVersion: fields.resolvedSignatureVersion,
      idempotencyKey: input.idempotencyKey,
    },
    select: { id: true },
  })
}

/**
 * Moves a claimed row to its final state.
 *
 * Conditional on the row still being in the claimed state
 * (SCHEDULED + UNCERTAIN), so a row already finalised — or reconciled by
 * hand — is never overwritten by a late or duplicate finalisation. If the
 * update matches nothing the claim id is still returned: the provider
 * outcome the caller is about to report is unchanged, only the record was
 * already settled by someone else.
 */
async function finalizeLog(
  claimId: string,
  fields: LogFields,
): Promise<{ id: string; finalized: boolean }> {
  const { count } = await prisma.emailLog.updateMany({
    where: { id: claimId, status: 'SCHEDULED', outcome: SendOutcome.UNCERTAIN },
    data: {
      to: fields.to,
      subject: fields.subject,
      body: fields.body,
      status: fields.status,
      outcome: fields.outcome,
      uncertainAt: fields.outcome === SendOutcome.UNCERTAIN ? new Date() : null,
      senderAccountId: fields.senderAccountId,
      from: fields.from,
      provider: fields.provider,
      unsubscribeToken: fields.unsubscribeToken,
      providerMessageId: fields.providerMessageId,
      rfcMessageId: fields.rfcMessageId,
      replyToken: fields.replyToken,
      resolvedSignatureId: fields.resolvedSignatureId,
      resolvedSignatureVersion: fields.resolvedSignatureVersion,
    },
  })
  if (count === 0) {
    console.warn(`[dispatch] claim ${claimId} was already finalised; leaving the existing record untouched`)
  }
  return { id: claimId, finalized: count === 1 }
}

/** The already-claimed/finalised row for this logical send, if one exists. */
function findExistingLog(input: DispatchInput, db: Prisma.TransactionClient = prisma) {
  return db.emailLog.findUnique({
    where: { idempotencyKey: input.idempotencyKey, workspaceId: input.workspaceId, brandId: input.brandId, leadId: input.leadId, ownerId: input.ownerId },
    select: {
      id: true, status: true, outcome: true, providerMessageId: true,
      subject: true, body: true, senderAccountId: true, to: true,
    },
  })
}

/** Window in which an identical manual message needs explicit confirmation. */
export const MANUAL_DUPLICATE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/**
 * A recent accepted/uncertain manual send of the identical rendered message
 * to the same lead, by the same owner through the same sender. Scoped to
 * the caller's own workspace/brand/lead/owner, so it can never reveal
 * another user's history. A definite FAILED attempt does not count: the
 * provider proved it never went out, so resending it is not a duplicate.
 */
function findRecentIdenticalManualSend(
  input: DispatchInput,
  message: { subject: string; body: string; senderAccountId: string; to: string },
  db: Prisma.TransactionClient,
) {
  return db.emailLog.findFirst({
    where: {
      workspaceId: input.workspaceId,
      brandId: input.brandId,
      leadId: input.leadId,
      ownerId: input.ownerId,
      senderAccountId: message.senderAccountId,
      subject: message.subject,
      body: message.body,
      to: message.to,
      OR: input.confirmDuplicate ? [{ outcome: SendOutcome.UNCERTAIN }] : [
        { outcome: SendOutcome.UNCERTAIN },
        { outcome: SendOutcome.ACCEPTED, createdAt: { gte: new Date(Date.now() - MANUAL_DUPLICATE_WINDOW_MS) } },
      ],
      idempotencyKey: { not: input.idempotencyKey },
    },
    select: { id: true, outcome: true },
    orderBy: { createdAt: 'desc' },
  })
}

/**
 * The result for a replay or a claim loser: the original row's outcome,
 * never a second send. A row still in the claimed state (SCHEDULED +
 * UNCERTAIN) is in flight or was abandoned by a crash after possible
 * provider acceptance — either way it is UNCERTAIN and must be reconciled,
 * not resent.
 */
function existingResult(existing: {
  id: string
  status: string
  outcome: SendOutcome
  providerMessageId: string | null
}): DispatchResult {
  if (existing.outcome === SendOutcome.UNCERTAIN) {
    return {
      ok: false,
      outcome: SendOutcome.UNCERTAIN,
      emailLogId: existing.id,
      reason: 'PROVIDER_UNCERTAIN',
      error:
        existing.status === 'SCHEDULED'
          ? 'This message is already being sent (or its sender stopped before confirming it). ' +
            'It is recorded as uncertain and will be reconciled before any resend.'
          : 'The provider did not confirm this message. It is recorded as uncertain and will be ' +
            'reconciled before any resend.',
    }
  }
  if (existing.outcome === SendOutcome.FAILED) {
    // The original failure reason was not stored on the log, so it cannot be
    // replayed. PREVIOUS_ATTEMPT_FAILED says exactly that: the provider
    // definitively rejected the previous attempt (so a new attempt under a
    // new key cannot duplicate it), but why it failed is unknown here.
    return {
      ok: false,
      outcome: SendOutcome.FAILED,
      emailLogId: existing.id,
      reason: 'PREVIOUS_ATTEMPT_FAILED',
      error:
        'A previous attempt to send this message failed, and the original failure reason ' +
        'was not stored. This replay did not send the message again.',
    }
  }
  return {
    ok: existing.outcome === SendOutcome.ACCEPTED,
    outcome: existing.outcome,
    emailLogId: existing.id,
    providerMessageId: existing.providerMessageId ?? undefined,
  }
}

/** Prisma's unique-constraint violation — here, losing the claim race. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  )
}

/**
 * Builds the idempotency key for a sequence step.
 *
 * Deterministic, so a retry of the same step reuses it and the unique index on
 * EmailLog makes a duplicate send impossible.
 */
export function sequenceIdempotencyKey(
  batchId: string,
  recipientId: string,
  stepNumber: number,
  approvalVersion: number,
): string {
  return `seq:${batchId}:${recipientId}:${stepNumber}:v${approvalVersion}`
}

/** Idempotency key for a one-off manual message. */
export function manualIdempotencyKey(leadId: string, actorId: string, nonce: string): string {
  return `manual:${leadId}:${actorId}:${nonce}`
}

/**
 * Messages whose provider outcome was never resolved.
 *
 * Phase 6 must reconcile these against the provider's message-search or
 * idempotency APIs before any resend. They are surfaced here so the state is
 * visible rather than silently stuck.
 */
export function listUncertainSends(
  workspaceId: string,
  limit = 50,
  brandIds?: string[] | null,
) {
  return prisma.emailLog.findMany({
    where: {
      workspaceId,
      outcome: SendOutcome.UNCERTAIN,
      ...(brandIds ? { brandId: { in: brandIds } } : {}),
    },
    select: {
      id: true,
      to: true,
      subject: true,
      leadId: true,
      brandId: true,
      brand: { select: { id: true, name: true } },
      senderAccountId: true,
      uncertainAt: true,
      idempotencyKey: true,
    },
    orderBy: { uncertainAt: 'desc' },
    take: limit,
  })
}
