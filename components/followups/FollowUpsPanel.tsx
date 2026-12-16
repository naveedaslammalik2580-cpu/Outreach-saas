'use client'

import { AutomatedStepsList } from '@/components/followups/AutomatedStepsList'

/**
 * The Follow-ups tab of the Outreach page: automated sequence emails only.
 * Manual tasks live on the Dashboard (MyTasksPanel) — they are a different
 * thing and mixing them here confused the page.
 */
export function FollowUpsPanel() {
  return <AutomatedStepsList />
}
