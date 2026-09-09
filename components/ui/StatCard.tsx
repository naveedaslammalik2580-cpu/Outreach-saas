interface StatCardProps {
  label: string
  value: string | number
  subtext?: string
  trend?: 'up' | 'down' | 'neutral'
  icon?: React.ReactNode
  accentColor?: string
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
}: StatCardProps) {
  return (
    <div
      className="bg-bg2 border border-border rounded-card p-5 relative overflow-hidden transition-colors duration-150 hover:bg-bg3"
    >
      {/* Gradient top border: full accent → 40% opacity fade */}
      <div
        className="absolute top-0 left-0 right-0 h-[2px]"
        style={{
          background: `linear-gradient(90deg, ${accentColor} 0%, color-mix(in srgb, ${accentColor} 40%, transparent) 60%, transparent 100%)`,
        }}
      />
      <div className="flex items-start justify-between mb-3">
        <p className="text-[11px] font-bold uppercase tracking-wider text-muted">{label}</p>
        {icon && <span className="text-muted">{icon}</span>}
      </div>
      <p
        className="text-3xl font-extrabold tracking-tight leading-none text-ink"
      >
        {value}
      </p>
      {subtext && (
        <p className={`mt-1.5 text-[11px] font-mono ${trendColor[trend]}`}>{subtext}</p>
      )}
    </div>
  )
}
