interface PaginationProps {
  page: number
  totalPages: number
  total: number
  limit: number
  onChange: (page: number) => void
}

export function Pagination({ page, totalPages, total, limit, onChange }: PaginationProps) {
  if (totalPages <= 1) return null

  const start = (page - 1) * limit + 1
  const end = Math.min(page * limit, total)

  return (
    <div className="flex flex-wrap gap-3 items-center justify-between mt-5 pt-4 border-t border-border">
      <p className="text-xs text-muted">
        {start}–{end} of {total} record{total !== 1 ? 's' : ''}
      </p>
      <div className="flex max-w-full flex-wrap items-center gap-1 sm:gap-2">
        <button
          onClick={() => onChange(1)}
          disabled={page === 1}
          className="px-2 py-2 text-sm text-muted hover:text-ink disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          aria-label="First page"
        >
          «
        </button>
        <button
          aria-label="Previous page"
          onClick={() => onChange(page - 1)}
          disabled={page === 1}
          className="px-3 py-2 text-sm rounded-lg bg-bg2 border border-border text-ink hover:border-accent disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          Previous
        </button>
        <span className="text-xs text-muted px-1">
          {page} / {totalPages}
        </span>
        <button
          aria-label="Next page"
          onClick={() => onChange(page + 1)}
          disabled={page >= totalPages}
          className="px-3 py-2 text-sm rounded-lg bg-bg2 border border-border text-ink hover:border-accent disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          Next
        </button>
        <button
          onClick={() => onChange(totalPages)}
          disabled={page >= totalPages}
          className="px-2 py-2 text-sm text-muted hover:text-ink disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          aria-label="Last page"
        >
          »
        </button>
      </div>
    </div>
  )
}
