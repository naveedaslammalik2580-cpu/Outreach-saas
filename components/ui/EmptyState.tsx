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
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
      <div className="w-12 h-12 rounded-xl bg-[rgba(79,142,247,0.08)] border border-[rgba(79,142,247,0.12)] flex items-center justify-center text-2xl mb-4">
        <span className="text-muted leading-none">{icon}</span>
      </div>
      <p className="text-sm font-semibold text-[#f0f0f8] mb-1.5">{title}</p>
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
