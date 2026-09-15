'use client'

import { formatDistanceToNow, format } from 'date-fns'
import useSWR from 'swr'
import { useAuth } from '@/lib/context/auth-context'
import { getLeadReplyContent, type LeadReplyEntry } from '@/lib/client/leads'

interface Props {
  leadId: string
}

/**
 * Displays stored inbound reply bodies for a lead.
 * Visible to the lead owner and workspace admins; the API enforces access.
 *
 * Security contract:
 * - Bodies are rendered inside <pre> as plain text — NEVER via dangerouslySetInnerHTML.
 * - No HTML is stored or rendered anywhere in this component.
 */
export function LeadReplyPanel({ leadId }: Props) {
  const { user } = useAuth()
  const { data, isLoading, error } = useSWR(
    user ? ['lead-replies', user.id, leadId] : null,
    () => getLeadReplyContent(leadId),
    { revalidateOnFocus: false },
  )

  if (isLoading) {
    return (
      <div className="bg-bg2 border border-border rounded-card p-6 animate-pulse">
        <div className="h-4 bg-bg3 rounded w-1/4 mb-3" />
        <div className="h-3 bg-bg3 rounded w-1/2 mb-2" />
        <div className="h-3 bg-bg3 rounded w-3/4" />
      </div>
    )
  }

  if (error || data?.error) {
    return (
      <div className="bg-bg2 border border-border rounded-card p-6">
        <p className="text-sm text-danger">Failed to load reply content.</p>
      </div>
    )
  }

  const replies = data?.data ?? []
  if (replies.length === 0) return <p className="text-sm text-muted" role="status">No stored reply content is available for this lead.</p>

  return (
    <section
      className="bg-bg2 border border-[rgba(16,185,129,0.25)] rounded-card p-6"
      aria-label="Inbound reply content"
    >
      <header className="flex items-center gap-2 mb-5">
        <span className="w-2 h-2 rounded-full bg-success flex-shrink-0" aria-hidden="true" />
        <h2 className="text-lg font-semibold text-ink">
          {replies.length === 1 ? 'Reply' : `Replies (${replies.length})`}
        </h2>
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
      className={`${index < total - 1 ? 'border-b border-border pb-6' : ''}`}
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
            <dd className="text-ink break-words">{reply.subject}</dd>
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
      <pre className="text-sm text-ink whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-mono leading-relaxed bg-bg3 rounded-lg p-4 max-h-72 overflow-y-auto border border-border">
        {reply.bodyText || (
          <span className="text-muted italic" aria-label="No body content">
            (no body content)
          </span>
        )}
      </pre>
    </article>
  )
}
