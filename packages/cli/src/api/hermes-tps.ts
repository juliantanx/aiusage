import { readFile } from 'node:fs/promises'

interface HermesMeasurement {
  api_request_id?: unknown
  session_id?: unknown
  api_duration?: unknown
  usage?: { output_tokens?: unknown } | null
}

export async function readHermesTps(path: string): Promise<Map<string, number>> {
  const rates = new Map<string, number>()
  let content: string
  try {
    content = await readFile(path, 'utf8')
  } catch {
    // The optional observer may not have started writing yet.
    return rates
  }

  const seen = new Set<string>()
  const totals = new Map<string, { tokens: number; seconds: number }>()
  for (const line of content.split('\n')) {
    if (!line.trim()) continue
    let call: HermesMeasurement | null
    try {
      call = JSON.parse(line)
    } catch {
      continue
    }
    if (!call || typeof call !== 'object') continue
    const { api_request_id: requestId, session_id: sessionId, api_duration: seconds } = call
    const tokens = call.usage?.output_tokens
    if (typeof requestId !== 'string' || !requestId.trim() || seen.has(requestId)) continue
    if (typeof sessionId !== 'string' || !sessionId.trim()) continue
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) continue
    if (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens < 0) continue

    seen.add(requestId)
    const total = totals.get(sessionId) ?? { tokens: 0, seconds: 0 }
    total.tokens += tokens
    total.seconds += seconds
    totals.set(sessionId, total)
  }

  for (const [sessionId, total] of totals) {
    const rate = total.tokens / total.seconds
    if (Number.isFinite(total.seconds) && Number.isFinite(rate)) rates.set(sessionId, rate)
  }
  return rates
}
