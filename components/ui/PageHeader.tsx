'use client'

import { useEffect } from 'react'
import { usePageHeaderSlot } from '@/components/layout/page-header-context'

interface PageHeaderProps {
  title: string
  subtitle?: string
  actions?: React.ReactNode
}

/**
 * The page's title and subtitle live in the top bar row (registered into
 * DashboardLayout's header slot), so content starts immediately under the
 * bar with no empty space at the top of the page. Only the action buttons
 * render here, in one compact row, and only when the page has any.
 */
export function PageHeader({ title, subtitle, actions }: PageHeaderProps) {
  const register = usePageHeaderSlot()

  useEffect(() => {
    if (!register) return
    register({ title, subtitle })
    return () => register(null)
  }, [register, title, subtitle])

  if (!register) {
    // Outside DashboardLayout there is no top bar to hold the title.
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex items-baseline gap-3 min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-ink truncate">{title}</h1>
          {subtitle && <p className="text-sm text-muted truncate">{subtitle}</p>}
        </div>
        {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      </div>
    )
  }

  if (!actions) return null
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 mb-4">{actions}</div>
  )
}
