'use client'

import { useCallback, useRef, useState } from 'react'
import {
  CSV_EXTENSION,
  CSV_MIME,
  MAX_IMPORT_ROWS,
  MAX_WORKBOOK_LABEL,
  XLSX_EXTENSION,
  XLSX_MIME,
} from '@/lib/workflow/constants'

interface UploadStepProps {
  onFile: (file: File) => void
  error: string | null
  busy: boolean
  /** Admin-only target picker rendered above the drop zone. */
  targetPicker?: React.ReactNode
}

export function UploadStep({ onFile, error, busy, targetPicker }: UploadStepProps) {
  const [dragOver, setDragOver] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()
      setDragOver(false)
      const file = event.dataTransfer.files[0]
      if (file) onFile(file)
    },
    [onFile],
  )

  return (
    <div className="space-y-4">
      {targetPicker}

      <div
        role="button"
        tabIndex={0}
        aria-label="Choose an Excel or CSV file to import"
        aria-busy={busy}
        className={`border-2 border-dashed rounded-xl p-10 text-center cursor-pointer transition-colors ${
          dragOver
            ? 'border-accent bg-[rgba(79,142,247,0.08)]'
            : 'border-border hover:border-border'
        }`}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        onClick={() => fileRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            fileRef.current?.click()
          }
        }}
      >
        <div className="text-4xl mb-3 text-muted select-none" aria-hidden="true">
          ⬆
        </div>
        <p className="text-sm font-semibold text-ink">
          {busy ? 'Reading file…' : 'Drop your Excel or CSV file here, or click to browse'}
        </p>
        <p className="text-xs text-muted mt-1">
          {XLSX_EXTENSION} or {CSV_EXTENSION} · up to {MAX_IMPORT_ROWS} rows · max {MAX_WORKBOOK_LABEL}
        </p>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept={`${XLSX_EXTENSION},${XLSX_MIME},${CSV_EXTENSION},${CSV_MIME}`}
        aria-label="Excel or CSV file"
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) onFile(file)
          event.target.value = ''
        }}
      />

      {error && (
        <div
          role="alert"
          className="px-3 py-2.5 rounded-lg text-xs font-medium"
          style={{
            background: 'rgba(239,68,68,0.1)',
            border: '1px solid rgba(239,68,68,0.3)',
            color: 'rgb(var(--color-danger))',
          }}
        >
          {error}
        </div>
      )}

      <div className="rounded-lg border border-border p-3">
        <p className="text-xs font-semibold text-ink mb-1.5">
          Expected columns
        </p>
        <p className="text-xs text-muted leading-relaxed">
          <strong className="text-ink">Email</strong> is required. First Name,
          Last Name, Company, Phone, LinkedIn URL and Notes are optional. Header
          names are matched case-insensitively, so “First Name”, “first_name” and
          “FIRSTNAME” all work. Export from Excel, Google Sheets or LibreOffice
          Calc as {XLSX_EXTENSION} or {CSV_EXTENSION}.
        </p>
      </div>
    </div>
  )
}
