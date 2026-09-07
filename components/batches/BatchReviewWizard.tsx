'use client'

/**
 * Review wizard for an automation batch.
 *
 * Steps: leads → template → edit copy → personalization preview → sender →
 * schedule → summary. Nothing is approved or scheduled until the explicit
 * "Approve and schedule" action on the final step.
 *
 * Editing subject/body here changes the batch's own copy; the source template
 * is never modified.
 */
import { useCallback, useMemo, useState } from 'react'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import { Spinner } from '@/components/ui/Spinner'
import { listTemplates } from '@/lib/client/templates'
import { listBatchRecipients, updateBatch, approveBatch, type BatchView } from '@/lib/client/batches'
import { getMemberSenders } from '@/lib/client/workspace'
import { renderEmailTemplate } from '@/lib/email/renderTemplate'
import { PERSONALIZATION_PREVIEW_COUNT } from '@/lib/workflow/constants'

const STEPS = ['Leads', 'Template', 'Copy', 'Preview', 'Sender', 'Schedule', 'Summary'] as const
type StepIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6

const FIELD_STYLE: React.CSSProperties = {
  background: '#18181f',
  border: '1px solid rgba(255,255,255,0.1)',
  color: '#f0f0f8',
  borderRadius: '0.5rem',
  padding: '0.5rem 0.7rem',
  fontSize: '13px',
  outline: 'none',
  width: '100%',
}

interface BatchReviewWizardProps {
  batch: BatchView
  onUpdated: () => void
}

export function BatchReviewWizard({ batch, onUpdated }: BatchReviewWizardProps) {
  const [step, setStep] = useState<StepIndex>(0)
  const [templateId, setTemplateId] = useState(batch.templateId ?? '')
  const [subject, setSubject] = useState(batch.subject)
  const [body, setBody] = useState(batch.body)
  const [senderAccountId, setSenderAccountId] = useState(batch.senderAccountId ?? '')
  const [scheduledAt, setScheduledAt] = useState(
    batch.scheduledAt ? batch.scheduledAt.slice(0, 16) : '',
  )
  const [saving, setSaving] = useState(false)
  const [approving, setApproving] = useState(false)

  const { data: templatesRes } = useSWR('wizard-templates', () => listTemplates(1, 100))
  const templates = templatesRes?.data?.items ?? []

  const { data: sendersRes } = useSWR(`wizard-senders-${batch.ownerId}`, () =>
    getMemberSenders(batch.ownerId),
  )
  const senders = sendersRes?.data ?? []

  const { data: recipientsRes } = useSWR(`wizard-recipients-${batch.id}`, () =>
    listBatchRecipients(batch.id, 1, 200),
  )
  const recipients = useMemo(() => recipientsRes?.data?.items ?? [], [recipientsRes])

  const previews = useMemo(
    () =>
      recipients.slice(0, PERSONALIZATION_PREVIEW_COUNT).map((r) => {
        const [firstName = '', ...rest] = r.leadName.split(' ')
        return {
          id: r.id,
          to: r.leadEmail,
          rendered: renderEmailTemplate(
            { subject, body },
            {
              firstName,
              lastName: rest.join(' '),
              email: r.leadEmail,
              company: r.leadCompany,
            },
          ),
        }
      }),
    [recipients, subject, body],
  )

  const save = useCallback(async () => {
    setSaving(true)
    const { error } = await updateBatch(batch.id, {
      templateId: templateId || null,
      subject,
      body,
      senderAccountId: senderAccountId || undefined,
      scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null,
    })
    setSaving(false)
    if (error) {
      toast.error(error)
      return false
    }
    onUpdated()
    return true
  }, [batch.id, templateId, subject, body, senderAccountId, scheduledAt, onUpdated])

  const next = useCallback(async () => {
    // Persist the wizard's edits as each meaningful step is left.
    if (step === 2 || step === 4 || step === 5) {
      const okSaved = await save()
      if (!okSaved) return
    }
    setStep((s) => Math.min(6, s + 1) as StepIndex)
  }, [step, save])

  const approve = useCallback(async () => {
    const okSaved = await save()
    if (!okSaved) return
    setApproving(true)
    const { error } = await approveBatch(batch.id)
    setApproving(false)
    if (error) {
      toast.error(error)
      return
    }
    toast.success('Batch approved and scheduled')
    onUpdated()
  }, [batch.id, save, onUpdated])

  const chosenSender = senders.find((s) => s.id === senderAccountId)
  const scheduleInPast = scheduledAt ? new Date(scheduledAt).getTime() < Date.now() : false

  const canAdvance =
    step === 1 ? true
    : step === 2 ? Boolean(subject.trim() && body.trim())
    : step === 4 ? Boolean(senderAccountId)
    : step === 5 ? Boolean(scheduledAt) && !scheduleInPast
    : true

  return (
    <div className="rounded-xl border border-[rgba(255,255,255,0.07)] bg-bg2 overflow-hidden">
      {/* Step rail */}
      <ol className="flex overflow-x-auto border-b border-[rgba(255,255,255,0.07)]" aria-label="Review steps">
        {STEPS.map((label, index) => {
          const active = index === step
          const done = index < step
          return (
            <li key={label} className="shrink-0">
              <button
                type="button"
                onClick={() => setStep(index as StepIndex)}
                aria-current={active ? 'step' : undefined}
                className={`px-3 py-2.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'text-accent border-b-2 border-accent'
                    : done
                      ? 'text-[#f0f0f8] hover:text-accent'
                      : 'text-muted hover:text-[#f0f0f8]'
                }`}
              >
                <span aria-hidden="true" className="mr-1.5 opacity-60">
                  {index + 1}
                </span>
                {label}
              </button>
            </li>
          )
        })}
      </ol>

      <div className="p-4 space-y-4">
        {/* 1 — Leads */}
        {step === 0 && (
          <div className="space-y-3">
            <p className="text-sm text-muted">
              {batch.totalRecipients} lead{batch.totalRecipients === 1 ? '' : 's'} in this
              batch, owned by <strong className="text-[#f0f0f8]">{batch.ownerName}</strong>.
            </p>
            {!recipientsRes ? (
              <div className="flex justify-center py-6"><Spinner /></div>
            ) : (
              <ul className="max-h-[36vh] overflow-y-auto rounded-lg border border-[rgba(255,255,255,0.07)] divide-y divide-[rgba(255,255,255,0.05)]">
                {recipients.map((r) => (
                  <li key={r.id} className="px-3 py-2 flex items-center justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block text-[13px] text-[#f0f0f8] truncate">{r.leadName || r.leadEmail}</span>
                      <span className="block text-[11px] text-muted font-mono truncate">{r.leadEmail}</span>
                    </span>
                    <span className="text-[11px] text-muted shrink-0">{r.leadCompany}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* 2 — Template */}
        {step === 1 && (
          <div className="space-y-3">
            <label htmlFor="wizard-template" className="block text-[12px] font-semibold text-[#f0f0f8]">
              Template
            </label>
            <select
              id="wizard-template"
              value={templateId}
              onChange={(e) => {
                const id = e.target.value
                setTemplateId(id)
                const template = templates.find((t) => t.id === id)
                if (template) {
                  setSubject(template.subject)
                  setBody(template.body)
                }
              }}
              style={{ ...FIELD_STYLE, cursor: 'pointer' }}
            >
              <option value="">— Write from scratch —</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            <p className="text-[11px] text-muted">
              Selecting a template copies its subject and body into this batch. Edits
              you make next apply to this batch only — the template is never changed.
            </p>
          </div>
        )}

        {/* 3 — Copy */}
        {step === 2 && (
          <div className="space-y-3">
            <div>
              <label htmlFor="wizard-subject" className="block text-[12px] font-semibold text-[#f0f0f8] mb-1.5">
                Subject
              </label>
              <input
                id="wizard-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                style={FIELD_STYLE}
                placeholder="Quick question about {{company}}"
              />
            </div>
            <div>
              <label htmlFor="wizard-body" className="block text-[12px] font-semibold text-[#f0f0f8] mb-1.5">
                Body
              </label>
              <textarea
                id="wizard-body"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                style={{ ...FIELD_STYLE, minHeight: 200, fontFamily: 'inherit' }}
                placeholder={'Hi {{firstName}},\n\n…'}
              />
            </div>
            <p className="text-[11px] text-muted">
              Variables: <code>{'{{firstName}}'}</code> <code>{'{{lastName}}'}</code>{' '}
              <code>{'{{company}}'}</code> <code>{'{{email}}'}</code>
            </p>
          </div>
        )}

        {/* 4 — Personalization preview */}
        {step === 3 && (
          <div className="space-y-3">
            <p className="text-sm text-muted">
              Rendered for the first {previews.length} lead
              {previews.length === 1 ? '' : 's'} in this batch.
            </p>
            {previews.map((preview) => (
              <div key={preview.id} className="rounded-lg border border-[rgba(255,255,255,0.07)] p-3">
                <p className="text-[11px] text-muted mb-1.5">
                  To <span className="font-mono text-accent">{preview.to}</span>
                </p>
                <p className="text-[13px] font-semibold text-[#f0f0f8] mb-1.5">
                  {preview.rendered.subject || <span className="italic text-muted">(no subject)</span>}
                </p>
                <p className="text-[12px] text-muted whitespace-pre-wrap leading-relaxed">
                  {preview.rendered.body || '(empty body)'}
                </p>
              </div>
            ))}
          </div>
        )}

        {/* 5 — Sender */}
        {step === 4 && (
          <div className="space-y-3">
            <label htmlFor="wizard-sender" className="block text-[12px] font-semibold text-[#f0f0f8]">
              Sending account
            </label>
            {senders.length === 0 ? (
              <div
                role="alert"
                className="px-3 py-2.5 rounded-lg text-xs"
                style={{
                  background: 'rgba(239,68,68,0.1)',
                  border: '1px solid rgba(239,68,68,0.3)',
                  color: '#ef4444',
                }}
              >
                No sender account is assigned to {batch.ownerName}. An admin must
                assign one in Settings → Members before this batch can be approved.
              </div>
            ) : (
              <>
                <select
                  id="wizard-sender"
                  value={senderAccountId}
                  onChange={(e) => setSenderAccountId(e.target.value)}
                  style={{ ...FIELD_STYLE, cursor: 'pointer' }}
                >
                  <option value="">— Select a sender —</option>
                  {senders.map((s) => (
                    <option key={s.id} value={s.id} disabled={!s.isActive}>
                      {s.name} ({s.email}){s.isActive ? '' : ' — inactive'}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-muted">
                  Only senders assigned to {batch.ownerName} are listed. Sending
                  pauses automatically after {batch.dailyThreshold} successful
                  emails from one sender in a day.
                </p>
                {chosenSender && !chosenSender.isActive && (
                  <p className="text-[11px] text-danger">
                    “{chosenSender.name}” is inactive and cannot be used until an
                    admin activates it.
                  </p>
                )}
              </>
            )}
          </div>
        )}

        {/* 6 — Schedule */}
        {step === 5 && (
          <div className="space-y-3">
            <label htmlFor="wizard-schedule" className="block text-[12px] font-semibold text-[#f0f0f8]">
              Start sending at
            </label>
            <input
              id="wizard-schedule"
              type="datetime-local"
              value={scheduledAt}
              onChange={(e) => setScheduledAt(e.target.value)}
              style={FIELD_STYLE}
            />
            {scheduleInPast && (
              <p className="text-[11px] text-warning">
                That time is in the past. Sending would begin as soon as the batch
                is approved.
              </p>
            )}
            <p className="text-[11px] text-muted">
              Scheduling records the intended time. Nothing is dispatched until the
              batch is approved, and in mock mode sending is simulated on demand.
            </p>
          </div>
        )}

        {/* 7 — Summary + the single approval action */}
        {step === 6 && (
          <div className="space-y-3">
            <dl className="rounded-lg border border-[rgba(255,255,255,0.07)] divide-y divide-[rgba(255,255,255,0.05)] text-[12px]">
              {[
                ['Owner', batch.ownerName],
                ['Recipients', String(batch.totalRecipients)],
                ['Template', templates.find((t) => t.id === templateId)?.name ?? 'Written from scratch'],
                ['Subject', subject || '—'],
                ['Sender', chosenSender ? `${chosenSender.name} (${chosenSender.email})` : 'Not selected'],
                ['Scheduled', scheduledAt ? new Date(scheduledAt).toLocaleString() : 'Not scheduled'],
              ].map(([label, value]) => (
                <div key={label} className="flex gap-3 px-3 py-2">
                  <dt className="w-28 shrink-0 text-muted">{label}</dt>
                  <dd className="text-[#f0f0f8] min-w-0 break-words">{value}</dd>
                </div>
              ))}
            </dl>

            {batch.approvalBlocker && (
              <div
                role="alert"
                className="px-3 py-2.5 rounded-lg text-xs"
                style={{
                  background: 'rgba(245,158,11,0.1)',
                  border: '1px solid rgba(245,158,11,0.3)',
                  color: '#f59e0b',
                }}
              >
                {batch.approvalBlocker}
              </div>
            )}

            <p className="text-[11px] text-muted">
              Approving marks this batch as scheduled. Until you press the button
              below, nothing is approved and nothing will be sent.
            </p>

            <Button
              onClick={() => void approve()}
              loading={approving || saving}
              disabled={!subject.trim() || !body.trim() || !senderAccountId || !scheduledAt}
              className="w-full"
            >
              Approve and schedule
            </Button>
          </div>
        )}

        {/* Navigation */}
        {step < 6 && (
          <div className="flex gap-3 pt-1">
            <Button
              variant="ghost"
              onClick={() => setStep((s) => Math.max(0, s - 1) as StepIndex)}
              disabled={step === 0}
              className="flex-1"
            >
              Back
            </Button>
            <Button
              onClick={() => void next()}
              loading={saving}
              disabled={!canAdvance}
              className="flex-1"
            >
              Continue
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
