import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname } from 'node:path'
import * as zlib from 'node:zlib'
import { generateRecordId } from '@aiusage/core'
import type Database from 'better-sqlite3'
import { insertRecord, LOCAL_RECORDS_WHERE } from '../db/records.js'
import { dshSessionRoot, findDshSessionFiles } from '../dsh-discovery.js'
import { replaceSessionTps, type AgentRequestSample } from '../session-tps.js'
import type { WatermarkManager } from '../watermark.js'
import { parseDshV4Payload } from './parse-dsh.js'
import { decompressZstdFrames } from './zstd-frames.js'

const MAX_DECODED_BYTES = 128 * 1024 * 1024

type Owner = { device: string; deviceInstanceId: string; platform?: string }

export function importDsh(db: Database.Database, wm: WatermarkManager, cutoff: number, owner: Owner) {
  const root = dshSessionRoot(homedir(), process.env)
  const warnings = new Set<string>()
  let parsedCount = 0
  if (!root) return { warnings, parsedCount }
  const owned = db.prepare(`SELECT source_file AS file FROM records WHERE id = ?
    AND device_instance_id = ? AND ${LOCAL_RECORDS_WHERE}`)
  for (const file of findDshSessionFiles(root)) {
    try {
      const stat = lstatSync(file)
      const stamp = JSON.stringify([owner.deviceInstanceId, cutoff, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size])
      if (wm.getEntry('dsh', file)?.dshTpsStamp === stamp) continue
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) {
        warnings.add('A DSH session exceeds the supported snapshot size or is not a regular file.')
        continue
      }
      const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      let bytes: Buffer = Buffer.alloc(stat.size)
      try {
        const unchanged = (other: typeof stat) => other.isFile() && stat.dev === other.dev
          && stat.ino === other.ino && stat.size === other.size && stat.ctimeMs === other.ctimeMs
          && stat.mtimeMs === other.mtimeMs
        if (!unchanged(fstatSync(fd))) continue
        let offset = 0
        while (offset < bytes.length) {
          const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
          if (count === 0) break
          offset += count
        }
        if (offset !== bytes.length || !unchanged(fstatSync(fd))) continue
      } finally {
        closeSync(fd)
      }
      if (file.endsWith('.zstd')) {
        if (typeof zlib.zstdDecompressSync !== 'function') {
          warnings.add('DSH compressed sessions require a Node runtime with zstd support.')
          continue
        }
        bytes = decompressZstdFrames(bytes, MAX_DECODED_BYTES)
      }
      const requests = parseDshV4Payload(bytes.toString('utf8'), { cutoffMs: cutoff, sessionDirectoryName: basename(dirname(file)) })
      if (requests.some(request => request.completedAtMs > Date.now())) continue
      parsedCount += db.transaction(() => {
        const samples: AgentRequestSample[] = []
        let inserted = 0
        for (const request of requests) {
          const { requestKey, sessionId, outputTokens, latencyMs, inputTokens, cacheReadTokens,
            cacheWriteTokens, completedAtMs: ts, provider, model } = request
          const id = generateRecordId(owner.deviceInstanceId, requestKey, 0)
          const existing = owned.get(id, owner.deviceInstanceId) as { file: string } | undefined
          if (existing && existing.file !== file) continue
          if (!existing) {
            const now = Date.now()
            insertRecord(db, {
              ...owner, id, sessionId, ts, sourceFile: file,
              lineOffset: Number.parseInt(createHash('sha256').update(requestKey).digest('hex').slice(0, 13), 16),
              tool: 'dsh', inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
              model, provider, thinkingTokens: 0, cost: 0, costSource: 'unknown', ingestedAt: now, updatedAt: now,
            })
            inserted++
          }
          samples.push({ requestKey, outputTokens, latencyMs })
        }
        replaceSessionTps(db, owner.deviceInstanceId, 'dsh', requests[0]?.sessionId ?? '', file, samples)
        return inserted
      }).immediate()
      wm.setEntry('dsh', file, { offset: stat.size, size: stat.size, mtime: stat.mtimeMs, dshTpsStamp: stamp })
      wm.save()
    } catch {
      warnings.add('A DSH session snapshot could not be read or decoded completely.')
    }
  }
  return { warnings, parsedCount }
}
