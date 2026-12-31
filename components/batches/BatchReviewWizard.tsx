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
import { useScheduleClock } from '@/lib/client/useScheduleClock'
import { ReplyTrackingNotice } from '@/components/replies/ReplyTrackingNotice'
import { useCallback, useMemo, useState } from 'react'
import useSWR from 'swr'
import toast from 'react-hot-toast'
import { Button } from '@/components/ui/Button'
import { Spinner } from '@/components/ui/Spinner'
import { listTemplates } from '@/lib/client/templates'
import {
  excludeBatchConflicts,
  getBatch,
  listBatchRecipients,
  updateBatch,
  approveBatch,
  saveBatchSteps,
  type BatchView,
  type SequenceStepInput,
} from '@/lib/client/batches'
import { getMemberSenders, getWorkspace, type MemberSender } from '@/lib/client/workspace'
import { DAYS, nextWindow, parseWindow, windowLabel } from '@/lib/time/sendWindow'
import { SchedulePicker } from '@/components/batches/SchedulePicker'
import { browserTimeZone, formatInZone, resolveScheduleZone, zoneLabel } from '@/lib/time/zoned'
import { readItems } from '@/lib/client/shape'
import { renderEmailTemplate } from '@/lib/email/renderTemplate'
import { MAX_SEQUENCE_STEPS } from '@/lib/workflow/sequence'
import { PERSONALIZATION_PREVIEW_COUNT } from '@/lib/workflow/constants'

const STEPS = ['Leads', 'Template', 'Sequence', 'Preview', 'Sender', 'Schedule', 'Summary'] as const
type StepIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6

const FIELD_STYLE: React.CSSProperties = {
  background: 'rgb(var(--color-bg2))',
  border: '1px solid rgb(var(--color-border))',
  color: 'rgb(var(--color-ink))',
  borderRadius: '0.5rem',
  padding: '0.5rem 0.7rem',
  fontSize: '13px',
  width: '100%',
}

interface BatchReviewWizardProps {
  batch: BatchView
  onUpdated: () => void
}

export function BatchReviewWizard({ batch, onUpdated }: BatchReviewWizardProps) {
  const [step, setStep] = useState<StepIndex>(0)
  const [templateId, setTemplateId] = useState(batch.templateId ?? '')
  // The whole sequence: step 1 is the initial email, the rest are follow-ups.
  const [sequence, setSequence] = useState<SequenceStepInput[]>(() =>
    batch.steps && batch.steps.length > 0
      ? batch.steps.map((x) => ({
          id: x.id,
          templateId: x.templateId,
          subject: x.subject,
          body: x.body,
          delayDays: x.delayDays,
        }))
      : [{ subject: batch.subject, body: batch.body, delayDays: 0 }],
  )
  const subject = sequence[0]?.subject ?? ''
  const body = sequence[0]?.body ?? ''

  const updateStep = useCallback((index: number, patch: Partial<SequenceStepInput>) => {
    setSequence((prev) => prev.map((x, i) => (i === index ? { ...x, ...patch } : x)))
  }, [])
  const [senderAccountId, setSenderAccountId] = useState(batch.senderAccountId ?? '')
  // The exact instant (ISO), never a wall-clock string: the picker converts
  // the clicked date/time in the schedule zone to this instant, and the
  // summary converts it back in the same zone, so what is shown is what
  // will send. (Slicing the UTC ISO into a local input shifted sends.)
  const [scheduledAt, setScheduledAt] = useState(batch.scheduledAt ?? '')
  const [saving, setSaving] = useState(false)
  const [approving, setApproving] = useState(false)

  const { data: templatesRes } = useSWR('wizard-templates', () => listTemplates(1, 100))
  const templates = templatesRes?.data?.items ?? []

  const { data: sendersRes } = useSWR(`wizard-senders-${batch.ownerId}-${batch.brandId}`, () =>
    getMemberSenders(batch.ownerId, batch.brandId),
  )
  // `readItems` rather than `?? []`: the payload is an envelope, and a shape
  // this build does not understand must render as empty, never throw.
  const senders = readItems<MemberSender>(sendersRes?.data)

  const { data: workspaceRes } = useSWR('workspace', getWorkspace)
  const scheduleZone = resolveScheduleZone(workspaceRes?.data?.timezone, browserTimeZone())
  const [limited, setLimited] = useState(Boolean(batch.sendWindow))
  const [days, setDays] = useState(batch.sendWindow?.days ?? [1, 2, 3, 4, 5])
  const [start, setStart] = useState(batch.sendWindow?.start ?? '09:00')
  const [end, setEnd] = useState(batch.sendWindow?.end ?? '17:00')
  const sendWindow = limited ? parseWindow({ days, start, end, zone: scheduleZone }) : null
  const validWindow = !limited || !!sendWindow
  const now = useScheduleClock()
  const firstEligible = scheduledAt ? nextWindow(new Date(Math.max(now, Date.parse(scheduledAt))), sendWindow) : null

  const { data: recipientsRes, mutate: refreshRecipients } = useSWR(`wizard-recipients-${batch.id}`, () =>
    listBatchRecipients(batch.id, 1, 200),
  )
  const recipients = useMemo(() => recipientsRes?.data?.items ?? [], [recipientsRes])

  const previews = useMemo(
    () =>
      recipients.slice(0, PERSONALIZATION_PREVIEW_COUNT).map((r) => {
        const [firstName = '', ...rest] = r.leadName.split(' ')
        const lead = {
          firstName,
          lastName: rest.join(' '),
          email: r.leadEmail,
          company: r.leadCompany,
        }
        return {
          id: r.id,
          to: r.leadEmail,
          // Every step is previewed, so a variable that only breaks in the
          // follow-up is visible before approval.
          steps: sequence.map((x, index) => ({
            stepNumber: index + 1,
            delayDays: index === 0 ? 0 : (x.delayDays ?? 3),
            rendered: renderEmailTemplate({ subject: x.subject, body: x.body }, lead),
          })),
        }
      }),
    [recipients, sequence],
  )

  /** Variables left unresolved after rendering — a common cause of bad sends. */
  const missingVariables = useMemo(() => {
    const found = new Set<string>()
    for (const preview of previews) {
      for (const step of preview.steps) {
        const text = `${step.rendered.subject} ${step.rendered.body}`
        for (const match of text.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) {
          found.add(match[1] as string)
        }
      }
    }
    return [...found]
  }, [previews])

  const save = useCallback(async () => {
    setSaving(true)
    const { error: stepsError } = await saveBatchSteps(batch.id, sequence)
    if (stepsError) {
      setSaving(false)
      toast.error(stepsError)
      return false
    }
    const { error } = await updateBatch(batch.id, {
      templateId: templateId || null,
      senderAccountId: senderAccountId || undefined,
      scheduledAt: scheduledAt || null,
    })
    setSaving(false)
    if (error) {
      toast.error(error)
      return false
    }
    onUpdated()
    return true
  }, [batch.id, templateId, sequence, senderAccountId, scheduledAt, onUpdated])

  const next = useCallback(async () => {
    // Persist the wizard's edits as each meaningful step is left.
    if (step === 2 || step === 4 || step === 5) {
      const okSaved = await save()
      if (!okSaved) return
    }
    setStep((s) => Math.min(6, s + 1) as StepIndex)
  }, [step, save])

  // The list response deliberately omits blockers. Check the saved draft
  // again on the summary step, including after a concurrent approval.
  const { data: review, isValidating, mutate: refreshReview } = useSWR(
    step === 6 ? ['batch-review', batch.id] : null, () => getBatch(batch.id),
    { revalidateOnMount: true, dedupingInterval: 0 },
  )
  const [excluding, setExcluding] = useState(false)
  const conflicts = review?.data?.conflicts
  const blocker = review?.data?.approvalBlocker ?? (review?.error || null)
  const blocked = !review?.data || !!blocker || isValidating || excluding

  async function excludeConflicts() {
    if (!conflicts?.canExclude || excluding || !window.confirm(
      'Remove ' + conflicts.ids.length + ' overlapping recipient(s) from this draft? Existing sequences will continue.'
    )) return
    setExcluding(true)
    try {
      const result = await excludeBatchConflicts(batch.id, conflicts.ids)
      if (result.error) toast.error(result.error)
      else toast.success('Overlapping recipients removed. Review the remaining batch before approving.')
      await Promise.all([refreshRecipients(), refreshReview()])
      onUpdated()
    } finally { setExcluding(false) }
  }

  async function approve() {
    if (blocked) return
    const okSaved = await save()
    if (!okSaved) return
    setApproving(true)
    const { error } = await approveBatch(batch.id, sendWindow)
    setApproving(false)
    if (error) {
      toast.error(error)
      await refreshReview()
      return
    }
    toast.success('Batch approved and scheduled')
    onUpdated()
  }

  const chosenSender = senders.find((s) => s.id === senderAccountId)
  const scheduleInPast = scheduledAt ? new Date(scheduledAt).getTime() < now : false

  const canAdvance =
    step === 1 ? true
    : step === 2 ? sequence.every((x) => x.subject.trim() && x.body.trim())
    : step === 4 ? Boolean(chosenSender?.isActive)
    : step === 5 ? Boolean(scheduledAt) && !scheduleInPast && validWindow
    : true

  return (
    <div className="rounded-2xl border border-border bg-bg2 overflow-hidden shadow-sm">
      {/* Step rail */}
      <ol className="flex overflow-x-auto border-b border-border bg-bg/60 px-2 pt-2" aria-label="Review steps">
        {STEPS.map((label, index) => {
          const active = index === step
          const done = index < step
          return (
            <li key={label} className="shrink-0">
              <button
                type="button"
                onClick={() => setStep(index as StepIndex)}
                aria-current={active ? 'step' : undefined}
                className={`px-3 py-2.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'text-accent border-b-2 border-accent'
                    : done
                      ? 'text-ink hover:text-accent'
                      : 'text-muted hover:text-ink'
                }`}
              >
                <span aria-hidden="true" className={`mr-2 inline-flex size-5 items-center justify-center rounded-full text-xs ${active ? 'bg-accent text-white' : done ? 'bg-success/10 text-success' : 'bg-border text-muted'}`}>
                  {index + 1}
                </span>
                {label}
              </button>
            </li>
          )
        })}
      </ol>

      <div className="p-4 sm:p-6 space-y-5">
        {/* 1 — Leads */}
        {step === 0 && (
          <div className="space-y-3">
            <p className="text-sm text-muted">
              {batch.totalRecipients} lead{batch.totalRecipients === 1 ? '' : 's'} in this
              batch, owned by <strong className="text-ink">{batch.ownerName}</strong>.
            </p>
            {!recipientsRes ? (
              <div className="flex justify-center py-6"><Spinner /></div>
            ) : (
              <ul className="max-h-[36vh] overflow-y-auto rounded-lg border border-border divide-y divide-border">
                {recipients.map((r) => (
                  <li key={r.id} className="px-3 py-2 flex items-center justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block text-sm text-ink truncate">{r.leadName || r.leadEmail}</span>
                      <span className="block text-xs text-muted font-mono truncate">{r.leadEmail}</span>
                    </span>
                    <span className="text-xs text-muted shrink-0">{r.leadCompany}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* 2 — Template */}
        {step === 1 && (
          <div className="space-y-3">
            <label htmlFor="wizard-template" className="block text-xs font-semibold text-ink">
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
                  updateStep(0, {
                    templateId: template.id,
                    subject: template.subject,
                    body: template.body,
                  })
                }
              }}
              style={{ ...FIELD_STYLE, cursor: 'pointer' }}
            >
              <option value="">— Write from scratch —</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            <p className="text-xs text-muted">
              Selecting a template copies its subject and body into this batch. Edits
              you make next apply to this batch only — the template is never changed.
            </p>
          </div>
        )}

        {/* 3 — Sequence: the initial email plus any follow-ups */}
        {step === 2 && (
          <div className="space-y-4">
            <p className="text-xs text-muted">
              Step 1 sends at the scheduled time. Each follow-up waits the given number of days
              after the <strong>previous email was accepted</strong> — not after import — and is
              skipped if the lead replies, unsubscribes or bounces first.
            </p>

            {sequence.map((entry, index) => (
              <div
                key={entry.id ?? index}
                className="rounded-lg border border-border p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-ink">
                    {index === 0 ? 'Step 1 — initial email' : `Step ${index + 1} — follow-up`}
                  </span>
                  {index > 0 && (
                    <div className="flex items-center gap-2">
                      <label htmlFor={`wizard-delay-${index}`} className="text-xs text-muted">
                        Send
                      </label>
                      <input
                        id={`wizard-delay-${index}`}
                        type="number"
                        min={1}
                        max={90}
                        value={entry.delayDays ?? 3}
                        onChange={(e) => updateStep(index, { delayDays: Number(e.target.value) || 1 })}
                        style={{ ...FIELD_STYLE, width: 70 }}
                      />
                      <span className="text-xs text-muted">days after step {index}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setSequence((prev) => {
                            const copy = [...prev]
                            const item = copy[index]
                            const above = copy[index - 1]
                            // Step 1 always stays first; only follow-ups reorder.
                            if (index > 1 && item && above) {
                              copy[index - 1] = item
                              copy[index] = above
                            }
                            return copy
                          })
                        }
                        disabled={index <= 1}
                        aria-label={`Move step ${index + 1} earlier`}
                        className="text-xs text-muted hover:text-ink disabled:opacity-30 min-h-[32px] px-1"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        onClick={() => setSequence((prev) => prev.filter((_, i) => i !== index))}
                        className="text-xs text-danger hover:underline min-h-[32px] px-1"
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor={`wizard-subject-${index}`} className="block text-xs text-muted mb-1">
                    Subject
                  </label>
                  <input
                    id={`wizard-subject-${index}`}
                    value={entry.subject}
                    onChange={(e) => updateStep(index, { subject: e.target.value })}
                    style={FIELD_STYLE}
                    placeholder="Quick question about {{company}}"
                  />
                </div>

                <div>
                  <label htmlFor={`wizard-body-${index}`} className="block text-xs text-muted mb-1">
                    Body
                  </label>
                  <textarea
                    id={`wizard-body-${index}`}
                    value={entry.body}
                    onChange={(e) => updateStep(index, { body: e.target.value })}
                    style={{ ...FIELD_STYLE, minHeight: 150, fontFamily: 'inherit' }}
                  />
                </div>
              </div>
            ))}

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-xs text-muted">
                Variables: <code>{'{{firstName}}'}</code> <code>{'{{lastName}}'}</code>{' '}
                <code>{'{{company}}'}</code> <code>{'{{email}}'}</code>
              </p>
              <Button
                variant="secondary"
                size="sm"
                disabled={sequence.length >= MAX_SEQUENCE_STEPS}
                onClick={() => setSequence((prev) => [...prev, { subject: '', body: '', delayDays: 3 }])}
              >
                + Add follow-up step
              </Button>
            </div>

            <p className="text-xs text-muted">
              Editing here changes this batch only — the original template is never modified.
            </p>
          </div>
        )}

        {/* 4 — Personalization preview, for every step */}
        {step === 3 && (
          <div className="space-y-3">
            <p className="text-sm text-muted">
              Every step, rendered for the first {previews.length} lead
              {previews.length === 1 ? '' : 's'} in this batch.
            </p>

            {missingVariables.length > 0 && (
              <div
                role="alert"
                className="px-3 py-2 rounded-lg text-xs"
                style={{
                  background: 'rgba(245,158,11,0.1)',
                  border: '1px solid rgba(245,158,11,0.3)',
                  color: 'rgb(var(--color-warning))',
                }}
              >
                These variables did not resolve and would send literally:{' '}
                {missingVariables.map((v) => `{{${v}}}`).join(', ')}
              </div>
            )}

            {previews.map((preview) => (
              <div key={preview.id} className="rounded-lg border border-border p-3 space-y-3">
                <p className="text-xs text-muted">
                  To <span className="font-mono text-accent">{preview.to}</span>
                </p>
                {preview.steps.map((entry) => (
                  <div
                    key={entry.stepNumber}
                    className="border-t border-border pt-2 first:border-t-0 first:pt-0"
                  >
                    <p className="text-[10px] uppercase tracking-wide text-muted mb-1">
                      Step {entry.stepNumber}
                      {entry.stepNumber > 1
                        ? ` · ${entry.delayDays} days after the previous send`
                        : ' · at the scheduled time'}
                    </p>
                    <p className="text-sm font-semibold text-ink mb-1">
                      {entry.rendered.subject || <span className="italic text-muted">(no subject)</span>}
                    </p>
                    <p className="text-xs text-muted whitespace-pre-wrap leading-relaxed">
                      {entry.rendered.body || '(empty body)'}
                    </p>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        {/* 5 — Sender */}
        {step === 4 && (
          <div className="space-y-3">
            <label htmlFor="wizard-sender" className="block text-xs font-semibold text-ink">
              Sending account
            </label>
            {senders.length === 0 ? (
              <div
                role="alert"
                className="px-3 py-2.5 rounded-lg text-xs"
                style={{
                  background: 'rgba(239,68,68,0.1)',
                  border: '1px solid rgba(239,68,68,0.3)',
                  color: 'rgb(var(--color-danger))',
                }}
              >
                Only {batch.ownerName} can approve this batch. They need to connect
                Gmail for this brand in Sender Accounts first.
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
                <p className="text-xs text-muted">
                  Only your connected Gmail senders are listed. Sending
                  waits automatically after {batch.dailyThreshold} sends
                  emails from one sender in a day.
                </p>
                {chosenSender && !chosenSender.isActive && (
                  <p className="text-xs text-danger">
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
            <span className="block text-xs font-semibold text-ink">
              Start sending at
            </span>
            <SchedulePicker
              value={scheduledAt}
              onChange={setScheduledAt}
              timeZone={scheduleZone}
            />
            {scheduleInPast && (
              <p className="text-xs text-warning">
                That time is in the past. Sending would begin as soon as the batch
                is approved.
              </p>
            )}
            <div className="rounded-xl border border-border bg-bg/60 p-4 space-y-4">
              <label className="flex items-center gap-2.5 text-sm font-medium text-ink">
                <input type="checkbox" checked={limited} onChange={e => setLimited(e.target.checked)} className="size-4 accent-accent" />
                Limit sending to specific days and hours
              </label>
              {limited && <>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Allowed days">
                  {[1,2,3,4,5,6,0].map(day => <button type="button" key={day} aria-pressed={days.includes(day)}
                    className={`px-3 py-2 text-xs font-medium rounded-lg border ${days.includes(day) ? 'bg-accent border-accent text-white' : 'bg-bg2 border-border text-muted'}`}
                    onClick={() => setDays(prev => prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day])}>{DAYS[day]}</button>)}
                </div>
                <div className="flex gap-3 flex-wrap text-xs text-muted">
                  <label>From<input className="block mt-1 rounded-lg border border-border px-3 py-2 text-ink bg-bg2" type="time" value={start} onChange={e => setStart(e.target.value)} /></label>
                  <label>Until<input className="block mt-1 rounded-lg border border-border px-3 py-2 text-ink bg-bg2" type="time" value={end} onChange={e => setEnd(e.target.value)} /></label>
                </div>
                {!validWindow && <p role="alert" className="text-sm text-danger">Select a day and set the end time later than the start.</p>}
              </>}
              <p className="text-xs text-muted leading-relaxed">Applies to every step in {zoneLabel(scheduleZone)}. {limited ? 'Emails outside these hours wait for the next opening.' : 'Emails can go out on any day, at any hour.'}</p>
            </div>
            {firstEligible && validWindow && <p className="text-sm text-accent">Earliest send &middot; {formatInZone(firstEligible, scheduleZone)}</p>}
          </div>
        )}

        {/* 7 — Summary + the single approval action */}
        {step === 6 && (
          <div className="space-y-3">
            <dl className="rounded-lg border border-border divide-y divide-border text-xs">
              {[
                ['Owner', batch.ownerName],
                ['Recipients', String(batch.totalRecipients)],
                ['Template', templates.find((t) => t.id === templateId)?.name ?? 'Written from scratch'],
                ['Sequence', `${sequence.length} step${sequence.length === 1 ? '' : 's'}`],
                ['First subject', subject || '—'],
                ['Sender', chosenSender ? `${chosenSender.name} (${chosenSender.email})` : 'Not selected'],
                ['Sending hours', sendWindow ? windowLabel(sendWindow) : 'Any day, any time'],
                ['Scheduled', scheduledAt ? `${formatInZone(new Date(scheduledAt), scheduleZone)} (${zoneLabel(scheduleZone)})` : 'Not scheduled'],
              ].map(([label, value]) => (
                <div key={label} className="flex gap-3 px-3 py-2">
                  <dt className="w-28 shrink-0 text-muted">{label}</dt>
                  <dd className="text-ink min-w-0 break-words">{value}</dd>
                </div>
              ))}
            </dl>

            {blocker && (
              <div
                role="alert"
                className="px-3 py-2.5 rounded-lg text-xs"
                style={{
                  background: 'rgba(245,158,11,0.1)',
                  border: '1px solid rgba(245,158,11,0.3)',
                  color: 'rgb(var(--color-warning))',
                }}
              >
                <p>{blocker}</p>
                <div className="mt-3 flex flex-wrap gap-3 items-center">
                  {conflicts?.batches.map(other => (
                    <a className="underline" key={other.id} href={'/batches/' + other.id}>View {other.name}</a>
                  ))}
                  {conflicts?.canExclude && <Button size="sm" variant="secondary" loading={excluding}
                    onClick={() => void excludeConflicts()}>Exclude overlapping recipients ({conflicts.ids.length})</Button>}
                  <Button size="sm" variant="ghost" disabled={isValidating || excluding}
                    onClick={() => void refreshReview()}>Check again</Button>
                </div>
              </div>
            )}

            <ol className="rounded-lg border border-border divide-y divide-border text-xs">
              {sequence.map((entry, index) => (
                <li key={entry.id ?? index} className="px-3 py-2">
                  <p className="text-muted text-xs">
                    Step {index + 1}
                    {index === 0
                      ? ' · at the scheduled time'
                      : ` · ${entry.delayDays ?? 3} days after the previous accepted send`}
                  </p>
                  <p className="text-ink break-words">{entry.subject || '—'}</p>
                </li>
              ))}
            </ol>

            <p className="text-xs text-muted">
              Approving marks this batch as scheduled and freezes this sequence. Until you press the
              button below, nothing is approved and nothing will be sent. Editing the sequence
              afterwards requires approving it again before any unsent step goes out.
            </p>

            <ReplyTrackingNotice senderId={senderAccountId} />
            <Button
              onClick={() => void approve()}
              loading={approving || saving}
              disabled={blocked || !subject.trim() || !body.trim() || !chosenSender?.isActive || !scheduledAt || !validWindow}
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
