'use client'

/**
 * Sends whose provider outcome was never resolved.
 *
 * Deliberately read-only. There is no "Retry", "Mark failed" or "Release quota"
 * button, because none of those is safe without evidence of what the provider
 * actually did — the message may already have been delivered, and acting on a
 * guess risks a duplicate to a real person.
 */
import useSWR from 'swr'
import { format } from 'date-fns'
import { Pagination } from '@/components/ui/Pagination'
import { Spinner } from '@/components/ui/Spinner'
import { listUncertainSends } from '@/lib/client/emails'
import { useState } from 'react'

export function UncertainSends() {
  const [page, setPage] = useState(1)
  const { data, isLoading, error } = useSWR(['uncertain-sends', page], () =>
    listUncertainSends(page, 20),
  )

  const items = data?.data?.items ?? []
  const pagination = data?.data?.pagination
  const failed = Boolean(error) || Boolean(data?.error)

  // The usual case — nothing unresolved — is one quiet line. The explanation
  // and table only appear when there is something a person has to look at.
  if (isLoading) {
    return (
      <p role="status" className="flex items-center gap-2 text-xs text-muted">
        <Spinner size="sm" /> Checking sends awaiting reconciliation…
      </p>
    )
  }
  if (failed) {
    return (
      <p className="text-xs text-danger" role="alert">
        Could not load sends awaiting reconciliation.
      </p>
    )
  }
  if (items.length === 0 && (pagination?.page ?? 1) === 1) {
    return <p className="text-xs text-muted">✓ All sends resolved</p>
  }

  return (
    <section aria-labelledby="uncertain-heading" className="space-y-4">
      <div>
        <h2 id="uncertain-heading" className="text-lg font-semibold text-ink">
          Awaiting reconciliation
        </h2>
        <p className="text-sm text-muted mt-1">
          The provider call for these messages did not complete cleanly, so we do
          not know whether they were accepted. They are held here rather than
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
            There is no automated reconciliation in this release. Resolving an
            attempt is a deliberate operator action, and a resend is only safe
            where the provider guarantees replay for the same idempotency key.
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
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs text-muted break-all max-w-[220px]">
                    {row.providerMessageId ? (
                      <span className="block">msg: {row.providerMessageId}</span>
                    ) : (
                      <span className="block italic">no provider message id</span>
                    )}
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
