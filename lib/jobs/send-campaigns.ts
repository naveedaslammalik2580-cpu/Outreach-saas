/**
 * Retired with legacy Campaigns (2026-12-20).
 *
 * This job dispatched ACTIVE campaigns every five minutes. It is no longer
 * in the job registry or schedule, and the manual-run route rejects its
 * name, so nothing can trigger it. The file is kept as a stub because the
 * push tooling cannot delete files; it exports nothing and sends nothing.
 * Campaign and CampaignLead tables are intentionally kept.
 */
export {}
