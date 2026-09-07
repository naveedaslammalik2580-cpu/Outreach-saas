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
    <div className="flex items-center justify-between mt-5 pt-4 border-t border-[rgba(255,255,255,0.07)]">
      <p className="text-xs text-muted">
        {start}–{end} of {total} record{total !== 1 ? 's' : ''}
      </p>
      <div className="flex items-center gap-2">
        <button
          onClick={() => onChange(1)}
          disabled={page === 1}
          className="px-2 py-1 text-sm text-muted hover:text-[#f0f0f8] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          aria-label="First page"
        >
          «
        </button>
        <button
          aria-label="Previous page"
          onClick={() => onChange(page - 1)}
          disabled={page === 1}
          className="px-3 py-1.5 text-xs rounded-lg bg-[#18181f] border border-[rgba(255,255,255,0.07)] text-[#f0f0f8] hover:border-accent disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          Prev
        </button>
        <span className="text-xs text-muted px-1">
          {page} / {totalPages}
        </span>
        <button
          aria-label="Next page"
          onClick={() => onChange(page + 1)}
          disabled={page >= totalPages}
          className="px-3 py-1.5 text-xs rounded-lg bg-[#18181f] border border-[rgba(255,255,255,0.07)] text-[#f0f0f8] hover:border-accent disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          Next
        </button>
        <button
          onClick={() => onChange(totalPages)}
          disabled={page >= totalPages}
          className="px-2 py-1 text-sm text-muted hover:text-[#f0f0f8] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          aria-label="Last page"
        >
          »
        </button>
      </div>
    </div>
  )
}
