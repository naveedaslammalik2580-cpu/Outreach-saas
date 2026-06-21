// Skeleton variants — each mirrors the exact shape of the content it replaces.
// All use Tailwind animate-pulse. No 'use client' needed (pure markup).

/** Mirrors a StatCard: accent bar + label + big number + subtext */
export function StatCardSkeleton() {
  return (
    <div className="bg-bg2 border border-[#353071] rounded-card p-5 relative overflow-hidden animate-pulse">
      <div className="absolute top-0 left-0 right-0 h-[2px] bg-bg3" />
      <div className="flex items-start justify-between mb-3">
        <div className="h-3 bg-bg3 rounded w-2/3" />
        <div className="h-4 w-4 bg-bg3 rounded" />
      </div>
      <div className="h-8 bg-bg3 rounded w-1/2 mb-2" />
      <div className="h-3 bg-bg3 rounded w-1/3" />
    </div>
  )
}

/** Mirrors a single activity-log row */
export function ActivityRowSkeleton() {
  return (
    <div className="px-6 py-4 flex items-start gap-4 border-b border-[rgba(255,255,255,0.05)] animate-pulse">
      <div className="w-8 h-8 rounded-lg bg-bg3 shrink-0" />
      <div className="flex-1 space-y-2 min-w-0">
        <div className="h-4 bg-bg3 rounded w-1/3" />
        <div className="h-3 bg-bg3 rounded w-1/2" />
        <div className="h-3 bg-bg3 rounded w-1/4" />
      </div>
      <div className="h-3 bg-bg3 rounded w-16 shrink-0" />
    </div>
  )
}

/** Mirrors a FollowUpRow card */
export function FollowUpRowSkeleton() {
  return (
    <div className="bg-bg2 border border-[rgba(255,255,255,0.07)] rounded-xl px-5 py-4 flex items-start gap-4 animate-pulse">
      <div className="flex-1 space-y-2 min-w-0">
        <div className="h-4 bg-bg3 rounded w-1/2" />
        <div className="h-3 bg-bg3 rounded w-2/3" />
        <div className="h-3 bg-bg3 rounded w-1/4" />
      </div>
      <div className="flex gap-2 shrink-0">
        <div className="h-9 bg-bg3 rounded-lg w-24" />
        <div className="h-9 bg-bg3 rounded-lg w-16" />
      </div>
    </div>
  )
}
