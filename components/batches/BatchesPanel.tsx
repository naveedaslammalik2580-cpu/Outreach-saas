'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { BatchRows } from './BatchRows'
import useSWR from 'swr'
import { Spinner } from '@/components/ui/Spinner'
import { Pagination } from '@/components/ui/Pagination'
import { listBatches } from '@/lib/client/batches'
import { getMembers, MEMBERS_KEY } from '@/lib/client/workspace'
import { useAuth } from '@/lib/context/auth-context'
import { useBrands } from '@/lib/context/brand-context'
import { useTabActions } from '@/components/ui/TabLayout'
import { Button } from '@/components/ui/Button'
import { XlsxImportModal } from '@/components/leads/import/XlsxImportModal'
import toast from 'react-hot-toast'
import { BATCH_STATES, BATCH_STATE_META } from '@/lib/workflow/types'

const SELECT_STYLE: React.CSSProperties = {
  background: 'rgb(var(--color-bg2))',
  border: '1px solid rgb(var(--color-border))',
  color: 'rgb(var(--color-ink))',
  borderRadius: '0.5rem',
  padding: '0.4rem 0.6rem',
  fontSize: '14px',
  cursor: 'pointer',
  minHeight: '2.25rem',
}

/** The Batches tab of the Outreach page. */
export function BatchesPanel() {
  const { isAdmin } = useAuth()
  const { activeBrand, selectedId, ready } = useBrands()
  const [importOpen, setImportOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => { setSearch(query.trim()); setPage(1) }, 250)
    return () => clearTimeout(timer)
  }, [query, selectedId])
  const [state, setState] = useState('')
  const [userId, setUserId] = useState('')

  const { data, isLoading, mutate } = useSWR(ready ? ['batches', selectedId, page, state, userId, search] : null, () =>
    listBatches({ page, limit: 20, search, state: state || undefined, userId: userId || undefined }),
    { refreshInterval: 30000 },
  )
  const { data: membersRes } = useSWR(isAdmin ? MEMBERS_KEY : null, getMembers)

  // Importing leads is how a batch is created, so the action lives here in
  // the tabs row — the same import modal the Leads page uses.
  const openImport = useCallback(() => {
    if (!activeBrand) { toast.error('Select an active brand before importing'); return }
    setImportOpen(true)
  }, [activeBrand])
  const importButton = useMemo(
    () => <div className="flex items-center gap-4"><a href="/resources?tab=senders" className="text-sm font-medium text-muted hover:text-accent">Mailboxes</a><Button onClick={openImport}><span aria-hidden="true" className="mr-1 text-lg">+</span> Import Leads</Button></div>,
    [openImport],
  )
  useTabActions(importButton)

  const batches = data?.data?.items ?? []
  const pagination = data?.data?.pagination
  const error = data?.error ?? null

  return (
    <>
      <section className="outreach-ledger">
      <div className="flex flex-wrap items-center gap-2 p-4 sm:p-5">
        <div className="mr-auto flex items-center gap-2 max-sm:w-full">
          <h2 className="text-lg font-semibold tracking-tight text-ink">Batches</h2>
          {pagination && <span className="rounded-lg bg-bg3 text-accent px-2 py-0.5 text-xs font-semibold tabular-nums">{pagination.total}</span>}
        </div>
        <label className="relative max-sm:w-full">
          <svg className="absolute left-3 top-2.5 text-muted" width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
          <input aria-label="Search batches" type="search" maxLength={100} placeholder="Search batches" value={query}
            onChange={e => setQuery(e.target.value)} className="h-9 w-full sm:w-48 rounded-lg border border-border bg-bg2 text-sm text-ink pl-9 pr-2 focus:ring-2 focus:ring-accent/20" />
        </label>
        <select
          aria-label="Filter by state"
          value={state}
          onChange={(e) => { setState(e.target.value); setPage(1) }}
          style={SELECT_STYLE}
        >
          <option value="">All states</option>
          {BATCH_STATES.map((s) => (
            <option key={s} value={s}>{BATCH_STATE_META[s].label}</option>
          ))}
        </select>

        {isAdmin && (
          <select
            aria-label="Filter by user"
            value={userId}
            onChange={(e) => { setUserId(e.target.value); setPage(1) }}
            style={SELECT_STYLE}
          >
            <option value="">All users</option>
            {(membersRes?.data ?? []).map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </select>
        )}
      </div>

      {!ready || isLoading ? (
        <div className="flex justify-center py-16" role="status" aria-label="Loading batches">
          <Spinner />
        </div>
      ) : error ? (
        <div role="alert" className="p-4 rounded-lg text-xs text-danger"
          style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
          {error} <button className="underline" onClick={() => void mutate()}>Retry</button>
        </div>
      ) : batches.length === 0 ? (
        <div className="outreach-blank">
          <svg viewBox="0 0 168 104" width="168" height="104" fill="none" aria-hidden="true">
            <ellipse cx="84" cy="91" rx="59" ry="6" fill="currentColor" opacity=".07" />
            <g transform="rotate(-10 84 50)"><rect x="39" y="16" width="82" height="61" rx="10" fill="currentColor" opacity=".13" /></g>
            <rect x="45" y="23" width="82" height="61" rx="10" fill="white" stroke="currentColor" strokeOpacity=".32" />
            <path d="m46 31 34 25q6 5 12 0l34-25M47 79l29-25m49 25L96 54" stroke="currentColor" strokeOpacity=".45" strokeWidth="1.8"/>
            <circle cx="124" cy="71" r="16" fill="currentColor"/><path d="M116 71l5 5 10-11" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            <path d="M28 40v10m-5-5h10m105-30v12m-6-6h12" stroke="currentColor" opacity=".55" strokeWidth="2" strokeLinecap="round"/>
          </svg>
          {state || userId || search ? <>
            <h3>No batches match your filters</h3>
            <Button variant="secondary" onClick={() => { setQuery(''); setSearch(''); setState(''); setUserId(''); setPage(1) }}>Clear filters</Button>
          </> : <>
            <h3>Start your first batch</h3>
            <p>Import your leads, write a sequence and choose when to send. Nothing goes out until you approve it.</p>
            <Button onClick={openImport}>Import leads</Button>
          </>}
        </div>
      ) : (
        <BatchRows batches={batches} isAdmin={isAdmin} />
      )}
      </section>

      <XlsxImportModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        onSuccess={() => void mutate()}
      />

      {pagination && pagination.totalPages > 1 && (
        <div className="mt-4">
          <Pagination page={pagination.page} totalPages={pagination.totalPages}
            total={pagination.total} limit={pagination.limit} onChange={setPage} />
        </div>
      )}
    </>
  )
}
