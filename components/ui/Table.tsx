'use client'

import { Spinner } from './Spinner'

export interface Column<T> {
  key: string
  header: string
  render?: (row: T) => React.ReactNode
  mobileHide?: boolean
}

interface TableProps<T extends Record<string, unknown>> {
  columns: Column<T>[]
  data: T[]
  loading?: boolean
  emptyMessage?: string
  onRowClick?: (row: T) => void
  getRowKey?: (row: T) => React.Key
}

export function Table<T extends Record<string, unknown>>({
  columns,
  data,
  loading = false,
  emptyMessage = 'No data found.',
  onRowClick,
  getRowKey = (row) => String(row['id']),
}: TableProps<T>) {
  // Separate action columns (header === '') from data columns
  const actionCols = columns.filter((col) => col.header === '')
  const dataCols = columns.filter((col) => col.header !== '' && !col.mobileHide)

  return (
    <>
      {/* ── Mobile card view ─────────────────────────────── */}
      <div className="md:hidden space-y-3">
        {loading ? (
          Array.from({ length: 3 }).map((_, i) => (
            <div
              key={i}
              className="bg-bg2 border border-[rgba(255,255,255,0.07)] rounded-card p-4 space-y-3 animate-pulse"
            >
              <div className="h-4 bg-bg3 rounded w-2/3" />
              <div className="h-3 bg-bg3 rounded w-1/2" />
              <div className="h-3 bg-bg3 rounded w-3/4" />
            </div>
          ))
        ) : data.length === 0 ? (
          <p className="text-center text-muted text-sm py-10">{emptyMessage}</p>
        ) : (
          data.map((row) => (
            <div
              key={getRowKey(row)}
              onClick={() => onRowClick?.(row)}
              onKeyDown={(event) => {
                if (onRowClick && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault()
                  onRowClick(row)
                }
              }}
              role={onRowClick ? 'link' : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              className={`
                bg-bg2 border border-[rgba(255,255,255,0.07)] rounded-card p-4
                transition-colors duration-150
                ${onRowClick ? 'cursor-pointer hover:border-[rgba(255,255,255,0.15)]' : ''}
              `}
            >
              <div className="divide-y divide-[rgba(255,255,255,0.05)]">
                {dataCols.map((col) => (
                  <div
                    key={col.key}
                    className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0"
                  >
                    <span className="text-[11px] font-bold uppercase tracking-wider text-muted shrink-0 pt-0.5">
                      {col.header}
                    </span>
                    <span className="text-sm text-[#f0f0f8] text-right min-w-0">
                      {col.render ? col.render(row) : (row[col.key] as React.ReactNode)}
                    </span>
                  </div>
                ))}
              </div>
              {actionCols.length > 0 && (
                <div
                  className="mt-3 pt-3 border-t border-[rgba(255,255,255,0.07)] flex flex-wrap gap-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  {actionCols.map((col) => (
                    <div key={col.key} className="flex-1">
                      {col.render ? col.render(row) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* ── Desktop table view ───────────────────────────── */}
      <div className="hidden md:block relative">
        <div className="overflow-x-auto rounded-card border border-[rgba(255,255,255,0.07)]">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr>
                {columns.map((col) => (
                  <th
                    key={col.key}
                    className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider text-muted border-b border-[rgba(255,255,255,0.07)] whitespace-nowrap"
                  >
                    {col.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}>
                    {columns.map((col) => (
                      <td
                        key={col.key}
                        className="px-4 py-3 border-b border-[rgba(255,255,255,0.07)]"
                      >
                        <div className="h-4 bg-bg3 rounded animate-pulse w-3/4" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : data.length === 0 ? (
                <tr>
                  <td
                    colSpan={columns.length}
                    className="px-4 py-10 text-center text-muted text-sm"
                  >
                    {emptyMessage}
                  </td>
                </tr>
              ) : (
                data.map((row) => (
                  <tr
                    key={getRowKey(row)}
                    onClick={() => onRowClick?.(row)}
                    onKeyDown={(event) => {
                      if (onRowClick && (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault()
                        onRowClick(row)
                      }
                    }}
                    tabIndex={onRowClick ? 0 : undefined}
                    className={`
                      border-b border-[rgba(255,255,255,0.07)] last:border-b-0
                      hover:bg-[rgba(255,255,255,0.02)] transition-colors duration-150
                      ${onRowClick ? 'cursor-pointer' : ''}
                    `}
                  >
                    {columns.map((col) => (
                      <td key={col.key} className="px-4 py-3 text-[#f0f0f8]">
                        {col.render ? col.render(row) : (row[col.key] as React.ReactNode)}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {loading && (
            <div className="flex justify-center py-4">
              <Spinner size="sm" className="text-muted" />
            </div>
          )}
        </div>
        {/* Right-edge fade — visual hint for horizontally scrollable tables */}
        <div
          className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-bg rounded-r-card"
          aria-hidden="true"
        />
      </div>
    </>
  )
}
