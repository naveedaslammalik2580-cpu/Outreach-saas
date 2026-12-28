'use client'

import { Spinner } from './Spinner'

interface ButtonProps {
  /**
   * `warning` is the subtle, borderless style for reversible-but-significant
   * actions such as Archive; `danger` is for destructive ones such as Delete.
   */
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'warning'
  size?: 'sm' | 'md' | 'lg'
  loading?: boolean
  disabled?: boolean
  onClick?: () => void
  type?: 'button' | 'submit' | 'reset'
  children: React.ReactNode
  className?: string
}

const variantClasses: Record<string, string> = {
  primary: 'bg-accent text-white hover:bg-accent2',
  secondary: 'bg-bg3 text-ink border border-border hover:border-accent hover:text-accent',
  danger: 'bg-[rgba(239,68,68,0.12)] text-danger border border-[rgba(239,68,68,0.2)] hover:bg-[rgba(239,68,68,0.2)]',
  ghost: 'bg-bg3 text-ink border border-border hover:border-accent hover:text-accent',
  warning: 'bg-transparent text-warning border border-transparent hover:bg-[rgba(240,165,0,0.12)]',
}

// Every size uses the button text style (14px, medium); size changes padding
// and height only, so buttons side by side line up.
const sizeClasses: Record<string, string> = {
  sm: 'px-3 h-8 text-sm min-h-[44px] md:min-h-0',
  md: 'px-4 h-9 text-sm min-h-[44px] md:min-h-0',
  lg: 'px-5 h-11 text-sm',
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  onClick,
  type = 'button',
  children,
  className = '',
}: ButtonProps) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      aria-busy={loading}
      className={`
        inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap
        transition-all duration-150 cursor-pointer disabled:bg-bg3 disabled:text-muted disabled:border disabled:border-border disabled:cursor-not-allowed
        ${variantClasses[variant]}
        ${sizeClasses[size]}
        ${className}
      `}
    >
      {loading && <Spinner size="sm" />}
      {children}
    </button>
  )
}
