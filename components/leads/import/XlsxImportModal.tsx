'use client'

/**
 * Lead-import wizard (Excel .xlsx and CSV).
 *
 * Upload → (worksheet) → map columns → validate & review → import → batch.
 *
 * The file is parsed entirely in the browser. The server is consulted only
 * for duplicate context (which emails the target user already owns) and for the
 * import itself. No email is created or sent at any point.
 */
import { useCallback, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { useAuth } from '@/lib/context/auth-context'
import {
  previewImport,
  confirmImport as confirmImportOnServer,
  type ImportLeadsResult,
} from '@/lib/client/leads'
import { createBatch } from '@/lib/client/batches'
import { getMembers, MEMBERS_KEY, type WorkspaceMember } from '@/lib/client/workspace'
import {
  buildInitialMapping,
  importableRows,
  type ColumnMapping,
} from '@/lib/xlsx/buildRows'
import {
  assertRowLimit,
  WorkbookError,
  type ParsedWorksheet,
} from '@/lib/xlsx/parseWorkbook'
import { parseImportFile } from '@/lib/xlsx/parseImportFile'
import {
  EMPTY_IMPORT_SUMMARY,
  type ImportField,
  type ImportRow,
  type ImportSummary,
} from '@/lib/workflow/types'
import { UploadStep } from './UploadStep'
import { WorksheetStep } from './WorksheetStep'
import { MappingStep } from './MappingStep'
import { ReviewStep } from './ReviewStep'
import useSWR from 'swr'

type Step = 'upload' | 'worksheet' | 'map' | 'review' | 'done'

interface XlsxImportModalProps {
  isOpen: boolean
  onClose: () => void
  onSuccess: () => void
}

const SELECT_STYLE: React.CSSProperties = {
  background: 'rgb(var(--color-bg2))',
  border: '1px solid rgb(var(--color-border))',
  color: 'rgb(var(--color-ink))',
  borderRadius: '0.5rem',
  padding: '0.4rem 0.6rem',
  fontSize: '14px',
  width: '100%',
  cursor: 'pointer',
  minHeight: '2.25rem',
}

export function XlsxImportModal({ isOpen, onClose, onSuccess }: XlsxImportModalProps) {
  const { user, isAdmin } = useAuth()

  const [step, setStep] = useState<Step>('upload')
  const [sheets, setSheets] = useState<ParsedWorksheet[]>([])
  const [sheetName, setSheetName] = useState<string | null>(null)
  const [mapping, setMapping] = useState<ColumnMapping>([])
  const [rows, setRows] = useState<ImportRow[]>([])
  /**
   * Identifier of the server-validated preview these rows came from.
   *
   * Confirmation sends only this id: the rows on screen are a rendering of the
   * server's verdict, never the payload that decides what gets created.
   */
  const [previewId, setPreviewId] = useState<string | null>(null)
  /** The exact file the server validated, kept so a change invalidates it. */
  const [file, setFile] = useState<File | null>(null)
  const [summary, setSummary] = useState<ImportSummary>(EMPTY_IMPORT_SUMMARY)
  const [result, setResult] = useState<ImportLeadsResult | null>(null)
  const [targetUserId, setTargetUserId] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [creatingBatch, setCreatingBatch] = useState(false)

  // Admins may import on another member's behalf.
  const { data: membersRes } = useSWR(isOpen && isAdmin ? MEMBERS_KEY : null, getMembers)
  const members: WorkspaceMember[] = membersRes?.data ?? []

  const effectiveTargetId = targetUserId || user?.id || ''
  const targetName =
    members.find((m) => m.id === effectiveTargetId)?.name ??
    (effectiveTargetId === user?.id ? (user?.name ?? 'you') : 'the selected user')

  const sheet = useMemo(
    () => sheets.find((s) => s.name === sheetName) ?? null,
    [sheets, sheetName],
  )

  const reset = useCallback(() => {
    setStep('upload')
    setSheets([])
    setSheetName(null)
    setMapping([])
    setRows([])
    setPreviewId(null)
    setFile(null)
    setSummary(EMPTY_IMPORT_SUMMARY)
    setResult(null)
    setError(null)
    setBusy(false)
    setImporting(false)
    setCreatingBatch(false)
  }, [])

  const handleClose = useCallback(() => {
    reset()
    onClose()
  }, [reset, onClose])

  const handleFile = useCallback(async (file: File) => {
    setError(null)
    setBusy(true)
    // A new file invalidates any preview already produced for the old one.
    setPreviewId(null)
    setFile(file)
    try {
      // Parsed locally only to offer worksheet choice and immediate feedback.
      // The server re-parses these same bytes and its verdict is what counts.
      const parsed = await parseImportFile(file)
      setSheets(parsed)
      if (parsed.length === 1) {
        const only = parsed[0] as ParsedWorksheet
        assertRowLimit(only)
        setSheetName(only.name)
        setMapping(buildInitialMapping(only.headers))
        setStep('map')
      } else {
        setSheetName(parsed[0]?.name ?? null)
        setStep('worksheet')
      }
    } catch (err) {
      setError(
        err instanceof WorkbookError
          ? err.message
          : 'That file could not be read. Try re-saving it as .xlsx or .csv.',
      )
    } finally {
      setBusy(false)
    }
  }, [])

  const confirmWorksheet = useCallback(() => {
    if (!sheet) return
    try {
      assertRowLimit(sheet)
    } catch (err) {
      setError(err instanceof WorkbookError ? err.message : 'That worksheet cannot be imported.')
      return
    }
    setMapping(buildInitialMapping(sheet.headers))
    // Choosing a different worksheet invalidates a preview built from another.
    setPreviewId(null)
    setStep('map')
  }, [sheet])

  /**
   * Uploads the file for server-side validation.
   *
   * The rows and totals shown next are the server's, produced from the actual
   * bytes and the current database, so nothing the browser computed can widen
   * what ends up being imported.
   */
  const validate = useCallback(async () => {
    if (!sheet || !file) return
    setBusy(true)
    const { data, error: previewError } = await previewImport({
      file,
      worksheet: sheet.name,
      mapping,
      targetUserId: isAdmin && targetUserId ? targetUserId : undefined,
    })
    setBusy(false)

    if (previewError || !data) {
      setError(previewError ?? 'The server could not validate that file.')
      toast.error(previewError ?? 'The server could not validate that file.')
      return
    }

    setPreviewId(data.previewId)
    setRows(data.rows)
    setSummary(data.summary)
    setError(null)
    setStep('review')
  }, [sheet, file, mapping, isAdmin, targetUserId])

  const confirmImport = useCallback(async () => {
    // Only the preview id crosses the wire. The server already knows which rows
    // it accepted, so the browser cannot smuggle extra ones in at this point.
    if (!previewId || importableRows(rows).length === 0) return

    setImporting(true)
    const { data, error: importError } = await confirmImportOnServer(previewId)
    setImporting(false)

    if (importError || !data) {
      // A stale or expired preview is reported plainly so the user re-uploads.
      setError(importError ?? 'Import failed.')
      toast.error(importError ?? 'Import failed.')
      return
    }
    setResult(data)
    setSummary((prev) => ({ ...prev, imported: data.imported, skipped: data.skipped }))
    setStep('done')
    onSuccess()
  }, [previewId, rows, onSuccess])

  /** Creates the review batch from the leads just imported. */
  const startBatch = useCallback(async () => {
    if (!result) return
    setCreatingBatch(true)
    // Re-read the freshly imported leads by their normalized addresses.
    const emails = new Set(importableRows(rows).map((r) => r.email))
    const { listLeads } = await import('@/lib/client/leads')
    const { data: leadPage } = await listLeads({
      limit: 500,
      ownerId: isAdmin && targetUserId ? targetUserId : undefined,
    })
    const leadIds = (leadPage?.items ?? [])
      .filter((l) => emails.has(l.email.toLowerCase()))
      .map((l) => l.id)

    if (leadIds.length === 0) {
      setCreatingBatch(false)
      toast.error('Could not find the imported leads to build a batch.')
      return
    }

    const { data: batch, error: batchError } = await createBatch({
      name: `Imported ${new Date().toLocaleDateString()} · ${leadIds.length} leads`,
      leadIds,
      ownerId: isAdmin && targetUserId ? targetUserId : undefined,
    })
    setCreatingBatch(false)

    if (batchError || !batch) {
      toast.error(batchError ?? 'Could not create the batch.')
      return
    }
    toast.success('Batch created and ready for review')
    handleClose()
    window.location.href = `/batches/${batch.id}`
  }, [result, rows, isAdmin, targetUserId, handleClose])

  const targetPicker =
    isAdmin && members.length > 0 ? (
      <div>
        <label
          htmlFor="import-target-user"
          className="block text-xs font-semibold text-ink mb-1.5"
        >
          Import for
        </label>
        <select
          id="import-target-user"
          value={effectiveTargetId}
          onChange={(e) => setTargetUserId(e.target.value)}
          style={SELECT_STYLE}
        >
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name} ({member.role})
            </option>
          ))}
        </select>
        <p className="text-xs text-muted mt-1.5">
          Duplicates are checked against this user&apos;s existing leads only.
        </p>
      </div>
    ) : null

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Import leads"
      size="lg"
    >
      {step === 'upload' && (
        <UploadStep
          onFile={(file) => void handleFile(file)}
          error={error}
          busy={busy}
          targetPicker={targetPicker}
        />
      )}

      {step === 'worksheet' && (
        <WorksheetStep
          sheets={sheets}
          selected={sheetName}
          onSelect={setSheetName}
          onBack={() => {
            reset()
          }}
          onContinue={confirmWorksheet}
        />
      )}

      {step === 'map' && sheet && (
        <MappingStep
          sheet={sheet}
          mapping={mapping}
          onChange={(columnIndex: number, field: ImportField | '') =>
            setMapping((prev) => {
              const next = [...prev]
              next[columnIndex] = field
              return next
            })
          }
          onBack={() => setStep(sheets.length > 1 ? 'worksheet' : 'upload')}
          onContinue={() => void validate()}
          validating={busy}
        />
      )}

      {step === 'review' && (
        <ReviewStep
          rows={rows}
          summary={summary}
          targetName={targetName}
          importing={importing}
          onBack={() => setStep('map')}
          onConfirm={() => void confirmImport()}
        />
      )}

      {step === 'done' && result && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <div className="bg-[rgba(16,185,129,0.1)] border border-[rgba(16,185,129,0.2)] rounded-lg p-4 text-center">
              <div className="text-2xl font-bold text-success">{result.imported}</div>
              <div className="text-xs text-muted mt-1">Imported</div>
            </div>
            <div className="bg-[rgba(245,158,11,0.1)] border border-[rgba(245,158,11,0.2)] rounded-lg p-4 text-center">
              <div className="text-2xl font-bold text-warning">{result.skipped}</div>
              <div className="text-xs text-muted mt-1">Skipped</div>
            </div>
            <div className="bg-[rgba(239,68,68,0.1)] border border-[rgba(239,68,68,0.2)] rounded-lg p-4 text-center">
              <div className="text-2xl font-bold text-danger">{result.invalid}</div>
              <div className="text-xs text-muted mt-1">Invalid</div>
            </div>
          </div>

          <p className="text-xs text-muted">
            Leads are imported but nothing has been scheduled or sent. Create a
            batch to review a template, confirm the sender and schedule sending —
            approval is a separate, explicit step.
          </p>

          <div className="flex gap-3">
            <Button variant="ghost" onClick={handleClose} className="flex-1">
              Done
            </Button>
            <Button
              onClick={() => void startBatch()}
              loading={creatingBatch}
              disabled={result.imported === 0}
              className="flex-1"
            >
              Create review batch
            </Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
