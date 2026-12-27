'use client'

/**
 * Sends whose provider outcome was never resolved.
 *
 * No blind retry: the message may already have been delivered. An admin may
 * resolve an attempt only with provider evidence and an audit note
 * (accepted / proven not sent); anything else stays held here.
 */
import useSWR from 'swr'
import { format } from 'date-fns'
import { Pagination } from '@/components/ui/Pagination'
import { Spinner } from '@/components/ui/Spinner'
import { listUncertainSends, resolveUncertainSend } from '@/lib/client/emails'
import toast from 'react-hot-toast'
import { useState } from 'react'

export function UncertainSends() {
  const [page, setPage] = useState(1)
  const [resolving, setResolving] = useState<string | null>(null)

  async function resolve(id: string, resolution: 'ACCEPTED' | 'NOT_SENT') {
    const note = window.prompt(
      resolution === 'ACCEPTED'
        ? 'Evidence that Gmail accepted this message (required, recorded in the audit log):'
        : 'Evidence that Gmail did NOT accept this message (required, recorded in the audit log). Absence from search alone is not proof:',
    )
    if (!note || note.trim().length < 10) {
      if (note !== null) toast.error('An evidence note of at least 10 characters is required.')
      return
    }
    setResolving(id)
    const { error: err } = await resolveUncertainSend(id, resolution, note.trim())
    setResolving(null)
    if (err) {
      toast.error(err)
      return
    }
    toast.success(resolution === 'ACCEPTED' ? 'Marked as accepted.' : 'Marked as not sent; the step can be queued again.')
    void mutate()
  }
  const { data, isLoading, error, mutate } = useSWR(['uncertain-sends', page], () =>
    listUncertainSends(page, 20),
  )

  const items = data?.data?.items ?? []
  const pagination = data?.data?.pagination
  const failed = Boolean(error) || Boolean(data?.error)

  // The usual case — nothing unresolved — renders nothing at all. The
  // explanation and table only appear when there is something a person has
  // to look at.
  if (isLoading) {
    return (
      <p role="status" className="flex items-center gap-2 text-xs text-muted mb-4">
        <Spinner size="sm" /> Checking sends awaiting reconciliation…
      </p>
    )
  }
  if (failed) {
    return (
      <p className="text-xs text-danger mb-4" role="alert">
        Could not load sends awaiting reconciliation.
      </p>
    )
  }
  if (items.length === 0 && (pagination?.page ?? 1) === 1) {
    return null
  }

  return (
    <section aria-labelledby="uncertain-heading" className="space-y-4 mb-6">
      <div>
        <h2 id="uncertain-heading" className="text-lg font-semibold text-ink">
          Awaiting reconciliation
        </h2>
        <p className="text-sm text-muted mt-1">
          Delivery could not be confirmed for these messages: the provider call
          did not complete cleanly, so we do not know whether they were accepted. They are held here rather than
          retried: sending again could deliver a second copy to a real person.
        </p>
      </div>

      <div
        className="rounded-lg px-4 py-3 text-xs leading-relaxed"
        style={{
          background: 'rgba(245,158,11,0.08)',
          border: '1px solid rgba(245,158,11,0.22)',
          color: 'rgb(var(--color-warning))',
        }}
      >
        <p className="font-semibold mb-1.5">How to resolve one</p>
        <ol className="list-decimal ml-4 space-y-1">
          <li>
            Look the attempt up in your email provider&apos;s own delivery records
            using the message or idempotency identifier shown below.
          </li>
          <li>
            Absence from a provider search does <strong>not</strong> prove the
            message was never accepted — indexing lags, and searches can be
            scoped more narrowly than you expect.
          </li>
          <li>
            Until you have reliable evidence, leave the attempt as it is. Its
            reserved sending capacity stays held on purpose, so the daily limit
            cannot be exceeded by a message that may already have gone out.
          </li>
          <li>
            Resolve only with that evidence, using the buttons on the row and
            recording what you found. &ldquo;Proven not sent&rdquo; releases the
            held capacity and lets the sequence queue the step again;
            &ldquo;Accepted&rdquo; records the send and continues follow-ups.
          </li>
        </ol>
      </div>

      {items.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-xs">
            <caption className="sr-only">
              Sends whose provider outcome is unknown, awaiting manual reconciliation
            </caption>
            <thead>
              <tr
                className="text-left"
                style={{ background: 'rgb(var(--color-border))' }}
              >
                <th scope="col" className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Lead</th>
                <th scope="col" className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Owner</th>
                <th scope="col" className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Sender</th>
                <th scope="col" className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Attempted</th>
                <th scope="col" className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Identifiers</th>
                <th scope="col" className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Detail</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id} className="border-t border-border align-top">
                  <td className="px-3 py-2.5">
                    <span className="text-ink">{row.leadName ?? '—'}</span>
                    <span className="block text-accent font-mono text-xs">{row.to}</span>
                    {row.leadCompany && (
                      <span className="block text-muted text-xs">{row.leadCompany}</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-ink">
                    {row.ownerName ?? '—'}
                    {row.actingUserName && row.actingUserName !== row.ownerName && (
                      <span className="block text-muted text-xs">
                        sent by {row.actingUserName}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-ink">
                    {row.senderName ?? '—'}
                    {row.senderEmail && (
                      <span className="block text-muted text-xs font-mono">
                        {row.senderEmail}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-muted font-mono text-xs whitespace-nowrap">
                    {format(new Date(row.attemptedAt), 'MMM d, HH:mm')}
                    <span className="block">{row.provider ?? 'provider unknown'}</span>
                    <span className="block">
                      {row.claimState === 'ABANDONED'
                        ? 'interrupted while sending'
                        : 'delivery could not be confirmed'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs text-muted break-all max-w-[220px]">
                    {row.providerMessageId ? (
                      <span className="block">msg: {row.providerMessageId}</span>
                    ) : (
                      <span className="block italic">no provider message id</span>
                    )}
                    {row.rfcMessageId && <span className="block">message-id: &lt;{row.rfcMessageId}&gt;</span>}
                    {row.idempotencyKey && <span className="block">key: {row.idempotencyKey}</span>}
                  </td>
                  <td className="px-3 py-2.5">
                    <a
                      href={`/outreach?tab=email-history&highlight=${row.id}`}
                      className="text-accent hover:underline"
                    >
                      View attempt
                    </a>
                    {row.batchId && (
                      <a
                        href={`/batches/${row.batchId}`}
                        className="block text-accent hover:underline"
                      >
                        Batch step {row.batchStepNumber ?? '—'}
                      </a>
                    )}
                    <span className="mt-2 flex flex-col gap-1">
                      <button
                        type="button"
                        disabled={resolving === row.id}
                        onClick={() => void resolve(row.id, 'ACCEPTED')}
                        className="text-left text-accent hover:underline disabled:opacity-50"
                      >
                        Evidence: accepted
                      </button>
                      <button
                        type="button"
                        disabled={resolving === row.id}
                        onClick={() => void resolve(row.id, 'NOT_SENT')}
                        className="text-left text-accent hover:underline disabled:opacity-50"
                      >
                        Evidence: not sent
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pagination && pagination.totalPages > 1 && (
        <Pagination
          page={pagination.page}
          totalPages={pagination.totalPages}
          total={pagination.total}
          limit={pagination.limit}
          onChange={setPage}
        />
      )}
    </section>
  )
}
