'use client'

import { Button } from '@/components/ui/Button'
import { IMPORT_FIELDS, IMPORT_FIELD_LABELS, type ImportField } from '@/lib/workflow/types'
import type { ColumnMapping } from '@/lib/xlsx/buildRows'
import type { ParsedWorksheet } from '@/lib/xlsx/parseWorkbook'

const SELECT_STYLE: React.CSSProperties = {
  background: '#18181f',
  border: '1px solid rgba(255,255,255,0.1)',
  color: '#f0f0f8',
  borderRadius: '0.5rem',
  padding: '0.35rem 0.6rem',
  fontSize: '12px',
  outline: 'none',
  width: '100%',
  cursor: 'pointer',
}

interface MappingStepProps {
  sheet: ParsedWorksheet
  mapping: ColumnMapping
  onChange: (header: string, field: ImportField | '') => void
  onBack: () => void
  onContinue: () => void
  validating: boolean
}

export function MappingStep({
  sheet,
  mapping,
  onChange,
  onBack,
  onContinue,
  validating,
}: MappingStepProps) {
  const emailColumns = sheet.headers.filter((h) => mapping[h] === 'email')
  const emailError =
    emailColumns.length === 0
      ? 'Map exactly one column to “Email” before continuing.'
      : emailColumns.length > 1
        ? `“Email” is mapped to ${emailColumns.length} columns — only one is allowed.`
        : null

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Match each worksheet column to a lead field. Auto-guessed from the header
        row — adjust anything that looks wrong.
      </p>

      {emailError && (
        <div
          role="alert"
          className="px-3 py-2 rounded-lg text-xs font-medium"
          style={{
            background: 'rgba(239,68,68,0.1)',
            border: '1px solid rgba(239,68,68,0.3)',
            color: '#ef4444',
          }}
        >
          {emailError}
        </div>
      )}

      <div
        className="overflow-y-auto rounded-lg border border-[rgba(255,255,255,0.07)]"
        style={{ maxHeight: '46vh' }}
      >
        <table className="w-full text-xs">
          <thead>
            <tr
              className="text-left"
              style={{
                borderBottom: '1px solid rgba(255,255,255,0.07)',
                background: 'rgba(255,255,255,0.03)',
              }}
            >
              <th className="px-3 py-2 text-muted font-medium whitespace-nowrap">Column</th>
              <th className="px-3 py-2 text-muted font-medium">Sample value</th>
              <th className="px-3 py-2 text-muted font-medium whitespace-nowrap">Maps to</th>
            </tr>
          </thead>
          <tbody>
            {sheet.headers.map((header, index) => {
              const sample = sheet.rows[0]?.[index] ?? ''
              return (
                <tr key={`${header}-${index}`} style={{ borderTop: '1px solid rgba(255,255,255,0.04)' }}>
                  <td className="px-3 py-2">
                    <span className="font-mono text-[#f0f0f8]" style={{ fontSize: '11px' }}>
                      {header || <span className="italic opacity-40">(unnamed)</span>}
                    </span>
                  </td>
                  <td
                    className="px-3 py-2 text-muted truncate"
                    style={{ maxWidth: '140px', fontSize: '11px' }}
                  >
                    {sample || <span className="italic opacity-40">empty</span>}
                  </td>
                  <td className="px-3 py-2" style={{ minWidth: '150px' }}>
                    <select
                      aria-label={`Map ${header || `column ${index + 1}`}`}
                      value={mapping[header] ?? ''}
                      onChange={(e) => onChange(header, e.target.value as ImportField | '')}
                      style={SELECT_STYLE}
                    >
                      <option value="">— Ignore —</option>
                      {IMPORT_FIELDS.map((field) => (
                        <option key={field} value={field}>
                          {IMPORT_FIELD_LABELS[field]}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="text-[11px] text-muted">
        <strong className="text-[#f0f0f8]">Email is the only required field.</strong>{' '}
        Rows with a missing, malformed or duplicated email are reported before
        anything is imported.
      </p>

      <div className="flex gap-3 pt-1">
        <Button variant="ghost" onClick={onBack} className="flex-1">
          Back
        </Button>
        <Button
          onClick={onContinue}
          disabled={Boolean(emailError)}
          loading={validating}
          className="flex-1"
        >
          Validate {sheet.rows.length} row{sheet.rows.length === 1 ? '' : 's'}
        </Button>
      </div>
    </div>
  )
}
