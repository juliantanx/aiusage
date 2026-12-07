// Format reference: CC Switch v4.0.46, services/session_usage_dsh.rs (MIT).
export type DshRequest = {
  sessionId: string
  requestKey: string
  provider: string
  model: string
  completedAtMs: number
  latencyMs: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

type Fields = Record<string, unknown>

function fields(value: unknown): Fields | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Fields
    : undefined
}

function parseLine(line: string): Fields | undefined {
  try {
    return fields(JSON.parse(line))
  } catch {
    return undefined
  }
}

function unsigned(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function sessionUuid(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^(?:session-)?([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})$/i.exec(value)
  return match?.[1]?.toLowerCase()
}

/** Parse a decoded file prefix from its header through its last complete JSONL line. */
export function parseDshV4Payload(
  payload: string,
  options: { cutoffMs: number; sessionDirectoryName?: string },
): DshRequest[] {
  const { cutoffMs } = options
  if (!unsigned(cutoffMs) || cutoffMs === 0) return []

  const headerEnd = payload.indexOf('\n')
  if (headerEnd < 0) return []
  const header = parseLine(payload.slice(0, headerEnd))
  if (header?.type !== 'session' || header.version !== 4) return []
  const sessionId = sessionUuid(header.id)
  if (!sessionId) return []
  if (options.sessionDirectoryName !== undefined
    && sessionUuid(options.sessionDirectoryName) !== sessionId) return []

  const starts = new Map<string, number | null>()
  const requests = new Map<string, DshRequest>()
  let offset = headerEnd + 1
  for (let end = payload.indexOf('\n', offset); end !== -1; end = payload.indexOf('\n', offset)) {
    const event = parseLine(payload.slice(offset, end))
    offset = end + 1
    if (!event) {
      starts.clear()
      continue
    }
    const data = fields(event.data)
    if (!data || !unsigned(data.turn) || !unsigned(data.step)) continue
    const { turn, step } = data
    const key = `${turn}:${step}`

    if (event.type === 'step/start') {
      // Duplicate starts at different times make this pair ambiguous.
      const previous = starts.get(key)
      starts.set(key, unsigned(event.time) && (previous === undefined || previous === event.time)
        ? event.time : null)
      continue
    }
    if (event.type !== 'assistant/message') {
      if (event.error != null || data.error != null) starts.delete(key)
      continue
    }

    // A terminal consumes its matching start even when its usage is unusable.
    const startedAtMs = starts.get(key)
    starts.delete(key)
    const completedAtMs = event.time
    if (startedAtMs == null || startedAtMs < cutoffMs
      || !unsigned(completedAtMs) || completedAtMs <= startedAtMs) continue

    const message = fields(data.message)
    const source = fields(message?.source)
    const usage = fields(data.usage)
    if (message?.role !== 'assistant' || !nonempty(message.id)
      || source?.kind !== 'model' || !nonempty(source.provider) || !nonempty(source.model)
      || data.error != null || message.error != null || event.error != null
      || !usage || !unsigned(usage.outputTokens)) continue
    const { inputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0, outputTokens } = usage
    if (!unsigned(inputTokens) || !unsigned(cacheReadTokens) || !unsigned(cacheWriteTokens)) continue

    // Forks can repeat the same native message ID in a different session.
    const requestKey = `dsh:${message.id}`
    if (requests.has(requestKey)) continue
    requests.set(requestKey, {
      sessionId, requestKey,
      provider: source.provider, model: source.model,
      completedAtMs, latencyMs: completedAtMs - startedAtMs,
      inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    })
  }
  return [...requests.values()]
}
