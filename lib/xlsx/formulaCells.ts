/**
 * Formula detection from workbook metadata.
 *
 * The value parser cannot tell a formula apart from a plain string: a cell like
 *
 *   <c r="A2" t="str"><f>CONCATENATE(B2,"@example.com")</f><v>a@example.com</v></c>
 *
 * is handed back as the string "a@example.com". Judging by the text alone (does
 * it start with "=") therefore misses every formula that has a cached result,
 * which is the normal case for a workbook saved by Excel.
 *
 * So we read the worksheet XML and record which cells carry an `<f>` element.
 * A required field backed by a formula is rejected on that basis regardless of
 * how sound its cached value looks.
 *
 * Formulas are never evaluated — only their presence is noted.
 */
import { openZip, type ZipLimits } from './zip'

/** Maps a worksheet's name to the cells in it that hold formulas. */
export interface WorkbookFormulaMap {
  /** Worksheet name → set of "row:col" keys, both zero-based. */
  byWorksheet: Map<string, Set<string>>
}

export function formulaKey(rowIndex: number, columnIndex: number): string {
  return `${rowIndex}:${columnIndex}`
}

/** Converts an A1-style reference into zero-based row and column indexes. */
export function parseCellRef(ref: string): { row: number; column: number } | null {
  const match = /^([A-Z]+)(\d+)$/.exec(ref)
  if (!match) return null
  const letters = match[1] as string
  const digits = match[2] as string

  let column = 0
  for (const char of letters) {
    column = column * 26 + (char.charCodeAt(0) - 64)
  }
  return { row: Number.parseInt(digits, 10) - 1, column: column - 1 }
}

/**
 * Finds every `<c>` that contains an `<f>` child.
 *
 * Deliberately a scan rather than a full XML parse: we only need cell
 * references, the input is bounded by the ZIP limits, and this keeps the
 * dependency surface at zero.
 */
export function findFormulaCells(sheetXml: string): Set<string> {
  const formulas = new Set<string>()
  // Matches a <c ...> element and its contents up to the closing tag, or a
  // self-closing <c .../> which by definition has no formula.
  const cellPattern = /<c\b([^>]*?)(\/>|>([\s\S]*?)<\/c>)/g

  let match: RegExpExecArray | null
  while ((match = cellPattern.exec(sheetXml)) !== null) {
    const attributes = match[1] ?? ''
    const inner = match[3]
    if (!inner) continue
    // `<f` must start an element, not appear inside text such as "<fake".
    if (!/<f[\s/>]/.test(inner)) continue

    const refMatch = /\br="([A-Z]+\d+)"/.exec(attributes)
    if (!refMatch) continue
    const position = parseCellRef(refMatch[1] as string)
    if (!position) continue

    formulas.add(formulaKey(position.row, position.column))
  }

  return formulas
}

/** Reads workbook.xml to pair each worksheet name with its part path. */
function parseWorksheetPaths(
  workbookXml: string,
  relsXml: string | null,
): Array<{ name: string; path: string }> {
  const relationships = new Map<string, string>()
  if (relsXml) {
    const relPattern = /<Relationship\b([^>]*)\/?>/g
    let rel: RegExpExecArray | null
    while ((rel = relPattern.exec(relsXml)) !== null) {
      const attributes = rel[1] ?? ''
      const id = /\bId="([^"]+)"/.exec(attributes)?.[1]
      const target = /\bTarget="([^"]+)"/.exec(attributes)?.[1]
      if (id && target) {
        const normalized = target.startsWith('/')
          ? target.slice(1)
          : target.startsWith('xl/')
            ? target
            : `xl/${target.replace(/^\.\//, '')}`
        relationships.set(id, normalized)
      }
    }
  }

  const sheets: Array<{ name: string; path: string }> = []
  const sheetPattern = /<sheet\b([^>]*)\/?>/g
  let sheet: RegExpExecArray | null
  let ordinal = 0

  while ((sheet = sheetPattern.exec(workbookXml)) !== null) {
    const attributes = sheet[1] ?? ''
    const rawName = /\bname="([^"]*)"/.exec(attributes)?.[1]
    if (rawName === undefined) continue
    ordinal += 1

    const relId = /\br:id="([^"]+)"/.exec(attributes)?.[1]
    const path = (relId && relationships.get(relId)) || `xl/worksheets/sheet${ordinal}.xml`

    sheets.push({ name: decodeXmlEntities(rawName), path })
  }

  return sheets
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * Builds the formula map for a workbook.
 *
 * Returns an empty map rather than throwing when the archive cannot be
 * inspected: the value parser is the authority on whether a file is readable,
 * and this is additional metadata layered on top. Limit violations *do*
 * propagate, since those are a refusal to process the file at all.
 */
export async function readWorkbookFormulas(
  file: Blob,
  limits?: ZipLimits,
): Promise<WorkbookFormulaMap> {
  const byWorksheet = new Map<string, Set<string>>()

  const zip = await openZip(file, limits)
  const workbookXml = await zip.readText('xl/workbook.xml')
  if (!workbookXml) return { byWorksheet }

  const relsXml = await zip.readText('xl/_rels/workbook.xml.rels')
  const worksheets = parseWorksheetPaths(workbookXml, relsXml)

  for (const worksheet of worksheets) {
    const sheetXml = await zip.readText(worksheet.path)
    if (!sheetXml) continue
    byWorksheet.set(worksheet.name, findFormulaCells(sheetXml))
  }

  return { byWorksheet }
}
