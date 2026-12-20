import { redirect } from 'next/navigation'

/**
 * Legacy Campaigns is retired (2026-12-20). Campaign data and EmailLog
 * history are kept in the database; the UI now lives in Batches.
 */
export default function CampaignDetailPage() {
  redirect('/outreach?tab=batches')
}
