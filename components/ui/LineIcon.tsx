const drawings = {
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',
  bell: 'M4 17h16l-2-3V9a6 6 0 0 0-12 0v5z M10 20a2 2 0 0 0 4 0',
  today: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  leads: 'M16 8a4 4 0 1 1-8 0a4 4 0 1 1 8 0 M4 21a8 7 0 0 1 16 0',
  outreach: 'M3 10L21 3l-7 18-4-7z M10 14L21 3',
  replies: 'M3 5h18v14H3z M3 6l9 7 9-7',
  tools: 'M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6 M9 16h4',
  reports: 'M4 20V10m8 10V4m8 16v-7',
  tasks: 'M9 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7 M9 12l3 3L22 4',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4 M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2',
  check: 'M5 12l5 5L20 6',
  warning: 'M12 3L2 21h20L12 3z M12 10v4m0 3v.1',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M6 18L18 6',
}
export type IconName = keyof typeof drawings

export function LineIcon({ name, size = 19 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
    <path d={drawings[name]} />
  </svg>
}
