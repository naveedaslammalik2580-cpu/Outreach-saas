'use client'

/**
 * Compose, review and explicitly approve a single one-off email.
 *
 * Optional tool, not the main workflow — automated batches are. Opening this
 * modal never sends anything; the send happens only on the final confirmation
 * step, and it goes through exactly the same eligibility, suppression, sender
 * assignment and daily-threshold rules as an automated sequence step.
 */
import { ReplyTrackingNotice } from '@/components/replies/ReplyTrackingNotice'
import { LeadReplyPanel } from './LeadReplyPanel'
import { useEffect, useMemo, useRef, useState } from 'react'
import useSWR, { unstable_serialize, useSWRConfig } from 'swr'
import { getWorkspace } from '@/lib/client/workspace'
import { SchedulePicker } from '@/components/batches/SchedulePicker'
import { formatInZone, browserTimeZone, resolveScheduleZone } from '@/lib/time/zoned'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { listTemplates } from '@/lib/client/templates'
import { listMemberSenders, type MemberSender } from '@/lib/client/workspace'
import { readItems } from '@/lib/client/shape'
import { sendOneOffEmail, type Lead } from '@/lib/client/leads'
import type { Template } from '@/lib/client/templates'
import { renderEmailTemplate } from '@/lib/email/renderTemplate'
import { useAuth } from '@/lib/context/auth-context'
import { joinLeadName, leadDisplayName } from '@/lib/names/leadName'
import { senderLabel } from '@/lib/names/senderName'
import toast from 'react-hot-toast'

interface Props {
  isOpen: boolean
  onClose: () => void
  lead: Lead
  /** Name of the lead's owner, shown when an admin sends on their behalf. */
  ownerName?: string
  showConversation?: boolean
  onSuccess?: () => void
}

type Step = 'compose' | 'review'

/** SWR keys shared by the modal and `usePreloadSendOptions`, so a preload is a cache hit. */
// Own templates only: nobody sends with a colleague's copy, admins included.
const TEMPLATES_KEY = 'templates-mine-100'
const sendersKey = (ownerId: string, brandId: string | null | undefined) => ['member-senders', ownerId, brandId] as const

/** Most distinct owner/brand pairs preloaded at once; enough for a page of leads. */
const MAX_PRELOADED_SENDER_SETS = 10

/**
 * Loads what the send dialog needs before anyone opens it.
 *
 * The dialog used to fetch its sender accounts and templates on open, so every
 * first open sat on "Loading sender accounts…" for a full server round trip.
 * Host pages call this with the leads they are showing: templates load once for
 * the page, and senders load for each distinct owner/brand on screen (capped),
 * into the same SWR cache entries the dialog reads — so opening it shows the
 * lists immediately and only revalidates in the background.
 */
export function usePreloadSendOptions(leads: ReadonlyArray<Pick<Lead, 'ownerId' | 'brandId'>> | null | undefined) {
  const { cache, mutate } = useSWRConfig()
  useSWR(TEMPLATES_KEY, () => listTemplates(1, 100, { mine: true }))

  const pairs = useMemo(() => {
    const seen = new Set<string>()
    const out: Array<[string, string]> = []
    for (const l of leads ?? []) {
      if (!l.ownerId || !l.brandId) continue
      const id = `${l.ownerId}|${l.brandId}`
      if (seen.has(id)) continue
      seen.add(id)
      out.push([l.ownerId, l.brandId])
      if (out.length >= MAX_PRELOADED_SENDER_SETS) break
    }
    return out
  }, [leads])
  const pairsKey = pairs.map((p) => p.join('|')).join(',')

  useEffect(() => {
    for (const [ownerId, brandId] of pairs) {
      const key = sendersKey(ownerId, brandId)
      // SWR stores array keys under their serialized form; skip what is already cached.
      if (cache.get(unstable_serialize(key))?.data) continue
      void mutate(key, listMemberSenders(ownerId, brandId), { revalidate: false })
    }
    // `pairsKey` captures the content of `pairs`; the array identity is irrelevant.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairsKey, cache, mutate])
}

const FIELD =
  'w-full rounded-lg bg-bg2 border border-border text-ink px-3 py-2 text-sm outline-none focus:border-accent'

/** One nonce per compose session; see `idempotencyNonce` in the modal. */
function newIdempotencyNonce(): string {
  return globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
}

export function OneOffSendModal({ isOpen, onClose, lead, ownerName, onSuccess, showConversation = false }: Props) {
  const { user } = useAuth()
  const [step, setStep] = useState<Step>('compose')
  const [senderAccountId, setSenderAccountId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [pauseSequence, setPauseSequence] = useState(false)
  const [later, setLater] = useState(false)
  const [scheduledAt, setScheduledAt] = useState('')
  const { data: workspace } = useSWR(isOpen && later ? 'workspace' : null, getWorkspace)
  const zone = resolveScheduleZone(workspace?.data?.timezone, browserTimeZone())
  const validTime = !later || (!!scheduledAt && Date.parse(scheduledAt) > Date.now())
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  // Set when the server refused an identical recent message: sending then
  // needs a second, explicit confirmation with the same nonce.
  const [duplicateWarning, setDuplicateWarning] = useState(false)
  // Stable for one compose session, so a double-click or a retried submit
  // replays the same logical send server-side instead of delivering twice.
  // Regenerated on reopen, and when the message is edited after an error
  // (an edited message is a new logical send, not a replay of the failed
  // one — replaying the old nonce would return the old outcome).
  const [idempotencyNonce, setIdempotencyNonce] = useState(newIdempotencyNonce)
  const erroredRef = useRef(false)
  // Synchronous re-entry guard: `sending` state alone cannot stop a second
  // click in the same tick, before React re-renders the disabled button.
  const sendingRef = useRef(false)

  // Only the lead owner can send through their own Gmail mailbox.
  // Scoped to the lead's brand on purpose: the send is dispatched with
  // `lead.brandId`, and the server refuses a sender from another brand. Listing
  // one here would offer a choice that cannot succeed.
  const { data: senderRes, isLoading: sendersLoading } = useSWR(
    isOpen ? sendersKey(lead.ownerId, lead.brandId) : null,
    () => listMemberSenders(lead.ownerId, lead.brandId),
  )
  const { data: tplRes, isLoading: templatesLoading } = useSWR(
    isOpen ? TEMPLATES_KEY : null,
    () => listTemplates(1, 100, { mine: true }),
  )

  // `readItems` rather than `?? []`. The nullish default only guards null and
  // undefined; the member-senders route answers an envelope, so the old code
  // handed an object to `.filter` and threw inside render — which React reports
  // as "Application error: a client-side exception has occurred", taking the
  // whole page down rather than just this dialog.
  const senders = useMemo(() => readItems<MemberSender>(senderRes?.data), [senderRes?.data])
  const templates = useMemo(() => readItems<Template>(tplRes?.data), [tplRes?.data])

  // Mirrors the server's own rule: a sender must be active to be offered. Brand,
  // ownership, warm-up, quota and suppression are all still re-checked server
  // side at dispatch — this list is a convenience, never the boundary.
  const eligible = useMemo(() => senders.filter((s) => s.isActive), [senders])

  const sendersError = senderRes?.error ?? null
  const templatesError = tplRes?.error ?? null
  const actingForSomeoneElse = Boolean(user && user.id !== lead.ownerId)

  useEffect(() => {
    if (!isOpen) return
    setStep('compose')
    setLater(false)
    setScheduledAt('')
    setTemplateId('')
    setSubject('')
    setBody('')
    setError('')
    setPauseSequence(false)
    setDuplicateWarning(false)
    setIdempotencyNonce(newIdempotencyNonce())
    erroredRef.current = false
  }, [isOpen])

  // Editing subject/body/sender after a failed attempt starts a new logical
  // send, so the nonce rotates on the first such edit. Edits before any
  // error keep the session nonce.
  function noteEditAfterError() {
    if (!erroredRef.current) return
    erroredRef.current = false
    setIdempotencyNonce(newIdempotencyNonce())
  }

  useEffect(() => {
    if (eligible.length > 0 && !eligible.some((s) => s.id === senderAccountId)) {
      setSenderAccountId(eligible[0]!.id)
    }
  }, [eligible, senderAccountId])

  function applyTemplate(id: string) {
    setTemplateId(id)
    if (!id) return
    const template = templates.find((t) => t.id === id)
    if (!template) return
    const rendered = renderEmailTemplate(template, lead)
    noteEditAfterError()
    setSubject(rendered.subject)
    setBody(rendered.body)
  }

  function toReview() {
    setError('')
    if (!senderAccountId) { setError('Choose a sender account.'); return }
    if (!subject.trim()) { setError('Subject is required.'); return }
    if (!body.trim()) { setError('Body is required.'); return }
    setStep('review')
  }

  async function confirmSend(confirmDuplicate = false) {
    if (sendingRef.current) return
    sendingRef.current = true
    setError('')
    setSending(true)
    try {
      const { data, error: err, errorCode } = await sendOneOffEmail(lead.id, {
        senderAccountId,
        subject,
        body,
        pauseSequence,
        idempotencyNonce,
        ...(later ? { scheduledAt } : {}),
        confirmDuplicate,
      })

      if (err) {
        if (errorCode === 'DUPLICATE_CONFIRMATION_REQUIRED') {
          // Not an error to edit around: the identical message already
          // went out recently. Stay on review and require an explicit
          // second confirmation; the nonce does not rotate.
          setDuplicateWarning(true)
          setError(err)
          return
        }
        erroredRef.current = true
        // A running sequence needs an explicit decision rather than a silent send.
        if (/pause that sequence/i.test(err)) setPauseSequence(false)
        setError(err)
        setStep('compose')
        return
      }
      if (data?.scheduledAt) {
        toast.success('Scheduled for ' + formatInZone(new Date(data.scheduledAt), zone) + '. Manage in Outreach / Scheduled.')
        onSuccess?.()
        onClose()
        return
      }
      // 202 uncertain: the provider may already have accepted the message.
      // That is not a success to celebrate and never a reason to resend —
      // warn, close so the same compose cannot be submitted again, and let
      // reconciliation settle it.
      if (data?.outcome === 'UNCERTAIN') {
        toast('Delivery uncertain — do not resend. The email may already have been delivered.', {
          icon: '⚠️',
          duration: 8000,
        })
        onSuccess?.()
        onClose()
        return
      }
      toast.success(`Email sent to ${leadDisplayName(lead)}`)
      if (data?.sequencePaused) toast('Its automated sequence was paused.', { icon: '⏸' })
      onSuccess?.()
      onClose()
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const sender = eligible.find((s) => s.id === senderAccountId)
  const suppressed = lead.unsubscribed

  // Everything that stops this dialog being usable, in priority order. Each is a
  // distinct state with its own wording, so a person is never left guessing
  // whether the list is still loading, failed, or is genuinely empty.
  const blockedReason = suppressed
    ? 'This lead has unsubscribed and cannot be emailed.'
    : actingForSomeoneElse
      ? `Only ${ownerName ?? 'the lead owner'} can send from their Gmail mailbox.`
      : sendersError
        ? `Sender accounts could not be loaded: ${sendersError}`
        : !sendersLoading && senders.length === 0
          ? 'Connect your Gmail mailbox for this brand in Sender Accounts before sending.'
          : !sendersLoading && eligible.length === 0
            ? 'Ask an admin to activate your connected sender in Sender Accounts.'
            : null

  // Send stays unavailable until there is a sender the server will accept and a
  // message with real content. A template is genuinely optional here — the blank
  // email is a supported path — so the requirement is a valid *message*, which
  // is what choosing a template produces.
  const canSend = validTime && Boolean(senderAccountId) && subject.trim().length > 0 && body.trim().length > 0

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`One-off email — ${leadDisplayName(lead)}`}
      size="lg"
    >
      <div className="space-y-4">
        {showConversation && <LeadReplyPanel leadId={lead.id} />}
        {sendersLoading ? (
          <p role="status" aria-live="polite" className="rounded-lg border border-border bg-bg2 px-3 py-3 text-sm text-muted">
            Loading sender accounts…
          </p>
        ) : blockedReason ? (
          <div role="alert" className="rounded-lg bg-[rgba(239,68,68,0.08)] border border-[rgba(239,68,68,0.25)] px-3 py-3 text-sm text-danger">
            {blockedReason}
            {!actingForSomeoneElse && !suppressed && <a href="/resources?tab=senders" className="ml-2 font-medium underline">Manage Gmail</a>}
          </div>
        ) : step === 'compose' ? (
          <>
            <div>
              <label htmlFor="oneoff-to" className="block text-xs text-muted mb-1">To</label>
              <input
                id="oneoff-to"
                className={FIELD}
                value={joinLeadName(lead) ? `${joinLeadName(lead)} <${lead.email}>` : lead.email}
                readOnly
              />
            </div>

            <div>
              <label htmlFor="oneoff-sender" className="block text-xs text-muted mb-1">
                Sender {ownerName ? `(assigned to ${ownerName})` : ''}
              </label>
              <select
                id="oneoff-sender"
                className={FIELD}
                value={senderAccountId}
                onChange={(e) => { noteEditAfterError(); setSenderAccountId(e.target.value) }}
              >
                {eligible.map((s) => (
                  <option key={s.id} value={s.id}>{senderLabel(s)}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="oneoff-template" className="block text-xs text-muted mb-1">
                Start from a template (optional)
              </label>
              <select
                id="oneoff-template"
                className={FIELD}
                value={templateId}
                disabled={templatesLoading || Boolean(templatesError)}
                onChange={(e) => applyTemplate(e.target.value)}
              >
                <option value="">— blank email —</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              {templatesError ? (
                <p role="alert" className="mt-1 text-xs text-danger">
                  Templates could not be loaded: {templatesError}. You can still write this email by hand.
                </p>
              ) : templatesLoading ? (
                <p aria-live="polite" className="mt-1 text-xs text-muted">Loading templates…</p>
              ) : templates.length === 0 ? (
                <p className="mt-1 text-xs text-muted">
                  No templates exist for this brand yet. Write the message below, or create one in Templates.
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="oneoff-subject" className="block text-xs text-muted mb-1">Subject</label>
              <input
                id="oneoff-subject"
                className={FIELD}
                value={subject}
                onChange={(e) => { noteEditAfterError(); setSubject(e.target.value) }}
              />
            </div>

            <div>
              <label htmlFor="oneoff-body" className="block text-xs text-muted mb-1">Body</label>
              <textarea
                id="oneoff-body"
                className={FIELD}
                rows={8}
                value={body}
                onChange={(e) => { noteEditAfterError(); setBody(e.target.value) }}
              />
            </div>

            {error && (
              <div role="alert" className="rounded-lg bg-[rgba(239,68,68,0.08)] border border-[rgba(239,68,68,0.25)] px-3 py-2 text-xs text-danger">
                {error}
                {/^.*pause that sequence.*$/i.test(error) && (
                  <label className="mt-2 flex items-center gap-2 text-ink">
                    <input
                      type="checkbox"
                      checked={pauseSequence}
                      onChange={(e) => setPauseSequence(e.target.checked)}
                    />
                    Pause the automated sequence and send this instead
                  </label>
                )}
              </div>
            )}

            <div className="space-y-3">
              <ReplyTrackingNotice senderId={senderAccountId} />
              <div role="group" aria-label="Delivery time" className="grid grid-cols-2 rounded-xl bg-bg p-1 border border-border">
                {['Send now', 'Schedule for later'].map((name, i) =>
                  <button key={name} type="button" aria-pressed={later === !!i} onClick={() => setLater(!!i)}
                    className={`rounded-lg py-2 text-sm font-medium ${later === !!i ? 'bg-bg2 text-accent shadow-sm' : 'text-muted'}`}>{name}</button>)}
              </div>
              {later && <>
                <SchedulePicker value={scheduledAt} onChange={setScheduledAt} timeZone={zone} />
                <p className="text-xs text-muted">{scheduledAt && !validTime ? 'Choose a future time.' : 'Sending starts at or after this time, subject to mailbox limits.'}</p>
              </>}
            </div>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={onClose} className="flex-1">Cancel</Button>
              <Button onClick={toReview} disabled={!canSend} className="flex-1">
                Review before sending
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-xs text-muted">
              {later ? 'Scheduled for ' + formatInZone(new Date(scheduledAt), zone) + ' (' + zone + ')' : 'Check the message before sending.'}
            </p>

            <div className="rounded-lg border border-border bg-bg2 p-4 space-y-2">
              <p className="text-xs text-muted">
                From <span className="text-ink">{sender?.name} &lt;{sender?.email}&gt;</span>
              </p>
              <p className="text-xs text-muted">
                To <span className="text-ink">{joinLeadName(lead) ? <>{joinLeadName(lead)} &lt;{lead.email}&gt;</> : lead.email}</span>
              </p>
              <p className="text-sm font-semibold text-ink pt-1">{subject}</p>
              <pre className="whitespace-pre-wrap font-sans text-sm text-ink">{body}</pre>
            </div>

            {pauseSequence && (
              <p className="text-xs text-warning">
                The lead’s automated sequence will be paused so it does not also send.
              </p>
            )}

            {error && (
              <div role="alert" className="rounded-lg bg-[rgba(239,68,68,0.08)] border border-[rgba(239,68,68,0.25)] px-3 py-2 text-xs text-danger">
                {error}
              </div>
            )}

            <div className="flex gap-3">
              <Button variant="ghost" onClick={() => { setDuplicateWarning(false); setStep('compose') }} className="flex-1">
                Back to editing
              </Button>
              <Button
                loading={sending}
                disabled={!canSend}
                onClick={() => void confirmSend(duplicateWarning)}
                className="flex-1"
              >
                {later ? 'Schedule email' : duplicateWarning ? 'Send it again anyway' : 'Send this email'}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
