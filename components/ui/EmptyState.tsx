import { LineIcon, type IconName } from './LineIcon'
import { Button } from './Button'

interface EmptyStateProps {
  icon?: IconName
  title: string
  description?: string
  action?: {
    label: string
    onClick: () => void
  }
}

export function EmptyState({ icon = 'tools', title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-border bg-bg2 py-12 px-5 shadow-sm text-center">
      <div className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-[#f1eeff] text-accent">
        <LineIcon name={icon} size={23} />
      </div>
      <p className="text-lg font-semibold tracking-tight text-ink">{title}</p>
      {description && (
        <p className="mt-2 text-sm text-muted max-w-sm leading-relaxed">{description}</p>
      )}
      {action && (
        <Button className="mt-4" size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  )
}
