import { errorResponse } from './response'

// Old clients must never silently turn campaign requests into batch sends.
export function retiredCampaigns() {
  return errorResponse('Campaigns are retired. Use Batches in Outreach.', 410)
}
