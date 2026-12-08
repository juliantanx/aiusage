import * as zlib from 'node:zlib'

const ZSTD_MAGIC = 0xfd2fb528
const SKIPPABLE_MAGIC_FIRST = 0x184d2a50
const SKIPPABLE_MAGIC_LAST = 0x184d2a5f
const FCS_SIZES = [0, 2, 4, 8]
const DID_SIZES = [0, 1, 2, 4]

function truncated(): never {
  throw new Error('truncated zstd frame')
}

/** End offset of the RFC 8878 frame that starts with its magic at `start`. */
function frameEnd(data: Buffer, start: number): number {
  let offset = start + 4
  if (offset >= data.length) truncated()
  const descriptor = data[offset++]
  if (descriptor & 0x08) throw new Error('reserved zstd frame descriptor bit')
  const singleSegment = (descriptor & 0x20) !== 0
  const fcsFlag = (descriptor >> 6) & 0x03
  const fcsSize = fcsFlag === 0 ? (singleSegment ? 1 : 0) : FCS_SIZES[fcsFlag]
  offset += singleSegment ? 0 : 1
  offset += DID_SIZES[descriptor & 0x03]
  offset += fcsSize
  if (offset > data.length) truncated()

  for (;;) {
    if (offset + 3 > data.length) truncated()
    const header = data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16)
    offset += 3
    const blockType = (header >> 1) & 0x03
    const blockSize = header >>> 3
    if (blockType === 3) throw new Error('reserved zstd block type')
    // An RLE block stores one byte regardless of its decompressed size.
    const bodySize = blockType === 1 ? 1 : blockSize
    if (offset + bodySize > data.length) truncated()
    offset += bodySize
    if (header & 0x01) break
  }
  if (descriptor & 0x04) {
    if (offset + 4 > data.length) truncated()
    offset += 4
  }
  return offset
}

/**
 * Decompress every standard frame in a concatenated Zstd stream and return
 * their output joined in order. Skippable frames are consumed and ignored.
 * A truncated, malformed or incomplete later frame throws before any output
 * is returned, so callers never see a partial stream.
 */
export function decompressZstdFrames(data: Buffer, maxOutputLength: number): Buffer {
  if (!Number.isSafeInteger(maxOutputLength) || maxOutputLength <= 0) {
    throw new Error('invalid zstd output limit')
  }
  const parts: Buffer[] = []
  let total = 0
  let offset = 0
  while (offset < data.length) {
    if (offset + 4 > data.length) truncated()
    const magic = data.readUInt32LE(offset)
    if (magic >= SKIPPABLE_MAGIC_FIRST && magic <= SKIPPABLE_MAGIC_LAST) {
      if (offset + 8 > data.length) truncated()
      offset += 8 + data.readUInt32LE(offset + 4)
      if (offset > data.length) truncated()
      continue
    }
    if (magic !== ZSTD_MAGIC) throw new Error('invalid zstd frame magic')
    const end = frameEnd(data, offset)
    const remaining = maxOutputLength - total
    // Node's zstd decompressor can stop after the first frame, so each frame
    // is decompressed on its own from its structurally determined bounds.
    const output = zlib.zstdDecompressSync(data.subarray(offset, end), {
      maxOutputLength: Math.max(1, remaining),
    })
    total += output.length
    if (total > maxOutputLength) throw new Error('zstd output exceeds limit')
    parts.push(output)
    offset = end
  }
  if (parts.length === 0) throw new Error('zstd stream has no standard frame')
  return Buffer.concat(parts, total)
}
