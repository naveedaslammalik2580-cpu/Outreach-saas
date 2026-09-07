'use client'

import { useState, useEffect, useMemo } from 'react'
import useSWR from 'swr'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { listSenderAccounts } from '@/lib/client/senderAccounts'
import { listTemplates } from '@/lib/client/templates'
import { sendLeadEmail } from '@/lib/client/leads'
import { renderEmailTemplate } from '@/lib/email/renderTemplate'
import type { Lead } from '@/lib/client/leads'
import toast from 'react-hot-toast'

interface Props {
  isOpen: boolean
  onClose: () => void
  lead: Lead
  onSuccess?: () => void
}

export function SendEmailModal({ isOpen, onClose, lead, onSuccess }: Props) {
  const [senderAccountId, setSenderAccountId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  const { data: saRes } = useSWR(isOpen ? 'sender-accounts-list' : null, listSenderAccounts)
  const { data: tplRes } = useSWR(isOpen ? 'templates-list-100' : null, () => listTemplates(1, 100))

  const senderAccounts = useMemo(() => saRes?.data?.items ?? [], [saRes?.data?.items])
  const templates = useMemo(() => tplRes?.data?.items ?? [], [tplRes?.data?.items])

  // Default to first sender account once loaded
  useEffect(() => {
    if (senderAccounts.length > 0 && !senderAccountId) {
      setSenderAccountId(senderAccounts[0]!.id)
    }
  }, [senderAccounts, senderAccountId])

  // Reset fields when modal opens/closes
  useEffect(() => {
    if (isOpen) {
      setTemplateId('')
      setSubject('')
      setBody('')
      setError('')
    } else {
      setSenderAccountId('')
    }
  }, [isOpen])

  function handleTemplateChange(id: string) {
    setTemplateId(id)
    if (!id) { setSubject(''); setBody(''); return }
    const tpl = templates.find((t) => t.id === id)
    if (!tpl) return
    const rendered = renderEmailTemplate(tpl, lead)
    setSubject(rendered.subject)
    setBody(rendered.body)
  }

  async function handleSend() {
    setError('')
    if (!senderAccountId) { setError('Please select a sender account.'); return }
    if (!subject.trim()) { setError('Subject is required.'); return }
    if (!body.trim()) { setError('Body is required.'); return }

    setSending(true)
    const { error: err } = await sendLeadEmail(lead.id, { senderAccountId, subject, body })
    setSending(false)

    if (err) { setError(err); return }

    toast.success(`Email sent to ${lead.firstName} ${lead.lastName}`)
    onSuccess?.()
    onClose()
  }

  const isBounced = lead.emailStatus === 'bounced' || lead.emailStatus === 'complained'

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Send Email — ${lead.firstName} ${lead.lastName}`} size="lg">
      <div className="space-y-4">

        {isBounced && (
          <div className="rounded-lg bg-[rgba(239,68,68,0.08)] border border-[rgba(239,68,68,0.2)] px-4 py-3 text-sm text-[#f87171]">
            ⚠ This address previously {lead.emailStatus === 'complained' ? 'marked your email as spam' : 'bounced'} — sending may fail.
          </div>
        )}

        {/* To — read-only */}
        <div className="flex flex-col gap-1.5">
          <label className="text-[11px] font-bold text-muted uppercase tracking-wider">To</label>
          <div className="px-3 py-2.5 rounded-lg text-sm bg-[#0d0d14] border border-[rgba(255,255,255,0.07)] text-[#f0f0f8] font-mono select-all">
            {lead.email}
          </div>
        </div>

        {/* From */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="send-email-from" className="text-xs font-bold text-muted uppercase tracking-wider">From</label>
          {senderAccounts.length === 0 ? (
            <p className="text-sm text-muted">
              No sender accounts yet —{' '}
              <a href="/sender-accounts" className="text-accent hover:underline">add one first</a>.
            </p>
          ) : (
            <select
              id="send-email-from"
              value={senderAccountId}
              onChange={(e) => setSenderAccountId(e.target.value)}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-[#18181f] border border-[rgba(255,255,255,0.07)] text-[#f0f0f8] outline-none focus:border-accent cursor-pointer"
            >
              {senderAccounts.map((sa) => (
                <option key={sa.id} value={sa.id}>{sa.name} &lt;{sa.email}&gt;</option>
              ))}
            </select>
          )}
        </div>

        {/* Template */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="send-email-template" className="text-xs font-bold text-muted uppercase tracking-wider">Template</label>
          {templates.length === 0 ? (
            <p className="text-sm text-muted">
              No templates yet —{' '}
              <a href="/templates" className="text-accent hover:underline">create one first</a>
              {' '}or write a custom email below.
            </p>
          ) : (
            <select
              id="send-email-template"
              value={templateId}
              onChange={(e) => handleTemplateChange(e.target.value)}
              className="w-full px-3 py-2.5 rounded-lg text-sm bg-[#18181f] border border-[rgba(255,255,255,0.07)] text-[#f0f0f8] outline-none focus:border-accent cursor-pointer"
            >
              <option value="">— blank email —</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          )}
        </div>

        {/* Subject */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="send-email-subject" className="text-xs font-bold text-muted uppercase tracking-wider">Subject</label>
          <input
            id="send-email-subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Enter subject…"
            className="w-full px-3 py-2.5 rounded-lg text-sm bg-[#18181f] border border-[rgba(255,255,255,0.07)] text-[#f0f0f8] placeholder-muted outline-none focus:border-accent"
          />
        </div>

        {/* Body */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="send-email-body" className="text-xs font-bold text-muted uppercase tracking-wider">Body</label>
          <textarea
            id="send-email-body"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Write your email… (supports {{firstName}}, {{company}}, etc.)"
            rows={8}
            className="w-full px-3 py-2.5 rounded-lg text-sm bg-[#18181f] border border-[rgba(255,255,255,0.07)] text-[#f0f0f8] placeholder-muted outline-none focus:border-accent resize-y font-mono"
          />
        </div>

        {error && <p className="text-sm text-danger">{error}</p>}

        <div className="flex gap-3 pt-1">
          <Button variant="ghost" onClick={onClose} className="flex-1" disabled={sending}>
            Cancel
          </Button>
          <Button
            onClick={() => void handleSend()}
            loading={sending}
            disabled={senderAccounts.length === 0}
            className="flex-1"
          >
            Send
          </Button>
        </div>
      </div>
    </Modal>
  )
}
