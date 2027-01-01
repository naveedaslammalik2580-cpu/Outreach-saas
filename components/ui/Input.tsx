'use client'

import { useId, useState } from 'react'

interface InputProps {
  label?: string
  error?: string
  hint?: string
  placeholder?: string
  type?: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  required?: boolean
  disabled?: boolean
  autoComplete?: string
  name?: string
  id?: string
  min?: string | number
  max?: string | number
  /**
   * Adds a show/hide control inside a password field.
   *
   * Opt-in rather than automatic on `type="password"`: a field can be a password
   * input for reasons other than the person typing their own secret, and those
   * should not all sprout a reveal button without a decision.
   */
  revealable?: boolean
}

/** Eye / eye-off, drawn inline to match the other icons in this project. */
function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {off ? (
        <>
          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
          <path d="M6.61 6.61A18.15 18.15 0 0 0 2 12s3 8 10 8a9.12 9.12 0 0 0 5.39-1.61" />
          <line x1="2" y1="2" x2="22" y2="22" />
        </>
      ) : (
        <>
          <path d="M2 12s3-8 10-8 10 8 10 8-3 8-10 8-10-8-10-8Z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
    </svg>
  )
}

export function Input({
  label,
  error,
  hint,
  placeholder,
  type = 'text',
  value,
  onChange,
  onBlur,
  required = false,
  disabled = false,
  name,
  autoComplete,
  id,
  min,
  max,
  revealable = false,
}: InputProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const errorId = error ? `${inputId}-error` : undefined

  const hintId = hint ? inputId + '-hint' : undefined

  // Hidden by default, always. The toggle only affects this field's own input,
  // and the state is never lifted or persisted.
  const [revealed, setRevealed] = useState(false)
  const showToggle = revealable && type === 'password'
  const effectiveType = showToggle && revealed ? 'text' : type
  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <label htmlFor={inputId} className="text-sm font-medium text-ink">
          {label}
          {required && <span className="text-danger ml-1">*</span>}
        </label>
      )}
      <div className="relative">
      <input
        id={inputId}
        name={name}
        autoComplete={autoComplete}
        type={effectiveType}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        min={min}
        max={max}
        aria-invalid={Boolean(error)}
        aria-describedby={[hintId, errorId].filter(Boolean).join(' ') || undefined}
        className={`
          w-full px-3 py-2.5 rounded-lg text-base sm:text-sm font-sans
          bg-bg2 text-ink placeholder-muted focus:ring-2 focus:ring-accent/15
          border outline-none transition-colors duration-150
          disabled:opacity-50 disabled:cursor-not-allowed
          ${showToggle ? 'pr-11' : ''}
          ${error
            ? 'border-danger focus:border-danger'
            : 'border-border focus:border-accent'
          }
        `}
      />
      {showToggle && (
        <button
          // `type="button"` so it can never submit the form it sits inside.
          type="button"
          onClick={() => setRevealed((v) => !v)}
          aria-label={revealed ? 'Hide password' : 'Show password'}
          aria-pressed={revealed}
          // Full-height hit area pinned to the right edge, so the icon is
          // vertically centred at any field height without magic offsets.
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted hover:text-ink focus:text-ink outline-none focus-visible:text-accent transition-colors"
          tabIndex={disabled ? -1 : 0}
          disabled={disabled}
        >
          <EyeIcon off={revealed} />
        </button>
      )}
      </div>
      {hint && <p id={hintId} className="text-xs leading-relaxed text-muted">{hint}</p>}
      {error && <p id={errorId} role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  )
}
