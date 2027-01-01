'use client'

import useSWR from 'swr'
import { getRepliesCount } from '@/lib/client/leads'

export function ReplyCountBadge() {
  const { data } = useSWR('replies-count', getRepliesCount, {
    refreshInterval: 60_000, // re-poll every minute
  })

  const count = data?.data?.count ?? 0
  if (count === 0) return null

  return (
    <span className="ml-auto inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-xs font-semibold bg-[#efecff] text-accent leading-none">
      {count > 99 ? '99+' : count}
    </span>
  )
}
