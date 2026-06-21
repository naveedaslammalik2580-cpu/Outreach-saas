'use client'

import { formatDistanceToNow, format } from 'date-fns'
import useSWR from 'swr'
import { getLeadReplyContent, type LeadReplyEntry } from '@/lib/client/leads'

interface Props {
  leadId: string
}

/**
 * Displays stored inbound reply bodies for a lead.
 * ADMIN-ONLY: only render this component when useAuth().isAdmin is true.
 * The server enforces a 403 for non-admins regardless of whether the UI shows it.
 *
 * Security contract:
 * - Bodies are rendered inside <pre> as plain text — NEVER via dangerouslySetInnerHTML.
 * - No HTML is stored or rendered anywhere in this component.
 */
export function LeadReplyPanel({ leadId }: Props) {
  const { data, isLoading, error } = useSWR<{ success: boolean; data: LeadReplyEntry[] }>(
    `lead-replies-${leadId}`,
    () => getLeadReplyContent(leadId),
    { revalidateOnFocus: false },
  )

  if (isLoading) {
    return (
      <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card p-6 animate-pulse">
        <div className="h-4 bg-bg3 rounded w-1/4 mb-3" />
        <div className="h-3 bg-bg3 rounded w-1/2 mb-2" />
        <div className="h-3 bg-bg3 rounded w-3/4" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="bg-[#111118] border border-[rgba(255,255,255,0.07)] rounded-card p-6">
        <p className="text-sm text-danger">Failed to load reply content.</p>
      </div>
    )
  }

  const replies = data?.data ?? []
  if (replies.length === 0) return null

  return (
    <section
      className="bg-[#111118] border border-[rgba(16,185,129,0.25)] rounded-card p-6"
      aria-label="Inbound reply content (admin only)"
    >
      <header className="flex items-center gap-2 mb-5">
        <span className="w-2 h-2 rounded-full bg-success flex-shrink-0" aria-hidden="true" />
        <h2 className="text-sm font-bold text-[#f0f0f8]">
          {replies.length === 1 ? 'Reply' : `Replies (${replies.length})`}
        </h2>
        <span className="ml-1 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-[rgba(239,68,68,0.1)] text-danger border border-[rgba(239,68,68,0.2)]">
          Admin only
        </span>
      </header>

      <div className="space-y-6">
        {replies.map((reply, idx) => (
          <ReplyEntry key={reply.id} reply={reply} index={idx} total={replies.length} />
        ))}
      </div>
    </section>
  )
}

function ReplyEntry({
  reply,
  index,
  total,
}: {
  reply: LeadReplyEntry
  index: number
  total: number
}) {
  const receivedDate = new Date(reply.receivedAt)

  return (
    <article
      className={`${index < total - 1 ? 'border-b border-[rgba(255,255,255,0.07)] pb-6' : ''}`}
    >
      {/* Metadata */}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs mb-4">
        <dt className="text-muted font-bold uppercase tracking-wider pt-0.5">From</dt>
        <dd className="text-accent font-mono break-all">{reply.fromEmail}</dd>

        {reply.subject && (
          <>
            <dt className="text-muted font-bold uppercase tracking-wider pt-0.5">Subject</dt>
            {/*
              Subject is rendered as plain text in a <dd> — NOT as HTML.
              Even if a subject contains angle brackets they will be escaped by React.
            */}
            <dd className="text-[#f0f0f8] break-words">{reply.subject}</dd>
          </>
        )}

        <dt className="text-muted font-bold uppercase tracking-wider pt-0.5">Received</dt>
        <dd
          className="text-muted"
          title={format(receivedDate, 'PPpp')}
        >
          {formatDistanceToNow(receivedDate, { addSuffix: true })}
        </dd>
      </dl>

      {/*
        PLAIN TEXT ONLY — rendered inside <pre> with whitespace-pre-wrap.
        React escapes all characters by default; no dangerouslySetInnerHTML is used.
        A script tag in the reply body would appear as literal text "＜script＞", not execute.
      */}
      <pre className="text-sm text-[#f0f0f8] whitespace-pre-wrap break-words font-mono leading-relaxed bg-bg3 rounded-lg p-4 max-h-72 overflow-y-auto border border-[rgba(255,255,255,0.07)]">
        {reply.bodyText || (
          <span className="text-muted italic" aria-label="No body content">
            (no body content)
          </span>
        )}
      </pre>
    </article>
  )
}
