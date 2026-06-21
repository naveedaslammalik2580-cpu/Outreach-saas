import {
  ExportPayload,
  buildSummary,
  buildFilename,
  buildGeneratedLine,
} from "./export.types";

// Escapes a single CSV cell value.
function cell(val: string | number): string {
  const s = String(val);
  return s.includes(",") || s.includes('"') || s.includes("\n")
    ? `"${s.replace(/"/g, '""')}"`
    : s;
}

// Joins an array of values into one CSV row string.
function row(...values: (string | number)[]): string {
  return values.map(cell).join(",");
}

export function exportCsv({ dateRange, teamData, campaigns }: ExportPayload): void {
  const summary = buildSummary(teamData);
  const lines: string[] = [];

  // ── Title block ────────────────────────────────────────────────────────────
  lines.push(row("OUTREACH DASHBOARD - TEAM REPORT"));
  lines.push(row(`Date Range: ${dateRange}`));
  lines.push(row(`Generated: ${buildGeneratedLine()}`));
  lines.push("");

  // ── Executive Summary ──────────────────────────────────────────────────────
  lines.push(row("=== EXECUTIVE SUMMARY ==="));
  lines.push("");
  lines.push(row("Metric", "Value"));
  lines.push(row("Total Emails Sent",  summary.totalEmails));
  lines.push(row("Total Replies",      summary.totalReplies));
  lines.push(row("Total Meetings",     summary.totalMeetings));
  lines.push(row("Average Reply Rate", summary.avgReplyRate));
  lines.push(row("Top Performer",      summary.topPerformer));
  lines.push("");

  // ── Team Performance ───────────────────────────────────────────────────────
  lines.push(row("=== TEAM PERFORMANCE ==="));
  lines.push("");
  lines.push(row("Rep Name", "Emails Sent", "Replies", "Meetings", "Reply Rate", "Status"));
  teamData.forEach((m) => {
    lines.push(row(m.name, m.emails, m.replies, m.meetings, m.rate, m.status));
  });
  lines.push("");

  // ── Campaigns ─────────────────────────────────────────────────────────────
  lines.push(row("=== CAMPAIGNS ==="));
  lines.push("");
  lines.push(row("Campaign", "Leads", "Emails Sent", "Replies", "Reply Rate", "Status"));
  campaigns.forEach((c) => {
    lines.push(row(c.name, c.leads, c.sent, c.replies, c.rate, c.status));
  });

  // ── Trigger download ───────────────────────────────────────────────────────
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  a.href     = url;
  a.download = buildFilename("csv");
  a.click();
  URL.revokeObjectURL(url);
}
