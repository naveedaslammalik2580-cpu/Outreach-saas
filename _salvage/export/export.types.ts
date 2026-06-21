// ─── Shared types used by both export utilities ───────────────────────────────

export type DateRange = "This Week" | "This Month" | "Last Month" | "Last 3 Months";

export interface TeamMember {
  name: string;
  emails: number;
  replies: number;
  meetings: number;
  rate: string;
  status: string;
}

export interface Campaign {
  name: string;
  leads: number;
  sent: number;
  replies: number;
  rate: string;
  status: string;
}

export interface ExportPayload {
  dateRange: DateRange;
  teamData: TeamMember[];
  campaigns: Campaign[];
}

export interface ExportSummary {
  totalEmails: number;
  totalReplies: number;
  totalMeetings: number;
  avgReplyRate: string;
  topPerformer: string;
}

// ─── Shared helpers ───────────────────────────────────────────────────────────

export function buildSummary(teamData: TeamMember[]): ExportSummary {
  const totalEmails   = teamData.reduce((s, m) => s + m.emails,   0);
  const totalReplies  = teamData.reduce((s, m) => s + m.replies,  0);
  const totalMeetings = teamData.reduce((s, m) => s + m.meetings, 0);
  const avgReplyRate  = totalEmails > 0
    ? ((totalReplies / totalEmails) * 100).toFixed(1) + "%"
    : "0%";
  const top = [...teamData].sort(
    (a, b) => parseFloat(b.rate) - parseFloat(a.rate)
  )[0];
  const topPerformer = top ? `${top.name} (${top.rate})` : "N/A";

  return { totalEmails, totalReplies, totalMeetings, avgReplyRate, topPerformer };
}

export function buildFilename(ext: string): string {
  const now   = new Date();
  const month = now.toLocaleString("en-US", { month: "long" }).toLowerCase();
  const year  = now.getFullYear();
  return `team-report-${month}-${year}.${ext}`;
}

export function buildGeneratedLine(): string {
  return new Date().toLocaleDateString("en-US", {
    month: "long",
    day:   "numeric",
    year:  "numeric",
  });
}
