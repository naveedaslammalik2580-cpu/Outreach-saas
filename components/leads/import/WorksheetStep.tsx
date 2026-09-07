'use client'

import { Button } from '@/components/ui/Button'
import type { ParsedWorksheet } from '@/lib/xlsx/parseWorkbook'
import { MAX_IMPORT_ROWS } from '@/lib/workflow/constants'

interface WorksheetStepProps {
  sheets: ParsedWorksheet[]
  selected: string | null
  onSelect: (name: string) => void
  onBack: () => void
  onContinue: () => void
}

/** Shown only when a workbook contains more than one usable worksheet. */
export function WorksheetStep({
  sheets,
  selected,
  onSelect,
  onBack,
  onContinue,
}: WorksheetStepProps) {
  const chosen = sheets.find((s) => s.name === selected)
  const overLimit = chosen ? chosen.rows.length > MAX_IMPORT_ROWS : false

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        This workbook has {sheets.length} worksheets with data. Choose the one to
        import.
      </p>

      <div
        role="radiogroup"
        aria-label="Worksheet"
        className="space-y-2 max-h-[46vh] overflow-y-auto"
      >
        {sheets.map((sheet) => {
          const active = sheet.name === selected
          const tooBig = sheet.rows.length > MAX_IMPORT_ROWS
          return (
            <button
              key={sheet.name}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onSelect(sheet.name)}
              className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors ${
                active
                  ? 'border-accent bg-[rgba(79,142,247,0.08)]'
                  : 'border-[rgba(255,255,255,0.1)] hover:border-[rgba(255,255,255,0.25)]'
              }`}
            >
              <span className="block text-[13px] font-semibold text-[#f0f0f8] truncate">
                {sheet.name}
              </span>
              <span className={`block text-[11px] mt-0.5 ${tooBig ? 'text-danger' : 'text-muted'}`}>
                {sheet.rows.length} data row{sheet.rows.length === 1 ? '' : 's'} ·{' '}
                {sheet.headers.length} column{sheet.headers.length === 1 ? '' : 's'}
                {tooBig && ` · over the ${MAX_IMPORT_ROWS}-row limit`}
              </span>
            </button>
          )
        })}
      </div>

      {overLimit && (
        <div
          role="alert"
          className="px-3 py-2 rounded-lg text-xs font-medium"
          style={{
            background: 'rgba(239,68,68,0.1)',
            border: '1px solid rgba(239,68,68,0.3)',
            color: '#ef4444',
          }}
        >
          That worksheet exceeds the {MAX_IMPORT_ROWS}-row limit. Choose another
          sheet or split the workbook.
        </div>
      )}

      <div className="flex gap-3 pt-1">
        <Button variant="ghost" onClick={onBack} className="flex-1">
          Back
        </Button>
        <Button onClick={onContinue} disabled={!selected || overLimit} className="flex-1">
          Continue
        </Button>
      </div>
    </div>
  )
}
