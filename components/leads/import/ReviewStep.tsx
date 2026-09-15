'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import {
  ROW_ERROR_LABELS,
  type ImportRow,
  type ImportSummary,
} from '@/lib/workflow/types'

interface ReviewStepProps {
  rows: ImportRow[]
  summary: ImportSummary
  targetName: string
  importing: boolean
  onBack: () => void
  onConfirm: () => void
}

const SUMMARY_TILES: Array<{
  key: keyof ImportSummary
  label: string
  color: string
}> = [
  { key: 'totalRows', label: 'Total rows', color: 'rgb(var(--color-ink))' },
  { key: 'valid', label: 'Valid', color: 'rgb(var(--color-success))' },
  { key: 'invalid', label: 'Invalid', color: 'rgb(var(--color-danger))' },
  { key: 'duplicateInFile', label: 'Duplicate in file', color: 'rgb(var(--color-warning))' },
  { key: 'duplicateForUser', label: 'Already owned', color: 'rgb(var(--color-warning))' },
]

export function ReviewStep({
  rows,
  summary,
  targetName,
  importing,
  onBack,
  onConfirm,
}: ReviewStepProps) {
  const [showOnlyProblems, setShowOnlyProblems] = useState(false)

  const visible = showOnlyProblems ? rows.filter((r) => r.errors.length > 0) : rows
  const warnings = rows.filter((r) => r.warning).length

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {SUMMARY_TILES.map((tile) => (
          <div
            key={tile.key}
            className="rounded-lg border border-border p-2.5 text-center"
          >
            <div className="text-lg font-bold" style={{ color: tile.color }}>
              {summary[tile.key]}
            </div>
            <div className="text-[10px] text-muted mt-0.5 leading-tight">{tile.label}</div>
          </div>
        ))}
      </div>

      <p className="text-xs text-muted">
        Importing for <strong className="text-ink">{targetName}</strong>.{' '}
        {summary.valid} row{summary.valid === 1 ? '' : 's'} will be imported;{' '}
        {summary.invalid} will be skipped. No email is sent during import.
      </p>

      {warnings > 0 && (
        <div
          className="px-3 py-2 rounded-lg text-xs"
          style={{
            background: 'rgba(245,158,11,0.1)',
            border: '1px solid rgba(245,158,11,0.25)',
            color: 'rgb(var(--color-warning))',
          }}
        >
          {warnings} row{warnings === 1 ? '' : 's'} match an email another user in
          this workspace already owns. That is allowed — those leads will still be
          imported for {targetName}.
        </div>
      )}

      <div className="flex items-center justify-between">
        <label className="flex items-center gap-2 text-xs text-muted cursor-pointer">
          <input
            type="checkbox"
            checked={showOnlyProblems}
            onChange={(e) => setShowOnlyProblems(e.target.checked)}
            className="accent-accent"
          />
          Show only rows with problems
        </label>
        <span className="text-xs text-muted">
          {visible.length} row{visible.length === 1 ? '' : 's'} shown
        </span>
      </div>

      <div
        className="overflow-auto rounded-lg border border-border"
        style={{ maxHeight: '38vh' }}
      >
        <table className="w-full text-xs">
          <thead>
            <tr
              className="text-left"
              style={{
                borderBottom: '1px solid rgb(var(--color-border))',
                background: 'rgb(var(--color-border))',
              }}
            >
              <th className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Row</th>
              <th className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Email</th>
              <th className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Name</th>
              <th className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Company</th>
              <th className="text-left px-3 py-2 text-xs font-medium uppercase tracking-wide text-muted">Status</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr
                key={row.rowNumber}
                style={{ borderTop: '1px solid rgb(var(--color-border))' }}
              >
                <td className="px-3 py-2 text-muted font-mono">{row.rowNumber}</td>
                <td
                  className="px-3 py-2 font-mono text-accent"
                  style={{ maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis' }}
                >
                  {row.email || <span className="italic opacity-40">missing</span>}
                </td>
                <td className="px-3 py-2 text-ink whitespace-nowrap">
                  {`${row.firstName} ${row.lastName}`.trim() || '—'}
                </td>
                <td className="px-3 py-2 text-ink whitespace-nowrap">
                  {row.company || '—'}
                </td>
                <td className="px-3 py-2">
                  {row.errors.length === 0 ? (
                    row.warning ? (
                      <span className="text-xs text-warning" title={row.warning}>
                        Will import · also owned elsewhere
                      </span>
                    ) : (
                      <Badge variant="success" label="Will import" />
                    )
                  ) : (
                    <span className="flex flex-col gap-0.5">
                      {row.errors.map((code) => (
                        <span key={code} className="text-xs text-danger">
                          {ROW_ERROR_LABELS[code]}
                        </span>
                      ))}
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-muted text-xs">
                  No rows to show.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex gap-3 pt-1">
        <Button variant="ghost" onClick={onBack} className="flex-1">
          Back
        </Button>
        <Button
          onClick={onConfirm}
          loading={importing}
          disabled={summary.valid === 0}
          className="flex-1"
        >
          Import {summary.valid} lead{summary.valid === 1 ? '' : 's'}
        </Button>
      </div>
    </div>
  )
}
