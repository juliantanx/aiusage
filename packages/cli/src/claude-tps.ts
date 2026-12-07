import { createHash } from 'node:crypto'
import { qualifies, timestampMs } from './session-tps.js'

// Structured transcript field reference: CC Switch v4.0.46 (MIT).
const MAX_CLAUDE_REQUEST_MS = 3_600_000
type Totals = { outputTokens: number; latencyMs: number }

type Reply = {
  requestRef: string
  firstMs: number
  endMs: number
  finalMs: number
  outputTokens: unknown
  ambiguous: boolean
}

export function claudeRequestSamples(lines: string[], cutoffMs: number, sessionId: string) {
  const requests = new Map<string, number>()
  const replies = new Map<string, Reply>()
  for (const line of lines) {
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row?.sessionId != null && row.sessionId !== sessionId) continue
    const time = timestampMs(row?.timestamp)
    if (row?.type === 'api-request' && typeof row.id === 'string' && row.id) {
      const previous = requests.get(row.id)
      requests.set(row.id, row.error == null && (previous === undefined || previous === time) ? time : NaN)
      continue
    }
    const message = row?.message
    if (row?.type !== 'assistant' || typeof message?.id !== 'string' || !message.id
      || message.model === '<synthetic>') continue

    let reply = replies.get(message.id)
    if (!reply) {
      reply = {
        requestRef: typeof row.requestRef === 'string' ? row.requestRef : '',
        firstMs: row.apiBlockIndex === 0 ? time : NaN,
        endMs: time,
        finalMs: -Infinity,
        outputTokens: undefined,
        ambiguous: false,
      }
      replies.set(message.id, reply)
    }
    if (row.error != null || message.error != null
      || (row.requestRef != null && row.requestRef !== reply.requestRef)) reply.ambiguous = true
    reply.endMs = Math.max(reply.endMs, time)
    if (typeof message.stop_reason !== 'string' || !message.stop_reason
      || !Number.isFinite(time)) continue
    const outputTokens = message.usage?.output_tokens
    if (time > reply.finalMs) {
      reply.finalMs = time
      reply.outputTokens = outputTokens
    } else if (time === reply.finalMs && outputTokens !== reply.outputTokens) {
      reply.ambiguous = true
    }
  }

  const byRequest = new Map<string, Totals | null>()
  for (const reply of replies.values()) {
    if (!reply.requestRef) continue
    const startMs = requests.get(reply.requestRef) ?? NaN
    const latencyMs = reply.finalMs - startMs
    const { outputTokens } = reply
    const complete = !reply.ambiguous && startMs <= reply.firstMs
      && reply.finalMs === reply.endMs && startMs >= cutoffMs
      && latencyMs <= MAX_CLAUDE_REQUEST_MS && qualifies(outputTokens, latencyMs)
    byRequest.set(reply.requestRef, complete && !byRequest.has(reply.requestRef)
      ? { outputTokens, latencyMs }
      : null)
  }
  return [...byRequest].flatMap(([requestRef, totals]) => totals ? [{
    requestKey: createHash('sha256').update(requestRef).digest('hex'),
    ...totals,
  }] : [])
}
