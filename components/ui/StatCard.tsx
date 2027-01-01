interface StatCardProps {
  label: string
  value: string | number
  subtext?: string
  trend?: 'up' | 'down' | 'neutral'
  icon?: React.ReactNode
  accentColor?: string
  /** Smaller padding and number, for a full row of cards side by side. */
  compact?: boolean
}

const trendColor: Record<string, string> = {
  up: 'text-success',
  down: 'text-danger',
  neutral: 'text-muted',
}

export function StatCard({
  label,
  value,
  subtext,
  trend = 'neutral',
  icon,
  accentColor = 'rgb(var(--color-accent))',
  compact = false,
}: StatCardProps) {
  return (
    <div
      className={`bg-bg2 border border-border rounded-2xl shadow-sm ${compact ? 'p-3 h-full' : 'p-5'}`}>
      <div className={`flex items-start justify-between ${compact ? 'mb-2' : 'mb-3'}`}>
        <p className={`text-xs font-medium uppercase tracking-wide text-muted ${compact ? 'leading-tight min-h-[2em]' : ''}`}>{label}</p>
        {icon && <span className="text-muted">{icon}</span>}
      </div>
      <p
        className={`${compact ? 'text-xl' : 'text-3xl'} font-semibold tabular-nums tracking-tight leading-none`}
        style={{ color: value === 0 ? undefined : accentColor }}
      >
        {value}
      </p>
      {subtext && (
        <p className={`mt-1.5 text-xs font-mono ${trendColor[trend]}`}>{subtext}</p>
      )}
    </div>
  )
}
