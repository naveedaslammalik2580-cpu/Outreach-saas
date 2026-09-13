/**
 * Builds genuine Excel Open XML workbooks for tests.
 *
 * These are real ZIP archives containing real OOXML parts — not CSV text with
 * an .xlsx extension. Entries are written with the STORE method so no
 * compressor is needed; Excel, LibreOffice and our parser all accept that.
 *
 * A `deflate` path is available too, so archive-expansion limits can be tested
 * with genuinely compressed data.
 */

// ── CRC-32 (required by the ZIP local/central headers) ──────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = (crc >>> 8) ^ (CRC_TABLE[(crc ^ byte) & 0xff] as number)
  }
  return (crc ^ 0xffffffff) >>> 0
}

// ── ZIP writer ──────────────────────────────────────────────────────────────

export interface ZipInput {
  name: string
  data: Uint8Array
  /** STORE (0) by default; DEFLATE (8) when `compressed` bytes are supplied. */
  compressed?: Uint8Array
}

function u16(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff]
}

function u32(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
}

export function buildZip(entries: ZipInput[]): Uint8Array {
  const local: number[] = []
  const central: number[] = []
  const offsets: number[] = []

  for (const entry of entries) {
    const nameBytes = Array.from(new TextEncoder().encode(entry.name))
    const payload = entry.compressed ?? entry.data
    const method = entry.compressed ? 8 : 0
    const crc = crc32(entry.data)

    offsets.push(local.length)

    local.push(
      ...u32(0x04034b50),
      ...u16(20), ...u16(0), ...u16(method),
      ...u16(0), ...u16(0),
      ...u32(crc),
      ...u32(payload.length),
      ...u32(entry.data.length),
      ...u16(nameBytes.length), ...u16(0),
      ...nameBytes,
      ...payload,
    )
  }

  entries.forEach((entry, index) => {
    const nameBytes = Array.from(new TextEncoder().encode(entry.name))
    const payload = entry.compressed ?? entry.data
    const method = entry.compressed ? 8 : 0
    central.push(
      ...u32(0x02014b50),
      ...u16(20), ...u16(20), ...u16(0), ...u16(method),
      ...u16(0), ...u16(0),
      ...u32(crc32(entry.data)),
      ...u32(payload.length),
      ...u32(entry.data.length),
      ...u16(nameBytes.length), ...u16(0), ...u16(0),
      ...u16(0), ...u16(0), ...u32(0),
      ...u32(offsets[index] as number),
      ...nameBytes,
    )
  })

  const centralOffset = local.length
  const eocd = [
    ...u32(0x06054b50),
    ...u16(0), ...u16(0),
    ...u16(entries.length), ...u16(entries.length),
    ...u32(central.length),
    ...u32(centralOffset),
    ...u16(0),
  ]

  return new Uint8Array([...local, ...central, ...eocd])
}

/** Compresses with the platform deflate, for archive-limit tests. */
export async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

// ── OOXML parts ─────────────────────────────────────────────────────────────

const enc = (text: string) => new TextEncoder().encode(text)

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function columnName(index: number): string {
  let name = ''
  let n = index + 1
  while (n > 0) {
    const remainder = (n - 1) % 26
    name = String.fromCharCode(65 + remainder) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

/**
 * One worksheet cell.
 *
 * `formula` emits a real `<f>` element with `t="str"`, exactly as Excel writes
 * a calculated cell. Supply `value` alongside it for a cached result, or omit
 * it for a formula that has never been computed.
 */
export interface CellSpec {
  value?: string
  formula?: string
}

export type RowSpec = Array<CellSpec | string | null>

export interface WorksheetSpec {
  name: string
  rows: RowSpec[]
}

function renderCell(ref: string, cell: CellSpec | string | null): string {
  if (cell === null || cell === undefined) return ''

  if (typeof cell === 'string') {
    if (cell === '') return ''
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`
  }

  if (cell.formula !== undefined) {
    // t="str" is the Excel cell type for a formula result.
    const cached = cell.value === undefined ? '' : `<v>${escapeXml(cell.value)}</v>`
    return `<c r="${ref}" t="str"><f>${escapeXml(cell.formula)}</f>${cached}</c>`
  }

  if (!cell.value) return ''
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.value)}</t></is></c>`
}

function renderSheet(spec: WorksheetSpec): string {
  const rows = spec.rows
    .map((row, rowIndex) => {
      const cells = row
        .map((cell, columnIndex) => renderCell(`${columnName(columnIndex)}${rowIndex + 1}`, cell))
        .join('')
      return `<row r="${rowIndex + 1}">${cells}</row>`
    })
    .join('')

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rows}</sheetData>` +
    '</worksheet>'
  )
}

export interface WorkbookOptions {
  /** Extra entries, for corrupt/oversized archive scenarios. */
  extraEntries?: ZipInput[]
}

/** Assembles a complete, Excel-compatible .xlsx byte array. */
export function buildWorkbook(
  worksheets: WorksheetSpec[],
  options: WorkbookOptions = {},
): Uint8Array {
  const sheetEntries = worksheets.map((sheet, index) => ({
    name: `xl/worksheets/sheet${index + 1}.xml`,
    data: enc(renderSheet(sheet)),
  }))

  const sheetTags = worksheets
    .map(
      (sheet, index) =>
        `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    .join('')

  const relTags = worksheets
    .map(
      (_, index) =>
        `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    )
    .join('')

  const overrides = worksheets
    .map(
      (_, index) =>
        `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('')

  return buildZip([
    {
      name: '[Content_Types].xml',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          overrides +
          '</Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>',
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          `<sheets>${sheetTags}</sheets>` +
          '</workbook>',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          relTags +
          '</Relationships>',
      ),
    },
    ...sheetEntries,
    ...(options.extraEntries ?? []),
  ])
}

/** Convenience: a single-worksheet workbook from a header row plus data rows. */
export function buildSimpleWorkbook(
  headers: string[],
  rows: RowSpec[],
  sheetName = 'Sheet1',
): Uint8Array {
  return buildWorkbook([{ name: sheetName, rows: [headers, ...rows] }])
}

/** Wraps workbook bytes in a `File`, as the upload wizard receives them. */
export function workbookFile(bytes: Uint8Array, name = 'leads.xlsx'): File {
  return new File([bytes as BlobPart], name, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}
