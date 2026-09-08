'use client'

/**
 * Logs a reply that arrived outside the product — a phone call, a forward, a
 * message on another channel.
 *
 * Recorded as a manual entry attributed to whoever logged it, so it is never
 * mistaken for mail the provider actually delivered and matched. Like a real
 * reply, it stops the lead's remaining cold-outreach steps.
 */
import { useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { recordExternalReply, type Lead } from '@/lib/client/leads'
import toast from 'react-hot-toast'

interface Props {
  isOpen: boolean
  onClose: () => void
  lead: Lead
  onSuccess?: () => void
}

const FIELD =
  'w-full rounded-lg bg-[#18181f] border border-[rgba(255,255,255,0.1)] text-[#f0f0f8] px-3 py-2 text-sm outline-none focus:border-accent'

export function RecordExternalReplyModal({ isOpen, onClose, lead, onSuccess }: Props) {
  const [bodyText, setBodyText] = useState('')
  const [subject, setSubject] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit() {
    setError('')
    if (!bodyText.trim()) { setError('Write down what they said.'); return }

    setSaving(true)
    const { error: err } = await recordExternalReply(lead.id, {
      bodyText: bodyText.trim(),
      subject: subject.trim() || undefined,
    })
    setSaving(false)
    if (err) { setError(err); return }

    toast.success('External reply recorded')
    setBodyText('')
    setSubject('')
    onSuccess?.()
    onClose()
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Record an external reply" size="md">
      <div className="space-y-4">
        <p className="rounded-lg bg-[rgba(245,158,11,0.08)] border border-[rgba(245,158,11,0.25)] px-3 py-2 text-xs text-[#fbbf24]">
          This is a manual note, not a provider-confirmed email. It is stored as recorded by you,
          and it will stop any remaining automated steps for {lead.firstName}.
        </p>

        <div>
          <label htmlFor="external-subject" className="block text-xs text-muted mb-1">
            Subject (optional)
          </label>
          <input
            id="external-subject"
            className={FIELD}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Re: your message"
          />
        </div>

        <div>
          <label htmlFor="external-body" className="block text-xs text-muted mb-1">
            What did they say?
          </label>
          <textarea
            id="external-body"
            className={FIELD}
            rows={6}
            value={bodyText}
            onChange={(e) => setBodyText(e.target.value)}
            placeholder="Called back and asked for pricing…"
          />
        </div>

        {error && (
          <div role="alert" className="rounded-lg bg-[rgba(239,68,68,0.08)] border border-[rgba(239,68,68,0.25)] px-3 py-2 text-xs text-[#f87171]">
            {error}
          </div>
        )}

        <div className="flex gap-3">
          <Button variant="ghost" onClick={onClose} className="flex-1">Cancel</Button>
          <Button loading={saving} onClick={() => void submit()} className="flex-1">
            Record reply
          </Button>
        </div>
      </div>
    </Modal>
  )
}
