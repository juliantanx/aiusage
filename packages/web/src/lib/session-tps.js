const MEASURED_TPS_TOOLS = new Set(['antigravity', 'kimi', 'dsh'])
const ESTIMATED_TPS_TOOLS = new Set(['codex', 'claude-code'])

/** @param {number | null | undefined} value */
export function formatSessionTps(value) {
  return value == null ? '—' : value.toFixed(1)
}

/**
 * The TPS basis for a session tool, or null when this tool has no defined one.
 * @param {string | null | undefined} tool
 * @returns {'measured' | 'estimated' | null}
 */
export function sessionTpsBasis(tool) {
  if (typeof tool !== 'string') return null
  if (MEASURED_TPS_TOOLS.has(tool)) return 'measured'
  if (ESTIMATED_TPS_TOOLS.has(tool)) return 'estimated'
  return null
}

/**
 * Hover text for a displayed TPS value. Only a real value gets a basis label;
 * an empty cell never claims a source.
 * @param {number | null | undefined} value
 * @param {string | null | undefined} tool
 * @param {(key: string) => string} t
 * @returns {string | undefined}
 */
export function sessionTpsTitle(value, tool, t) {
  if (value == null) return undefined
  const basis = sessionTpsBasis(tool)
  return basis == null ? undefined
    : t(basis === 'measured' ? 'sessions.tpsMeasured' : 'sessions.tpsEstimated')
}
