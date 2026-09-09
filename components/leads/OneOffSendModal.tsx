'use client'

/**
 * Compose, review and explicitly approve a single one-off email.
 *
 * Optional tool, not the main workflow — automated batches are. Opening this
 * modal never sends anything; the send happens only on the final confirmation
 * step, and it goes through exactly the same eligibility, suppression, sender
 * assignment and daily-threshold rules as an automated sequence step.
 */
import { LeadReplyPanel } from './LeadReplyPanel'
import { useEffect, useMemo, useState } from 'react'
import useSWR from 'swr'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { listTemplates } from '@/lib/client/templates'
import { listMemberSenders } from '@/lib/client/workspace'
import { sendOneOffEmail, type Lead } from '@/lib/client/leads'
import { renderEmailTemplate } from '@/lib/email/renderTemplate'
import { useAuth } from '@/lib/context/auth-context'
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

const FIELD =
  'w-full rounded-lg bg-bg2 border border-border text-ink px-3 py-2 text-sm outline-none focus:border-accent'

export function OneOffSendModal({ isOpen, onClose, lead, ownerName, onSuccess, showConversation = false }: Props) {
  const { user } = useAuth()
  const [step, setStep] = useState<Step>('compose')
  const [senderAccountId, setSenderAccountId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [pauseSequence, setPauseSequence] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  // Eligibility follows the lead's owner. An admin composing for a member must
  // use that member's senders — never their own.
  const { data: senderRes, isLoading: sendersLoading } = useSWR(
    isOpen ? ['member-senders', lead.ownerId] : null,
    () => listMemberSenders(lead.ownerId),
  )
  const { data: tplRes } = useSWR(isOpen ? 'templates-list-100' : null, () => listTemplates(1, 100))

  const senders = useMemo(() => senderRes?.data ?? [], [senderRes?.data])
  const templates = useMemo(() => tplRes?.data?.items ?? [], [tplRes?.data?.items])
  const eligible = useMemo(() => senders.filter((s) => s.isActive), [senders])
  const actingForSomeoneElse = Boolean(user && user.id !== lead.ownerId)

  useEffect(() => {
    if (!isOpen) return
    setStep('compose')
    setTemplateId('')
    setSubject('')
    setBody('')
    setError('')
    setPauseSequence(false)
  }, [isOpen])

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

  async function confirmSend() {
    setError('')
    setSending(true)
    const { data, error: err } = await sendOneOffEmail(lead.id, {
      senderAccountId,
      subject,
      body,
      pauseSequence,
    })
    setSending(false)

    if (err) {
      // A running sequence needs an explicit decision rather than a silent send.
      if (/pause that sequence/i.test(err)) setPauseSequence(false)
      setError(err)
      setStep('compose')
      return
    }
    toast.success(`Email sent to ${lead.firstName} ${lead.lastName}`)
    if (data?.sequencePaused) toast('Its automated sequence was paused.', { icon: '⏸' })
    onSuccess?.()
    onClose()
  }

  const sender = eligible.find((s) => s.id === senderAccountId)
  const suppressed = lead.unsubscribed
  const blockedReason = suppressed
    ? 'This lead has unsubscribed and cannot be emailed.'
    : !sendersLoading && eligible.length === 0
      ? `${ownerName ?? 'This lead’s owner'} has no active sender account. An admin must assign or activate one in Settings.`
      : null

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`One-off email — ${lead.firstName} ${lead.lastName}`}
      size="lg"
    >
      <div className="space-y-4">
        {showConversation && <LeadReplyPanel leadId={lead.id} />}
        {actingForSomeoneElse && (
          <p className="rounded-lg bg-[rgba(79,142,247,0.08)] border border-[rgba(79,142,247,0.25)] px-3 py-2 text-xs text-accent">
            You are sending on behalf of <strong>{ownerName ?? 'the lead’s owner'}</strong>. It will
            be attributed to them, sent from one of their senders, and counted against their daily
            limit. Your name is recorded as the person who sent it.
          </p>
        )}

        {blockedReason ? (
          <div role="alert" className="rounded-lg bg-[rgba(239,68,68,0.08)] border border-[rgba(239,68,68,0.25)] px-3 py-3 text-sm text-danger">
            {blockedReason}
          </div>
        ) : step === 'compose' ? (
          <>
            <div>
              <label htmlFor="oneoff-to" className="block text-xs text-muted mb-1">To</label>
              <input
                id="oneoff-to"
                className={FIELD}
                value={`${lead.firstName} ${lead.lastName} <${lead.email}>`}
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
                onChange={(e) => setSenderAccountId(e.target.value)}
              >
                {eligible.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} — {s.email}</option>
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
                onChange={(e) => applyTemplate(e.target.value)}
              >
                <option value="">— blank email —</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="oneoff-subject" className="block text-xs text-muted mb-1">Subject</label>
              <input
                id="oneoff-subject"
                className={FIELD}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="oneoff-body" className="block text-xs text-muted mb-1">Body</label>
              <textarea
                id="oneoff-body"
                className={FIELD}
                rows={8}
                value={body}
                onChange={(e) => setBody(e.target.value)}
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

            <div className="flex gap-3">
              <Button variant="ghost" onClick={onClose} className="flex-1">Cancel</Button>
              <Button onClick={toReview} className="flex-1">Review before sending</Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-xs text-muted">
              Nothing has been sent yet. Check the message, then confirm.
            </p>

            <div className="rounded-lg border border-border bg-bg2 p-4 space-y-2">
              <p className="text-xs text-muted">
                From <span className="text-ink">{sender?.name} &lt;{sender?.email}&gt;</span>
              </p>
              <p className="text-xs text-muted">
                To <span className="text-ink">{lead.firstName} {lead.lastName} &lt;{lead.email}&gt;</span>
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
              <Button variant="ghost" onClick={() => setStep('compose')} className="flex-1">
                Back to editing
              </Button>
              <Button loading={sending} onClick={() => void confirmSend()} className="flex-1">
                Send this email
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
