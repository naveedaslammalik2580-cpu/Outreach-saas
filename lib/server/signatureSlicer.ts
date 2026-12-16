/**
 * Guillotine (XY-cut) slicer for hotspot-enabled signature banners.
 *
 * Nodejs runtime only: uses `sharp` for decode, resize and re-encode. Runs
 * server-side both at save time (persisting SignatureAsset rows) and on the
 * preview endpoint (in-memory). Deterministic and side-effect-free — given the
 * same bytes and hotspots it produces byte-identical output, which is what
 * keeps the preview and the saved signature honest against each other.
 *
 * The output is a partition of the (possibly resized) banner into disjoint
 * rectangles that tile the image exactly, with each hotspot occupying exactly
 * one rectangle. Non-hotspot pieces exist so that the source pixels around the
 * icons render unchanged — the whole point of the feature is a pixel-identical
 * banner with only the chosen spots clickable.
 */
import crypto from 'crypto'
import sharp from 'sharp'
import {
  SIGNATURE_DISPLAY_WIDTH,
  SIGNATURE_PIECE_SCALE,
  MAX_BANNER_PIXELS,
  type Hotspot,
  type HotspotKind,
} from '@/lib/templates/signatureValidation'

const TARGET_IMAGE_WIDTH = SIGNATURE_DISPLAY_WIDTH * SIGNATURE_PIECE_SCALE // 1200

export class SliceError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

/** One rectangle in image-pixel space. */
type Rect = { x: number; y: number; w: number; h: number }
type HotspotRect = Rect & { id: string; kind: HotspotKind }

export type LayoutLeaf = {
  kind: 'leaf'
  pieceIndex: number
  hotspotKind: HotspotKind | null
  hotspotId: string | null
  imageWidth: number
  imageHeight: number
  displayWidth: number
  displayHeight: number
}

export type LayoutSplit = {
  kind: 'split'
  axis: 'horizontal' | 'vertical'
  imageWidth: number
  imageHeight: number
  displayWidth: number
  displayHeight: number
  children: LayoutNode[]
}

export type LayoutNode = LayoutLeaf | LayoutSplit

export type LayoutManifest = {
  version: 1
  topDisplayWidth: number
  topImageWidth: number
  topImageHeight: number
  totalByteSize: number
  tree: LayoutNode
  /** Aligned to LayoutLeaf.pieceIndex. Bytes are `undefined` on manifests
   * reloaded from the database — the bytes live in SignatureAsset rows. */
  pieces: SlicedPieceMeta[]
}

export type SlicedPieceMeta = {
  index: number
  hotspotKind: HotspotKind | null
  hotspotId: string | null
  imageWidth: number
  imageHeight: number
  displayWidth: number
  displayHeight: number
  mimeType: 'image/jpeg' | 'image/png'
  byteSize: number
  sha256: string
}

export type SlicedPiece = SlicedPieceMeta & { bytes: Buffer }

export type SliceResult = {
  manifest: LayoutManifest
  pieces: SlicedPiece[]
  /** True when the assembled JPEGs/PNGs are collectively over the soft budget.
   * Not a hard error; the UI surfaces this as a warning. */
  overSizeBudget: boolean
}

/** Even snap toward the nearest even integer, biased down so the resulting
 * rectangle never grows past the image or another hotspot's edge. */
function evenFloor(value: number): number { return Math.floor(value / 2) * 2 }
function evenCeil(value: number): number { return Math.ceil(value / 2) * 2 }

/** Scale a hotspot from original coordinates into image-pixel space and snap
 * every edge to an even integer. Width/height snap independently so the far
 * edge is preserved: this is what keeps the rectangle inside the image after
 * snapping. */
function scaleAndSnap(h: Hotspot, scaleFactor: number, imgW: number, imgH: number): HotspotRect {
  const x0 = h.x * scaleFactor
  const y0 = h.y * scaleFactor
  const x1 = (h.x + h.w) * scaleFactor
  const y1 = (h.y + h.h) * scaleFactor
  const sx = Math.max(0, evenFloor(x0))
  const sy = Math.max(0, evenFloor(y0))
  const sx1 = Math.min(imgW, evenCeil(x1))
  const sy1 = Math.min(imgH, evenCeil(y1))
  return { id: h.id, kind: h.kind, x: sx, y: sy, w: sx1 - sx, h: sy1 - sy }
}

function containedIn(inner: Rect, outer: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** Would a cut at `line` on `axis` slice through the interior of any hotspot? */
function cutClean(line: number, axis: 'x' | 'y', hotspots: HotspotRect[]): boolean {
  for (const h of hotspots) {
    const start = axis === 'x' ? h.x : h.y
    const end = start + (axis === 'x' ? h.w : h.h)
    if (line > start && line < end) return false
  }
  return true
}

/** Recursive XY-cut. Returns the tree (with pieceIndex not yet assigned) or
 * `null` when the input cannot be partitioned by axis-aligned cuts. */
function partition(
  rect: Rect,
  hotspots: HotspotRect[],
  displayScale: number,
): LayoutNode | null {
  const inside = hotspots.filter(h => containedIn(h, rect))
  const asLeaf = (hotspot: HotspotRect | null): LayoutLeaf => ({
    kind: 'leaf',
    pieceIndex: -1, // assigned later
    hotspotKind: hotspot?.kind ?? null,
    hotspotId: hotspot?.id ?? null,
    imageWidth: rect.w,
    imageHeight: rect.h,
    displayWidth: Math.round(rect.w * displayScale),
    displayHeight: Math.round(rect.h * displayScale),
  })

  if (inside.length === 0) return asLeaf(null)
  if (inside.length === 1 && inside[0]!.x === rect.x && inside[0]!.y === rect.y &&
    inside[0]!.w === rect.w && inside[0]!.h === rect.h) return asLeaf(inside[0]!)

  // Candidate cut lines are the edges of contained hotspots that fall strictly
  // inside the rectangle. Anything else is either an outer edge (no split) or
  // impossible (crosses an outer edge already).
  const xLines = new Set<number>()
  const yLines = new Set<number>()
  for (const h of inside) {
    if (h.x > rect.x && h.x < rect.x + rect.w) xLines.add(h.x)
    if (h.x + h.w > rect.x && h.x + h.w < rect.x + rect.w) xLines.add(h.x + h.w)
    if (h.y > rect.y && h.y < rect.y + rect.h) yLines.add(h.y)
    if (h.y + h.h > rect.y && h.y + h.h < rect.y + rect.h) yLines.add(h.y + h.h)
  }

  // Prefer horizontal cuts (Y axis) first — banner icons row is a horizontal
  // strip, so cutting off top/bottom bands is the most common productive move.
  const tryCut = (line: number, axis: 'x' | 'y'): LayoutNode | null => {
    if (!cutClean(line, axis, inside)) return null
    const [a, b] = axis === 'x'
      ? [{ x: rect.x, y: rect.y, w: line - rect.x, h: rect.h },
         { x: line, y: rect.y, w: rect.x + rect.w - line, h: rect.h }]
      : [{ x: rect.x, y: rect.y, w: rect.w, h: line - rect.y },
         { x: rect.x, y: line, w: rect.w, h: rect.y + rect.h - line }]
    if (a.w < 2 || a.h < 2 || b.w < 2 || b.h < 2) return null
    const left = partition(a, inside, displayScale)
    const right = partition(b, inside, displayScale)
    if (!left || !right) return null
    return {
      kind: 'split',
      axis: axis === 'x' ? 'vertical' : 'horizontal',
      imageWidth: rect.w,
      imageHeight: rect.h,
      displayWidth: Math.round(rect.w * displayScale),
      displayHeight: Math.round(rect.h * displayScale),
      children: [left, right],
    }
  }

  for (const y of Array.from(yLines).sort((a, b) => a - b)) {
    const result = tryCut(y, 'y')
    if (result) return result
  }
  for (const x of Array.from(xLines).sort((a, b) => a - b)) {
    const result = tryCut(x, 'x')
    if (result) return result
  }
  return null
}

/** Assign sequential piece indices in tree order (left-to-right, top-to-bottom)
 * and collect the leaves' rectangles in image space for extraction. */
function collectLeaves(node: LayoutNode, offsetX: number, offsetY: number): Array<{ leaf: LayoutLeaf; rect: Rect }> {
  if (node.kind === 'leaf') return [{ leaf: node, rect: { x: offsetX, y: offsetY, w: node.imageWidth, h: node.imageHeight } }]
  const rows: Array<{ leaf: LayoutLeaf; rect: Rect }> = []
  let cx = offsetX, cy = offsetY
  for (const child of node.children) {
    rows.push(...collectLeaves(child, cx, cy))
    if (node.axis === 'horizontal') cy += child.imageHeight
    else cx += child.imageWidth
  }
  return rows
}

export type SliceInput = {
  bytes: Buffer
  mimeType: string
  hotspots: Hotspot[]
}

const SIZE_WARN_BYTES = 120 * 1024

/**
 * Slice a banner. Pure function of its inputs. Throws `SliceError` on any
 * validation, decode or geometry failure. Callers pass through the message.
 */
export async function sliceBanner({ bytes, mimeType: _mimeType, hotspots }: SliceInput): Promise<SliceResult> {
  // 1. Decode the source. limitInputPixels prevents a decompression bomb; the
  //    upload path already bounds the byte count.
  const image = sharp(bytes, { limitInputPixels: MAX_BANNER_PIXELS, failOn: 'error' })
  const meta = await image.metadata().catch(() => { throw new SliceError('The banner could not be decoded.', 400) })
  const originalW = meta.width, originalH = meta.height
  if (!originalW || !originalH || originalW < 8 || originalH < 8) {
    throw new SliceError('The banner is too small to slice.', 400)
  }
  const hasAlpha = Boolean(meta.hasAlpha)
  const outputMime: 'image/jpeg' | 'image/png' = hasAlpha ? 'image/png' : 'image/jpeg'

  // Reject any hotspot that isn't inside the original image before we scale.
  // Silently clamping into range would let a mis-drawn box succeed with wrong
  // geometry, which is worse than a clear error.
  for (const h of hotspots) {
    if (h.x < 0 || h.y < 0 || h.x + h.w > originalW || h.y + h.h > originalH) {
      throw new SliceError(`Hotspot "${h.kind}" is outside the banner.`, 400)
    }
  }

  // 2. Choose the target image width.
  //    - Source >= 2x display width: downscale to 1200, render at 2x display.
  //    - Otherwise: keep original width, render 1:1.
  //    Even-integer snapping below requires the target dimensions to be even,
  //    which ensures 1x display widths are always integers.
  const twoX = originalW >= TARGET_IMAGE_WIDTH
  const targetImageWidth = twoX ? TARGET_IMAGE_WIDTH : (originalW - (originalW % 2))
  const targetImageHeight = Math.max(2, Math.round(originalH * (targetImageWidth / originalW)))
  const targetImageHeightEven = targetImageHeight - (targetImageHeight % 2)
  const topDisplayWidth = twoX ? SIGNATURE_DISPLAY_WIDTH : targetImageWidth
  const displayScale = topDisplayWidth / targetImageWidth
  const scaleFactor = targetImageWidth / originalW

  // 3. Scale hotspots into image space, snap edges to even integers, and run a
  //    second-pass validation (in image space). The client-side schema has
  //    already checked shape and non-overlap in original space, but rounding
  //    could in principle introduce overlap; we re-verify.
  const scaled = hotspots.map(h => scaleAndSnap(h, scaleFactor, targetImageWidth, targetImageHeightEven))
  const rootRect: Rect = { x: 0, y: 0, w: targetImageWidth, h: targetImageHeightEven }
  for (const h of scaled) {
    if (h.w < 8 || h.h < 8) throw new SliceError(`Hotspot "${h.kind}" is smaller than 8px after snapping.`)
    if (!containedIn(h, rootRect)) throw new SliceError(`Hotspot "${h.kind}" is outside the banner.`)
  }
  for (let i = 0; i < scaled.length; i++) {
    for (let j = i + 1; j < scaled.length; j++) {
      if (rectsOverlap(scaled[i]!, scaled[j]!)) throw new SliceError('Hotspots overlap after snapping to even pixels.')
    }
  }

  // 4. Resize the source once — every leaf is then extracted from the same
  //    normalized buffer, so hotspot pixels line up with what the user drew.
  const normalized = twoX || targetImageHeight !== originalH
    ? await image.resize(targetImageWidth, targetImageHeightEven, { fit: 'fill' }).toBuffer()
    : bytes
  const source = sharp(normalized, { limitInputPixels: MAX_BANNER_PIXELS, failOn: 'error' })

  // 5. Partition. If the hotspot layout is not guillotine-partitionable (for
  //    example three icons at different vertical offsets with no clean cut in
  //    between), reject with a specific message.
  const tree = partition(rootRect, scaled, displayScale)
  if (!tree) {
    throw new SliceError('Icon layout could not be sliced into rectangles. Align the boxes so a straight cut separates them.')
  }

  // 6. Extract, encode, hash every leaf. Piece indices are assigned in reading
  //    order so the DB primary key sequence is stable across saves.
  const leaves = collectLeaves(tree, 0, 0)
  leaves.forEach(({ leaf }, index) => { leaf.pieceIndex = index })

  const pieces: SlicedPiece[] = []
  for (const { leaf, rect } of leaves) {
    // sharp is stateful across .toBuffer() when reused; clone to keep the
    // pipelines independent.
    const extracted = source.clone().extract({ left: rect.x, top: rect.y, width: rect.w, height: rect.h })
    const encoded = outputMime === 'image/jpeg'
      ? await extracted.jpeg({ quality: 84, progressive: true, mozjpeg: true }).withMetadata({}).toBuffer()
      : await extracted.png({ compressionLevel: 9 }).withMetadata({}).toBuffer()
    const sha256 = crypto.createHash('sha256').update(encoded).digest('hex')
    pieces.push({
      index: leaf.pieceIndex,
      hotspotKind: leaf.hotspotKind,
      hotspotId: leaf.hotspotId,
      imageWidth: leaf.imageWidth,
      imageHeight: leaf.imageHeight,
      displayWidth: leaf.displayWidth,
      displayHeight: leaf.displayHeight,
      mimeType: outputMime,
      byteSize: encoded.length,
      sha256,
      bytes: encoded,
    })
  }

  const totalByteSize = pieces.reduce((sum, piece) => sum + piece.byteSize, 0)
  const manifest: LayoutManifest = {
    version: 1,
    topDisplayWidth,
    topImageWidth: targetImageWidth,
    topImageHeight: targetImageHeightEven,
    totalByteSize,
    tree,
    pieces: pieces.map(({ bytes: _bytes, ...meta }) => meta),
  }

  return { manifest, pieces, overSizeBudget: totalByteSize > SIZE_WARN_BYTES }
}
