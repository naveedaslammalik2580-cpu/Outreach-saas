interface BadgeProps {
  variant: 'success' | 'warning' | 'danger' | 'info' | 'neutral'
  label: string
}

const variantStyles: Record<string, string> = {
  success: 'bg-[rgba(16,185,129,0.15)] text-success',
  warning: 'bg-[rgba(240,165,0,0.15)] text-warning',
  danger: 'bg-[rgba(239,68,68,0.15)] text-danger',
  info: 'bg-[rgba(79,142,247,0.15)] text-accent',
  neutral: 'bg-[rgba(122,122,140,0.15)] text-muted',
}

export function Badge({ variant, label }: BadgeProps) {
  return (
    <span
      className={`
        inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap
        ${variantStyles[variant]}
      `}
    >
      {label}
    </span>
  )
}
