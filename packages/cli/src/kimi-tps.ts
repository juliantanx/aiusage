import { createHash } from 'node:crypto'
import { qualifies, type AgentRequestSample } from './session-tps.js'

function wireTime(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return NaN
  const ms = Math.floor(value < 1e12 ? value * 1000 : value)
  return Number.isSafeInteger(ms) ? ms : NaN
}

function duration(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : NaN
}

type Step = { uuid: string; turnStep: string; begin: number; invalid: boolean }

// Wire layout and final-attempt semantics from CC Switch v4.0.46,
// kimi_session.rs (MIT, see ../LICENSE.cc-switch).
export function kimiRequestSamples(lines: string[], agent: string, cutoffMs: number): AgentRequestSample[] {
  let step: Step | undefined
  const completions = new Map<string, AgentRequestSample | undefined>()
  const begins = new Set<string>()
  const steps = new Map<string, { messageId: string; line: string }>()
  for (const line of lines) {
    let row
    try { row = JSON.parse(line) } catch {
      if (line.trim()) step = undefined
      continue
    }
    if (!row || (row.agentId != null && row.agentId !== agent)) continue
    const time = wireTime(row.time)
    if (row.type === 'agent.switched' || row.type === 'agent.turn.started') step = undefined
    if (row.type !== 'context.append_loop_event') continue
    const event = row.event
    if (event?.type === 'step.begin') {
      step = typeof event.uuid === 'string' && event.uuid && typeof event.turnId === 'string'
        && event.turnId && Number.isSafeInteger(event.step) && event.step >= 0
        ? { uuid: event.uuid, turnStep: `${event.turnId}.${event.step}`, begin: time,
          invalid: begins.has(event.uuid) || steps.has(event.uuid) } : undefined
      if (step) begins.add(step.uuid)
      continue
    }
    if (event?.type !== 'step.end' || typeof event.uuid !== 'string' || !event.uuid) continue
    const messageId = event.messageId
    const previous = steps.get(event.uuid)
    if (previous?.line === line) continue
    if (previous) completions.set(previous.messageId, undefined)
    if (typeof messageId === 'string') steps.set(event.uuid, { messageId, line })
    const completed = step?.uuid === event.uuid ? step : undefined
    if (completed) step = undefined
    if (typeof messageId !== 'string' || !messageId) continue
    // The terminal event carries the native duration of the final successful
    // model call itself. The optional llm.request debug event is not required:
    // the matched step pair alone establishes attribution and cutover.
    // The producer's native duration excludes tools and client delays before step.end.
    const latencyMs = duration(event.llmFirstTokenLatencyMs) + duration(event.llmStreamDurationMs)
    const outputTokens = event.usage?.output
    const matchingTurn = event.turnId == null && event.step == null
      || (typeof event.turnId === 'string' && Number.isSafeInteger(event.step)
        && `${event.turnId}.${event.step}` === completed?.turnStep)
    const sample = row.error == null && event.error == null && matchingTurn && !previous && !completions.has(messageId) && completed && !completed.invalid
      && completed.begin >= cutoffMs && completed.begin + latencyMs <= time
      && qualifies(outputTokens, latencyMs)
      ? { requestKey: createHash('sha256').update(messageId).digest('hex'), outputTokens, latencyMs }
      : undefined
    completions.set(messageId, sample)
  }
  return [...completions.values()].filter((sample): sample is AgentRequestSample => sample !== undefined)
}
