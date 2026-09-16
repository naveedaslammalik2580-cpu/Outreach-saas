'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import useSWR from 'swr'
import { format } from 'date-fns'
import { DashboardLayout } from '@/components/layout/DashboardLayout'
import { PageHeader } from '@/components/ui/PageHeader'
import { UncertainSends } from '@/components/emails/UncertainSends'
import { Badge } from '@/components/ui/Badge'
import { Table, type Column } from '@/components/ui/Table'
import { EmptyState } from '@/components/ui/EmptyState'
import { useAuth } from '@/lib/context/auth-context'
import { listEmails } from '@/lib/client/emails'
import { getMembers, MEMBERS_KEY } from '@/lib/client/workspace'
import { STATUS_POLLING } from '@/lib/client/polling'

const COLUMNS: Column<Record<string, unknown>>[] = [
  { key: 'sentBy', header: 'Sent by' },
  { key: 'to', header: 'To' },
  { key: 'subject', header: 'Subject' },
  { key: 'status', header: 'Status' },
  { key: 'sentAt', header: 'Sent' },
]

const emailStatusBadge = (status: string) => {
  const map: Record<string, 'info' | 'warning' | 'success' | 'danger' | 'neutral'> = {
    SENT: 'info', DELIVERED: 'success', OPENED: 'success', REPLIED: 'success',
    CLICKED: 'info', BOUNCED: 'danger', FAILED: 'danger', PENDING: 'neutral',
  }
  return <Badge variant={map[status] ?? 'neutral'} label={status} />
}

export default function EmailsPage() {
  const router = useRouter()
  const { loading, isAdmin } = useAuth()
  const [userFilter, setUserFilter] = useState('')

  useEffect(() => {
    if (!loading && !isAdmin) {
      router.replace('/dashboard')
    }
  }, [loading, isAdmin, router])

  const { data: membersData } = useSWR(isAdmin ? MEMBERS_KEY : null, getMembers)

  // Admin-only data: not requested at all for a member, who is being redirected.
  const { data, error, isLoading } = useSWR(
    isAdmin ? ['admin-emails', userFilter] : null,
    () => listEmails(200, undefined, userFilter || undefined),
    STATUS_POLLING,
  )

  if (loading) return null
  if (!isAdmin) return null

  const emails = data?.data?.items ?? []

  const tableRows = emails.map((e) => ({
    id: e.id,
    sentBy: e.sentBy?.name ?? '—',
    to: <span className="text-accent font-mono text-xs">{e.to}</span>,
    subject: <span className="truncate max-w-[200px] block">{e.subject}</span>,
    status: emailStatusBadge(e.status),
    sentAt: format(new Date(e.createdAt), 'MMM d, HH:mm'),
  })) as Record<string, unknown>[]

  return (
    <DashboardLayout title="Emails">
      <PageHeader title="Emails" subtitle="All emails sent across your team" />

      {/*
        Attempts whose provider outcome is unknown. Kept on this page rather
        than hidden in settings, because it is email history that needs a
        person's judgement. Admin-only, like the rest of this page.
      */}
      <div className="mb-6">
        <UncertainSends />
      </div>

      <div className="flex flex-col sm:flex-row gap-3 mb-5">
        <select
          aria-label="Filter email history by member"
          value={userFilter}
          onChange={(e) => setUserFilter(e.target.value)}
          className="px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink outline-none focus:border-accent cursor-pointer min-h-[44px] md:min-h-0"
        >
          <option value="">All users</option>
          {(membersData?.data ?? []).map((m) => (
            <option key={m.id} value={m.id}>{m.name}</option>
          ))}
        </select>
      </div>

      {error && <p className="text-danger text-sm mb-4">Failed to load emails.</p>}

      {!isLoading && !error && tableRows.length === 0 ? (
        <EmptyState
          icon="📬"
          title="No emails yet"
          description="Emails sent through campaigns and manual sends will appear here."
        />
      ) : (
        <Table
          columns={COLUMNS}
          data={tableRows}
          loading={isLoading}
          emptyMessage="No emails found."
        />
      )}
    </DashboardLayout>
  )
}
