import { Button } from './Button'

interface EmptyStateProps {
  icon?: string
  title: string
  description?: string
  action?: {
    label: string
    onClick: () => void
  }
}

export function EmptyState({ icon = '◇', title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-bg2 py-8 px-4 text-center">
      <div className="w-12 h-12 rounded-xl bg-bg3 border border-border flex items-center justify-center text-2xl mb-3">
        <span aria-hidden="true" className="text-accent leading-none">{icon}</span>
      </div>
      <p className="text-sm font-semibold text-ink mb-1.5">{title}</p>
      {description && (
        <p className="text-xs text-muted max-w-xs leading-relaxed mb-5">{description}</p>
      )}
      {action && (
        <Button size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  )
}
