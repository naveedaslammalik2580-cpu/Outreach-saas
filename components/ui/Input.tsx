'use client'

import { useId } from 'react'

interface InputProps {
  label?: string
  error?: string
  placeholder?: string
  type?: string
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  required?: boolean
  disabled?: boolean
  name?: string
  id?: string
  min?: string | number
  max?: string | number
}

export function Input({
  label,
  error,
  placeholder,
  type = 'text',
  value,
  onChange,
  onBlur,
  required = false,
  disabled = false,
  name,
  id,
  min,
  max,
}: InputProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const errorId = error ? `${inputId}-error` : undefined
  return (
    <div className="flex flex-col gap-1.5">
      {label && (
        <label htmlFor={inputId} className="text-xs font-bold text-muted uppercase tracking-wider">
          {label}
          {required && <span className="text-danger ml-1">*</span>}
        </label>
      )}
      <input
        id={inputId}
        name={name}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        min={min}
        max={max}
        aria-invalid={Boolean(error)}
        aria-describedby={errorId}
        className={`
          w-full px-3 py-2.5 rounded-lg text-sm font-sans
          bg-bg3 text-[#f0f0f8] placeholder-muted
          border outline-none transition-colors duration-150
          disabled:opacity-50 disabled:cursor-not-allowed
          ${error
            ? 'border-danger focus:border-danger'
            : 'border-[rgba(255,255,255,0.07)] focus:border-accent'
          }
        `}
      />
      {error && <p id={errorId} role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  )
}
