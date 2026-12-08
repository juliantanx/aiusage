import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { codexLastTokenUsage } from '@aiusage/core'
import { qualifies, timestampMs, type AgentRequestSample } from './session-tps.js'

const MAX_REQUEST_MS = 60 * 60 * 1000

function decode(line: string) {
  try { return JSON.parse(line) } catch { return undefined }
}

function usageCounters(value: any): number[] | undefined {
  const counters = [value?.input_tokens, value?.cached_input_tokens ?? 0, value?.output_tokens]
  if (!counters.every(n => Number.isSafeInteger(n) && n >= 0) || counters[1] > counters[0]) return
  return counters
}

type Request = {
  start: number | undefined
  lastOutput: number
  toolResult?: number
}

export function codexRequestSamples(lines: string[], filePath: string, cutoffMs: number): AgentRequestSample[] {
  const root = decode(lines[0])
  const meta = root?.payload
  const created = timestampMs(meta?.timestamp ?? root?.timestamp)
  // Require the initial rollout. A replaced rollout's tail id differs from the root id.
  const filename = basename(filePath)
  if (root?.type !== 'session_meta' || typeof meta?.id !== 'string' || !meta.id
    || !filename.startsWith('rollout-') || !filename.endsWith(`-${meta.id}.jsonl`)
    || filename.includes('_') || !(created > 0)
    || meta.forked_from_id || meta.forked_from_ordinal_exclusive != null
    || meta.source?.subagent != null || meta.history_base_id) return []

  // The existing importer supplies the storage identity. Root metadata only
  // establishes rollout provenance and the start of the session.
  const samples: AgentRequestSample[] = []
  const seenCounts = new Set<string>()
  let turnStart = 0
  let boundary: number | undefined
  let request: Request | undefined
  let measuredUsage: { time: number; signature: string } | undefined

  for (const line of lines.slice(1)) {
    if (!line.trim()) continue
    const row = decode(line)
    const envelope = row?.event_msg ?? row
    const payload = envelope?.payload
    const type = row?.event_msg ? 'event_msg' : row?.type
    const kind = payload?.type
    const rawTime = envelope?.timestamp
    const time = Number.isSafeInteger(rawTime) ? rawTime : timestampMs(rawTime)

    if (!row || (['event_msg', 'turn_context', 'response_item', 'token_usage_record'].includes(type)
      && (!Number.isFinite(time) || time < created))) {
      request = measuredUsage = boundary = undefined
      continue
    }

    if (type === 'event_msg' && (kind === 'task_started' || kind === 'turn_complete'
      || kind === 'task_complete' || kind === 'turn_aborted' || kind === 'error'
      || kind === 'task_failed' || kind === 'turn_failed')) {
      if (kind === 'turn_aborted' || kind === 'error' || kind === 'task_failed' || kind === 'turn_failed') {
        samples.length = turnStart
      }
      turnStart = samples.length
      request = measuredUsage = boundary = undefined
      continue
    }

    const toolResult = type === 'response_item' && typeof kind === 'string' && kind.endsWith('_output')
    const userMessage = (type === 'response_item' && kind === 'message' && payload.role === 'user')
      || (type === 'event_msg' && kind === 'user_message')
    if (userMessage && request) request = measuredUsage = undefined
    if (type === 'turn_context' || userMessage || toolResult) {
      boundary = Math.max(boundary ?? time, time)
      if (request && toolResult && time >= request.lastOutput) request.toolResult = time
      continue
    }

    const output = (type === 'response_item' && (kind === 'reasoning'
      || (kind === 'message' && payload.role === 'assistant')
      || (typeof kind === 'string' && kind.endsWith('_call'))))
      || (type === 'event_msg' && kind === 'function_call')
    if (output) {
      if (request?.toolResult !== undefined) {
        // More model output after a tool result makes a later usage count ambiguous.
        boundary = request = measuredUsage = undefined
      }
      // Freeze the boundary once any model output belongs to this request.
      request = { start: request ? request.start : boundary, lastOutput: time }
      continue
    }

    if (type === 'token_usage_record') {
      const counters = usageCounters(payload?.usage)
      measuredUsage = counters && { time, signature: counters.join(':') }
      continue
    }

    if (type !== 'event_msg' || kind !== 'token_count') continue
    const last = codexLastTokenUsage(payload)
    // Rate-limit notifications have no usage and can appear during a request.
    if (last == null && payload.info == null && payload.last_token_usage == null) continue
    const counters = usageCounters(last)
    const total = usageCounters(payload.info?.total_token_usage ?? payload.total_token_usage)
    const signature = counters?.join(':')
    const countKey = total ? `total:${total.join(':')}` : `event:${time}:${signature}`
    if (counters) {
      if (seenCounts.has(countKey)) continue
      seenCounts.add(countKey)
    }
    const nextBoundary = request?.toolResult
    if (request?.start !== undefined && counters) {
      const usageEnd = measuredUsage?.signature === signature ? measuredUsage?.time : undefined
      const waitedForTool = request.toolResult !== undefined
        && time >= request.toolResult
      const end = usageEnd ?? (waitedForTool ? request.lastOutput : time)
      const latencyMs = end - request.start
      const outputTokens = counters[2]
      if (request.start >= Math.max(created, cutoffMs) && request.lastOutput >= request.start
        && end >= request.lastOutput && end <= time
        && latencyMs <= MAX_REQUEST_MS && qualifies(outputTokens, latencyMs)) {
        samples.push({
          requestKey: createHash('sha256').update(countKey).digest('hex'),
          outputTokens,
          latencyMs,
        })
      }
    }
    request = measuredUsage = undefined
    boundary = nextBoundary
  }

  return samples
}
