'use client'

/**
 * Search-as-you-type lead picker.
 *
 * Replaces a dropdown that preloaded the first 100 leads, which could never
 * offer an older lead. Each keystroke (debounced 300 ms) asks the leads API for
 * matches on name, email or company — the same search the Leads page uses — so
 * any lead the user can see is reachable, however many there are.
 *
 * An ARIA combobox: arrow keys move through results, Enter picks, Escape closes.
 */
import { useEffect, useId, useRef, useState } from 'react'
import useSWR from 'swr'
import { listLeads, type Lead } from '@/lib/client/leads'
import { leadDisplayName } from '@/lib/names/leadName'
import { Spinner } from '@/components/ui/Spinner'

export const LEAD_SEARCH_DEBOUNCE_MS = 300
const RESULT_LIMIT = 10

export interface PickedLead {
  id: string
  label: string
}

interface Props {
  id?: string
  /** The chosen lead, or null. */
  value: PickedLead | null
  onChange: (lead: PickedLead | null) => void
  disabled?: boolean
  placeholder?: string
}

export function LeadSearchPicker({ id, value, onChange, disabled = false, placeholder = 'Search leads by name, email or company…' }: Props) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const listId = `${inputId}-results`
  const [query, setQuery] = useState(value?.label ?? '')
  const [debounced, setDebounced] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  // Keep the text in step when the selection is set from outside (e.g. editing).
  const selected = JSON.stringify([value?.id, value?.label])
  const [previousSelection, setPreviousSelection] = useState(selected)
  if (previousSelection !== selected) {
    setPreviousSelection(selected)
    setQuery(value?.label ?? '')
  }

  useEffect(() => {
    const timer = window.setTimeout(() => { setDebounced(query.trim()); setActive(0) }, LEAD_SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [query])

  // While a lead is selected its label is in the box; searching for that text
  // would be pointless, so the query only runs while the user is choosing.
  const searching = open && !disabled && !(value && query === value.label)
  const { data, isLoading } = useSWR(
    searching ? ['lead-search', debounced] : null,
    () => listLeads({ search: debounced || undefined, limit: RESULT_LIMIT }),
    { keepPreviousData: true },
  )
  const results: Lead[] = data?.data?.items ?? []
  const loadError = data?.error ?? null


  const choose = (lead: Lead) => {
    const picked = { id: lead.id, label: leadDisplayName(lead) }
    onChange(picked)
    setQuery(picked.label)
    setOpen(false)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
      setActive((i) => Math.min(i + 1, Math.max(results.length - 1, 0)))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (event.key === 'Enter') {
      if (open && results[active]) {
        event.preventDefault()
        choose(results[active]!)
      }
    } else if (event.key === 'Escape') {
      if (open) {
        event.preventDefault()
        event.stopPropagation() // close the list, not the surrounding modal
        setOpen(false)
      }
    }
  }

  const showList = searching
  const activeOptionId = showList && results[active] ? `${listId}-${results[active]!.id}` : undefined

  return (
    <div className="relative">
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={activeOptionId}
        autoComplete="off"
        disabled={disabled}
        value={query}
        placeholder={placeholder}
        onChange={(event) => {
          setQuery(event.target.value)
          setOpen(true)
          // Editing the text abandons the previous choice.
          if (value) onChange(null)
        }}
        onFocus={() => { if (!disabled) setOpen(true) }}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        className="w-full px-3 py-2.5 rounded-lg text-sm bg-bg2 border border-border text-ink placeholder-muted outline-none focus:border-accent disabled:opacity-60"
      />

      {showList && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Matching leads"
          className="absolute left-0 right-0 z-menu mt-1 max-h-72 overflow-auto rounded-lg border border-border bg-bg2 shadow-lg"
        >
          {isLoading && results.length === 0 ? (
            <li className="flex items-center gap-2 px-3 py-2.5 text-sm text-muted" role="presentation">
              <Spinner size="sm" /> Searching…
            </li>
          ) : loadError ? (
            <li className="px-3 py-2.5 text-sm text-danger" role="presentation">{loadError}</li>
          ) : results.length === 0 ? (
            <li className="px-3 py-2.5 text-sm text-muted" role="presentation">
              {debounced ? `No leads match “${debounced}”.` : 'No leads yet.'}
            </li>
          ) : (
            results.map((lead, index) => (
              <li
                key={lead.id}
                id={`${listId}-${lead.id}`}
                role="option"
                aria-selected={index === active}
                // mousedown, not click: it fires before the input's blur closes the list.
                onMouseDown={(event) => { event.preventDefault(); choose(lead) }}
                onMouseEnter={() => setActive(index)}
                className={`cursor-pointer px-3 py-2 ${index === active ? 'bg-bg3' : ''}`}
              >
                <p className="text-sm font-medium text-ink truncate">{leadDisplayName(lead)}</p>
                <p className="text-xs text-muted truncate">
                  {lead.email}
                  {lead.company ? ` · ${lead.company}` : ''}
                </p>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}
