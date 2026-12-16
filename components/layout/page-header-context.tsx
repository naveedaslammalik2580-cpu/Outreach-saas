'use client'

import { createContext, useContext } from 'react'

export interface PageHeaderContent {
  title: string
  subtitle?: string
}

/**
 * Lets a page's <PageHeader> put its title and subtitle into the top bar
 * row instead of taking a separate block at the top of the content, so
 * every page's content starts immediately under the bar. DashboardLayout
 * owns the slot; PageHeader registers into it.
 */
export const PageHeaderSlotContext = createContext<((header: PageHeaderContent | null) => void) | null>(null)

export function usePageHeaderSlot() {
  return useContext(PageHeaderSlotContext)
}
