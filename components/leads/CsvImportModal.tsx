'use client'

import { useState, useRef, useCallback } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { importLeads, type CreateLeadData, type ImportLeadsResult } from '@/lib/client/leads'
import toast from 'react-hot-toast'

// ─── Types ────────────────────────────────────────────────────────────────────

interface CsvImportModalProps {
  isOpen: boolean
  onClose: () => void
  onSuccess: () => void
}

type Step = 'upload' | 'map' | 'preview' | 'done'

type LeadField =
  | 'email' | 'firstName' | 'lastName' | 'company'
  | 'phone' | 'linkedinUrl' | 'notes' | 'stage'
  | 'country' | 'subscribers' | 'channelUrl'

type ColumnMapping = Record<string, LeadField | ''>

// ─── Field metadata ───────────────────────────────────────────────────────────

const LEAD_FIELDS: Array<{ value: LeadField; label: string }> = [
  { value: 'email',       label: 'Email'       },
  { value: 'firstName',   label: 'First Name'  },
  { value: 'lastName',    label: 'Last Name'   },
  { value: 'company',     label: 'Company'     },
  { value: 'phone',       label: 'Phone'       },
  { value: 'linkedinUrl', label: 'LinkedIn URL' },
  { value: 'notes',       label: 'Notes'       },
  { value: 'stage',       label: 'Stage'       },
  { value: 'country',     label: 'Country'     },
  { value: 'subscribers', label: 'Subscribers' },
  { value: 'channelUrl',  label: 'Channel URL' },
]

// ─── Template CSV ─────────────────────────────────────────────────────────────

const TEMPLATE_CSV = [
  'firstName,lastName,email,company,phone,notes,stage,country,subscribers,channelUrl',
  'Jane,Smith,jane@acme.com,Acme Corp,+1234567890,Met at conference,NEW,US,125000,https://youtube.com/@acme',
  'John,Doe,john@widgets.com,Widgets Inc,,Follow up next week,CONTACTED,GB,,',
].join('\n')

function downloadTemplate() {
  const blob = new Blob([TEMPLATE_CSV], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'leads-template.csv'
  a.click()
  URL.revokeObjectURL(url)
}

// ─── CSV parsing ──────────────────────────────────────────────────────────────

function parseCSVRow(line: string): string[] {
  const result: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') { current += '"'; i++ }
      else inQuotes = !inQuotes
    } else if (char === ',' && !inQuotes) {
      result.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  result.push(current.trim())
  return result
}

// ─── Column auto-guess ────────────────────────────────────────────────────────

const GUESS_MAP: Record<string, LeadField> = {
  email: 'email', emailaddress: 'email', mail: 'email',
  firstname: 'firstName', fname: 'firstName', first: 'firstName', givenname: 'firstName',
  lastname: 'lastName', lname: 'lastName', last: 'lastName', surname: 'lastName', familyname: 'lastName',
  company: 'company', organization: 'company', org: 'company', companyname: 'company', employer: 'company',
  phone: 'phone', phonenumber: 'phone', mobile: 'phone', tel: 'phone', telephone: 'phone', cell: 'phone',
  linkedin: 'linkedinUrl', linkedinurl: 'linkedinUrl', linkedinprofile: 'linkedinUrl', linkedinlink: 'linkedinUrl',
  notes: 'notes', note: 'notes', description: 'notes', desc: 'notes', comments: 'notes', comment: 'notes',
  stage: 'stage', status: 'stage', leadstage: 'stage', leadstatus: 'stage',
  country: 'country', countryname: 'country', countrycode: 'country', nation: 'country', location: 'country',
  subscribers: 'subscribers', subscribercount: 'subscribers', subs: 'subscribers', followers: 'subscribers',
  channelurl: 'channelUrl', channel: 'channelUrl', channellink: 'channelUrl',
  youtube: 'channelUrl', youtubeurl: 'channelUrl', youtubelink: 'channelUrl', youtubehandle: 'channelUrl',
}

function guessField(header: string): LeadField | '' {
  const normalized = header.toLowerCase().replace(/[\s_\-]/g, '')
  return GUESS_MAP[normalized] ?? ''
}

function buildInitialMapping(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {}
  const used = new Set<LeadField>()
  for (const h of headers) {
    const guess = guessField(h)
    if (guess && !used.has(guess)) {
      mapping[h] = guess
      used.add(guess)
    } else {
      mapping[h] = ''
    }
  }
  return mapping
}

// ─── Mapping application ──────────────────────────────────────────────────────

const NULL_VALUES = new Set(['', 'null', 'NULL', 'N/A', 'n/a', 'NA'])

function coerceEmpty(raw: string | undefined): string {
  const v = (raw ?? '').trim()
  return NULL_VALUES.has(v) ? '' : v
}

interface ApplyResult {
  leads: CreateLeadData[]
  skippedNoEmail: number
}

function applyMapping(
  headers: string[],
  rows: string[][],
  mapping: ColumnMapping,
): ApplyResult {
  const fieldCol: Partial<Record<LeadField, number>> = {}
  headers.forEach((h, i) => {
    const f = mapping[h]
    if (f) fieldCol[f] = i
  })

  const get = (row: string[], field: LeadField): string => {
    const idx = fieldCol[field]
    return idx !== undefined ? coerceEmpty(row[idx]) : ''
  }

  const leads: CreateLeadData[] = []
  let skippedNoEmail = 0

  for (const row of rows) {
    const email = get(row, 'email')
    if (!email) { skippedNoEmail++; continue }

    const subscribersRaw = get(row, 'subscribers')
    const parsed = subscribersRaw !== '' ? parseInt(subscribersRaw, 10) : NaN
    const subscribers = !Number.isNaN(parsed) ? parsed : undefined

    const lead: CreateLeadData = {
      email,
      firstName: get(row, 'firstName'),
      lastName:  get(row, 'lastName'),
      company:   get(row, 'company'),
    }

    const phone      = get(row, 'phone');      if (phone)      lead.phone      = phone
    const linkedinUrl = get(row, 'linkedinUrl'); if (linkedinUrl) lead.linkedinUrl = linkedinUrl
    const notes      = get(row, 'notes');      if (notes)      lead.notes      = notes
    const stage      = get(row, 'stage');      if (stage)      lead.stage      = stage.toUpperCase()
    const country    = get(row, 'country');    if (country)    lead.country    = country
    const channelUrl = get(row, 'channelUrl'); if (channelUrl) lead.channelUrl = channelUrl
    if (subscribers !== undefined) lead.subscribers = subscribers

    leads.push(lead)
  }

  return { leads, skippedNoEmail }
}

// ─── Component ────────────────────────────────────────────────────────────────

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

export function CsvImportModal({ isOpen, onClose, onSuccess }: CsvImportModalProps) {
  const [step, setStep]                   = useState<Step>('upload')
  const [rawHeaders, setRawHeaders]       = useState<string[]>([])
  const [rawRows, setRawRows]             = useState<string[][]>([])
  const [mapping, setMapping]             = useState<ColumnMapping>({})
  const [mappedLeads, setMappedLeads]     = useState<CreateLeadData[]>([])
  const [skippedNoEmail, setSkippedNoEmail] = useState(0)
  const [importing, setImporting]         = useState(false)
  const [result, setResult]               = useState<ImportLeadsResult | null>(null)
  const [dragOver, setDragOver]           = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const reset = () => {
    setStep('upload')
    setRawHeaders([])
    setRawRows([])
    setMapping({})
    setMappedLeads([])
    setSkippedNoEmail(0)
    setResult(null)
    setImporting(false)
  }

  const handleClose = () => { reset(); onClose() }

  const processFile = useCallback((file: File) => {
    if (!file.name.toLowerCase().endsWith('.csv')) {
      toast.error('Please upload a .csv file')
      return
    }
    const reader = new FileReader()
    reader.onload = (e) => {
      const text = e.target?.result as string
      const lines = text.split(/\r?\n/).filter((l) => l.trim())
      if (lines.length < 2) {
        toast.error('CSV must have a header row and at least one data row.')
        return
      }
      if (lines.length - 1 > 500) {
        toast.error('File contains more than 500 rows. Please split into smaller files.')
        return
      }
      const headers = parseCSVRow(lines[0])
      if (headers.length === 0 || headers.every((h) => !h)) {
        toast.error('Could not detect column headers in the first row.')
        return
      }
      const rows = lines.slice(1).map((l) => parseCSVRow(l))
      setRawHeaders(headers)
      setRawRows(rows)
      setMapping(buildInitialMapping(headers))
      setStep('map')
    }
    reader.readAsText(file)
  }, [])

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      setDragOver(false)
      const file = e.dataTransfer.files[0]
      if (file) processFile(file)
    },
    [processFile],
  )

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) processFile(file)
    e.target.value = ''
  }

  const updateMapping = (header: string, field: LeadField | '') => {
    setMapping((prev) => ({ ...prev, [header]: field }))
  }

  // Validate email mapping before allowing Continue
  const emailMappedCols = rawHeaders.filter((h) => mapping[h] === 'email')
  const emailError =
    emailMappedCols.length === 0
      ? 'Map exactly one CSV column to "Email" before continuing.'
      : emailMappedCols.length > 1
      ? `"Email" is mapped to ${emailMappedCols.length} columns — only one is allowed.`
      : null

  const handleConfirmMapping = () => {
    if (emailError) return
    const { leads, skippedNoEmail: noEmail } = applyMapping(rawHeaders, rawRows, mapping)
    setMappedLeads(leads)
    setSkippedNoEmail(noEmail)
    setStep('preview')
  }

  const handleImport = async () => {
    setImporting(true)
    const { data, error } = await importLeads(mappedLeads)
    setImporting(false)
    if (error) { toast.error(error); return }
    setResult({
      imported: data!.imported,
      skipped:  data!.skipped + skippedNoEmail,
      errors:   data!.errors,
    })
    setStep('done')
    onSuccess()
  }

  // Columns that have an active (non-ignore) mapping, in LEAD_FIELDS order
  const activeMappedFields = LEAD_FIELDS.filter((f) =>
    rawHeaders.some((h) => mapping[h] === f.value),
  )
  const previewRows = mappedLeads.slice(0, 5)

  const getPreviewCell = (lead: CreateLeadData, field: LeadField): string => {
    const val = (lead as unknown as Record<string, unknown>)[field]
    if (val === null || val === undefined || val === '') return '—'
    return String(val)
  }

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="Import Leads from CSV" size="lg">

      {/* ── Upload ─────────────────────────────────────────────────────────── */}
      {step === 'upload' && (
        <div className="space-y-4">
          <div
            role="button"
            tabIndex={0}
            aria-label="Choose a CSV file to import"
            className={`border-2 border-dashed rounded-xl p-10 text-center cursor-pointer transition-colors ${
              dragOver
                ? 'border-accent bg-[rgba(79,142,247,0.08)]'
                : 'border-[rgba(255,255,255,0.12)] hover:border-[rgba(255,255,255,0.25)]'
            }`}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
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
            <div className="text-4xl mb-3 text-muted select-none">↑</div>
            <p className="text-sm font-semibold text-[#f0f0f8]">Drop your CSV file here, or click to browse</p>
            <p className="text-xs text-muted mt-1">Max 500 rows · .csv only · any column layout</p>
          </div>
          <input ref={fileRef} type="file" accept=".csv" aria-label="CSV file" className="sr-only" onChange={handleFileChange} />
          <div className="flex items-center justify-between pt-1">
            <button type="button" onClick={downloadTemplate} className="text-xs text-accent hover:underline">
              Download template CSV
            </button>
            <p className="text-xs text-muted">You’ll map columns to fields on the next step</p>
          </div>
        </div>
      )}

      {/* ── Map columns ────────────────────────────────────────────────────── */}
      {step === 'map' && (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Match each CSV column to a lead field. Auto-guessed from header names — adjust as needed.
          </p>

          {emailError && (
            <div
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
            style={{ maxHeight: '52vh' }}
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
                  <th className="px-3 py-2 text-muted font-medium whitespace-nowrap">CSV Column</th>
                  <th className="px-3 py-2 text-muted font-medium">Sample value</th>
                  <th className="px-3 py-2 text-muted font-medium whitespace-nowrap">Maps to</th>
                </tr>
              </thead>
              <tbody>
                {rawHeaders.map((header) => {
                  const sampleVal = coerceEmpty(rawRows[0]?.[rawHeaders.indexOf(header)])
                  return (
                    <tr
                      key={header}
                      style={{ borderTop: '1px solid rgba(255,255,255,0.04)' }}
                    >
                      <td className="px-3 py-2">
                        <span
                          className="font-mono text-[#f0f0f8]"
                          style={{ fontSize: '11px' }}
                        >
                          {header}
                        </span>
                      </td>
                      <td
                        className="px-3 py-2 text-muted truncate"
                        style={{ maxWidth: '140px', fontSize: '11px' }}
                      >
                        {sampleVal || <span className="italic opacity-40">empty</span>}
                      </td>
                      <td className="px-3 py-2" style={{ minWidth: '150px' }}>
                        <select
                          aria-label={`Map ${header} column`}
                          value={mapping[header] ?? ''}
                          onChange={(e) => updateMapping(header, e.target.value as LeadField | '')}
                          style={SELECT_STYLE}
                        >
                          <option value="">— Ignore —</option>
                          {LEAD_FIELDS.map((f) => (
                            <option key={f.value} value={f.value}>
                              {f.label}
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
            <strong className="text-[#f0f0f8]">Required:</strong> Email, First Name, Last Name, Company — rows missing these will count as errors.
          </p>

          <div className="flex gap-3 pt-1">
            <Button variant="ghost" onClick={() => setStep('upload')} className="flex-1">Back</Button>
            <Button
              onClick={handleConfirmMapping}
              disabled={!!emailError}
              className="flex-1"
            >
              Preview import ({rawRows.length} rows)
            </Button>
          </div>
        </div>
      )}

      {/* ── Preview ────────────────────────────────────────────────────────── */}
      {step === 'preview' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-[#f0f0f8]">
              <span className="font-bold">{mappedLeads.length}</span>{' '}
              lead{mappedLeads.length !== 1 ? 's' : ''} ready to import
              {skippedNoEmail > 0 && (
                <span className="text-muted ml-1.5">
                  · {skippedNoEmail} row{skippedNoEmail !== 1 ? 's' : ''} skipped (no email)
                </span>
              )}
            </p>
            {mappedLeads.length > 5 && (
              <p className="text-xs text-muted">Showing first 5</p>
            )}
          </div>

          {mappedLeads.length === 0 ? (
            <div
              className="rounded-lg p-4 text-sm text-center"
              style={{
                background: 'rgba(239,68,68,0.08)',
                border: '1px solid rgba(239,68,68,0.2)',
                color: '#ef4444',
              }}
            >
              No leads to import — every row was missing an email address.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[rgba(255,255,255,0.07)]">
              <table className="w-full text-xs">
                <thead>
                  <tr
                    className="border-b border-[rgba(255,255,255,0.07)]"
                    style={{ background: 'rgba(255,255,255,0.03)' }}
                  >
                    {activeMappedFields.map((f) => (
                      <th
                        key={f.value}
                        className="px-3 py-2 text-left text-muted font-medium whitespace-nowrap"
                      >
                        {f.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {previewRows.map((lead) => (
                    <tr
                      key={lead.email}
                      className="border-b border-[rgba(255,255,255,0.04)] last:border-0"
                    >
                      {activeMappedFields.map((f) => (
                        <td
                          key={f.value}
                          className="px-3 py-2"
                          style={{
                            color: f.value === 'email' ? '#4f8ef7' : '#f0f0f8',
                            fontFamily: f.value === 'email' ? 'monospace' : undefined,
                            maxWidth: '160px',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {getPreviewCell(lead, f.value)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex gap-3 pt-1">
            <Button variant="ghost" onClick={() => setStep('map')} className="flex-1">Back</Button>
            <Button
              loading={importing}
              onClick={() => void handleImport()}
              disabled={mappedLeads.length === 0}
              className="flex-1"
            >
              Import {mappedLeads.length} lead{mappedLeads.length !== 1 ? 's' : ''}
            </Button>
          </div>
        </div>
      )}

      {/* ── Done ───────────────────────────────────────────────────────────── */}
      {step === 'done' && result && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div className="bg-[rgba(16,185,129,0.1)] border border-[rgba(16,185,129,0.2)] rounded-lg p-4 text-center">
              <div className="text-2xl font-bold text-[#10b981]">{result.imported}</div>
              <div className="text-xs text-muted mt-1">Imported</div>
            </div>
            <div className="bg-[rgba(245,158,11,0.1)] border border-[rgba(245,158,11,0.2)] rounded-lg p-4 text-center">
              <div className="text-2xl font-bold text-[#f59e0b]">{result.skipped}</div>
              <div className="text-xs text-muted mt-1">Skipped</div>
            </div>
            <div className="bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg p-4 text-center">
              <div className="text-2xl font-bold text-[#ef4444]">{result.errors}</div>
              <div className="text-xs text-muted mt-1">Invalid rows</div>
            </div>
          </div>
          <Button onClick={handleClose} className="w-full">Done</Button>
        </div>
      )}
    </Modal>
  )
}
