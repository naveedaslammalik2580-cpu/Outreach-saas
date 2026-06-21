import * as XLSX from "xlsx";
import {
  ExportPayload,
  buildSummary,
  buildFilename,
  buildGeneratedLine,
} from "./export.types";

// Applies a column width array to a worksheet.
function setColWidths(ws: XLSX.WorkSheet, widths: number[]): void {
  ws["!cols"] = widths.map((w) => ({ wch: w }));
}

export function exportExcel({ dateRange, teamData, campaigns }: ExportPayload): void {
  const wb      = XLSX.utils.book_new();
  const summary = buildSummary(teamData);

  // ── Sheet 1: Summary ───────────────────────────────────────────────────────
  const summaryRows: (string | number)[][] = [
    ["OUTREACH DASHBOARD — TEAM REPORT"],
    [`Date Range: ${dateRange}`],
    [`Generated: ${buildGeneratedLine()}`],
    [],
    ["EXECUTIVE SUMMARY"],
    [],
    ["Metric",              "Value"                 ],
    ["Total Emails Sent",   summary.totalEmails     ],
    ["Total Replies",       summary.totalReplies    ],
    ["Total Meetings",      summary.totalMeetings   ],
    ["Average Reply Rate",  summary.avgReplyRate    ],
    ["Top Performer",       summary.topPerformer    ],
  ];
  const summaryWs = XLSX.utils.aoa_to_sheet(summaryRows);
  setColWidths(summaryWs, [30, 28]);
  XLSX.utils.book_append_sheet(wb, summaryWs, "Summary");

  // ── Sheet 2: Team Performance ──────────────────────────────────────────────
  const teamHeaders = ["Rep Name", "Emails Sent", "Replies", "Meetings", "Reply Rate", "Status"];
  const teamRows    = teamData.map((m) => [
    m.name, m.emails, m.replies, m.meetings, m.rate, m.status,
  ]);
  const teamWs = XLSX.utils.aoa_to_sheet([teamHeaders, ...teamRows]);
  setColWidths(teamWs, [22, 14, 10, 12, 13, 10]);
  XLSX.utils.book_append_sheet(wb, teamWs, "Team Performance");

  // ── Sheet 3: Campaigns ────────────────────────────────────────────────────
  const campHeaders = ["Campaign", "Leads", "Emails Sent", "Replies", "Reply Rate", "Status"];
  const campRows    = campaigns.map((c) => [
    c.name, c.leads, c.sent, c.replies, c.rate, c.status,
  ]);
  const campWs = XLSX.utils.aoa_to_sheet([campHeaders, ...campRows]);
  setColWidths(campWs, [24, 10, 14, 10, 13, 12]);
  XLSX.utils.book_append_sheet(wb, campWs, "Campaigns");

  // ── Write + download ───────────────────────────────────────────────────────
  XLSX.writeFile(wb, buildFilename("xlsx"));
}
