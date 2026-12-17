/**
 * Minimal, bounded ZIP reader for .xlsx workbooks.
 *
 * An .xlsx file is a ZIP archive of XML parts. The parser we use hands back
 * cell *values* only, so to see structural metadata — specifically which cells
 * hold formulas — we have to read the worksheet XML ourselves.
 *
 * Doing our own extraction also lets us bound it. A small archive can expand to
 * something enormous ("zip bomb"), so every limit below is enforced *while*
 * decompressing, not after: entry count, per-entry output, total output, and
 * compression ratio. Reading stops as soon as a limit is crossed.
 *
 * Uses the platform's `DecompressionStream`, so there is no new dependency and
 * the same code runs in the browser and in Node.
 */

/** Guard rails for archive expansion. */
export interface ZipLimits {
  /** Maximum entries read from the central directory. */
  maxEntries: number
  /** Maximum uncompressed bytes for any single entry. */
  maxEntryBytes: number
  /** Maximum uncompressed bytes across every entry we extract. */
  maxTotalBytes: number
  /** Maximum uncompressed:compressed ratio tolerated for one entry. */
  maxRatio: number
}

// Sized for a 5 MB upload holding at most 500 import rows: a genuine
// workbook's XML parts are far below these caps, while a zip bomb is stopped
// at a fraction of the previous 64 MB / 128 MB expansion budget (finding 53).
export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 128,
  maxEntryBytes: 16 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  maxRatio: 100,
}

export class ZipError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZipError'
  }
}

/**
 * A deliberate refusal on resource grounds (entry count, size, ratio).
 *
 * Kept distinct from a structural ZipError so the importer can show the limit
 * message verbatim while a malformed file gets the generic guidance instead of
 * leaking archive internals.
 */
export class ZipLimitError extends ZipError {
  constructor(message: string) {
    super(message)
    this.name = 'ZipLimitError'
  }
}

interface CentralEntry {
  name: string
  method: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
}

const SIG_EOCD = 0x06054b50
const SIG_CENTRAL = 0x02014b50
const SIG_LOCAL = 0x04034b50

/** Scans backwards for the End Of Central Directory record. */
function findEocd(view: DataView): number {
  // The EOCD is 22 bytes plus an optional comment of at most 65535 bytes.
  const maxBack = Math.min(view.byteLength, 22 + 0xffff)
  for (let i = 22; i <= maxBack; i++) {
    const offset = view.byteLength - i
    if (offset < 0) break
    if (view.getUint32(offset, true) === SIG_EOCD) return offset
  }
  throw new ZipError('Not a ZIP archive: no end-of-central-directory record found.')
}

function readCentralDirectory(view: DataView, limits: ZipLimits): CentralEntry[] {
  const eocd = findEocd(view)
  const entryCount = view.getUint16(eocd + 10, true)
  const directoryOffset = view.getUint32(eocd + 16, true)

  if (entryCount > limits.maxEntries) {
    throw new ZipLimitError(
      `This workbook contains ${entryCount} archive entries, over the ${limits.maxEntries} limit.`,
    )
  }

  const entries: CentralEntry[] = []
  let offset = directoryOffset

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > view.byteLength) {
      throw new ZipError('Corrupt archive: central directory is truncated.')
    }
    if (view.getUint32(offset, true) !== SIG_CENTRAL) {
      throw new ZipError('Corrupt archive: bad central directory signature.')
    }

    const method = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true)
    const uncompressedSize = view.getUint32(offset + 24, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const localHeaderOffset = view.getUint32(offset + 42, true)

    const nameBytes = new Uint8Array(view.buffer, view.byteOffset + offset + 46, nameLength)
    const name = new TextDecoder().decode(nameBytes)

    // Refuse before decompressing anything.
    if (uncompressedSize > limits.maxEntryBytes) {
      throw new ZipLimitError(
        `Archive entry “${name}” declares ${uncompressedSize} bytes, over the per-entry limit.`,
      )
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > limits.maxRatio) {
      throw new ZipLimitError(
        `Archive entry “${name}” has a suspicious compression ratio and was rejected.`,
      )
    }

    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset })
    offset += 46 + nameLength + extraLength + commentLength
  }

  return entries
}

/** Locates an entry's payload, whose true start is behind its local header. */
function payloadRange(view: DataView, entry: CentralEntry): { start: number; end: number } {
  const header = entry.localHeaderOffset
  if (header + 30 > view.byteLength) {
    throw new ZipError('Corrupt archive: local header is out of range.')
  }
  if (view.getUint32(header, true) !== SIG_LOCAL) {
    throw new ZipError('Corrupt archive: bad local header signature.')
  }
  const nameLength = view.getUint16(header + 26, true)
  const extraLength = view.getUint16(header + 28, true)
  const start = header + 30 + nameLength + extraLength
  const end = start + entry.compressedSize
  if (end > view.byteLength) {
    throw new ZipError('Corrupt archive: entry data is truncated.')
  }
  return { start, end }
}

async function inflateRaw(bytes: Uint8Array, limit: number, name: string): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))

  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  // Enforce the cap while reading, so a bomb is stopped mid-expansion rather
  // than after it has already been materialised.
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => undefined)
        throw new ZipLimitError(
          `Archive entry “${name}” expanded past the ${limit}-byte limit and was rejected.`,
        )
      }
      chunks.push(value)
    }
  }

  const out = new Uint8Array(total)
  let cursor = 0
  for (const chunk of chunks) {
    out.set(chunk, cursor)
    cursor += chunk.byteLength
  }
  return out
}

export interface ZipEntryReader {
  /** Names of every entry in the archive. */
  names: string[]
  /** Extracts one entry as text, or null when the entry is absent. */
  readText: (name: string) => Promise<string | null>
}

/**
 * Opens an archive and returns a lazy reader.
 *
 * Entries are extracted on demand so a workbook with many sheets does not have
 * to be expanded in full just to inspect one of them.
 */
export async function openZip(
  file: Blob,
  limits: ZipLimits = DEFAULT_ZIP_LIMITS,
): Promise<ZipEntryReader> {
  const buffer = await file.arrayBuffer()
  if (buffer.byteLength < 22) {
    throw new ZipError('That file is too small to be a valid workbook.')
  }
  const view = new DataView(buffer)
  const entries = readCentralDirectory(view, limits)
  const byName = new Map(entries.map((e) => [e.name, e]))

  let extracted = 0

  const readText = async (name: string): Promise<string | null> => {
    const entry = byName.get(name)
    if (!entry) return null

    const budget = Math.min(limits.maxEntryBytes, limits.maxTotalBytes - extracted)
    if (budget <= 0) {
      throw new ZipLimitError('This workbook expands past the total size limit.')
    }

    const { start, end } = payloadRange(view, entry)
    const raw = new Uint8Array(buffer, start, end - start)

    let bytes: Uint8Array
    if (entry.method === 0) {
      if (raw.byteLength > budget) {
        throw new ZipLimitError(`Archive entry “${name}” is larger than the remaining budget.`)
      }
      bytes = raw
    } else if (entry.method === 8) {
      bytes = await inflateRaw(raw, budget, name)
    } else {
      throw new ZipError(
        `Archive entry “${name}” uses an unsupported compression method (${entry.method}).`,
      )
    }

    extracted += bytes.byteLength
    return new TextDecoder().decode(bytes)
  }

  return { names: entries.map((e) => e.name), readText }
}
