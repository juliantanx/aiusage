import type Database from 'better-sqlite3'

export interface AgentRequestSample {
  requestKey: string
  outputTokens: number
  latencyMs: number
}

export const TPS_TOOLS = ['antigravity', 'kimi', 'dsh', 'codex', 'claude-code'] as const

export function qualifies(output: unknown, ms: number): output is number {
  return typeof output === 'number' && Number.isSafeInteger(output) && output >= 0
    && Number.isFinite(ms) && ms > 0
}

export function timestampMs(value: unknown): number {
  return typeof value === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
    ? Date.parse(value) : NaN
}

export function startSessionTps(db: Database.Database, device: string, now: number): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_tps_start (
      device TEXT PRIMARY KEY, cutoff_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_tps_samples (
      device TEXT NOT NULL, tool TEXT NOT NULL, session TEXT NOT NULL, file TEXT NOT NULL,
      request TEXT NOT NULL, output INTEGER NOT NULL, ms REAL NOT NULL,
      PRIMARY KEY (device, tool, session, file, request)
    );
  `)
  db.prepare('INSERT OR IGNORE INTO local_tps_start VALUES (?, ?)').run(device, now)
  return (db.prepare('SELECT cutoff_ms FROM local_tps_start WHERE device = ?').get(device) as { cutoff_ms: number }).cutoff_ms
}

export function replaceSessionTps(db: Database.Database, device: string, tool: string,
  session: string, file: string, samples: AgentRequestSample[]): void {
  const unique = new Map<string, AgentRequestSample | null>()
  for (const sample of samples) {
    if (!qualifies(sample.outputTokens, sample.latencyMs)) continue
    const previous = unique.get(sample.requestKey)
    if (previous === undefined) unique.set(sample.requestKey, sample)
    else if (previous?.latencyMs !== sample.latencyMs || previous?.outputTokens !== sample.outputTokens) {
      unique.set(sample.requestKey, null)
    }
  }
  db.transaction(() => {
    db.prepare('DELETE FROM local_tps_samples WHERE device = ? AND tool = ? AND file = ?').run(device, tool, file)
    const insert = db.prepare('INSERT INTO local_tps_samples VALUES (?, ?, ?, ?, ?, ?, ?)')
    for (const sample of unique.values()) {
      if (sample) insert.run(device, tool, session, file, sample.requestKey, sample.outputTokens, sample.latencyMs)
    }
  })()
}

export function sessionTps(db: Database.Database, device: string | undefined, tool: string,
  session: string, local: boolean): number | null {
  if (!local || !device || device === 'unknown' || !TPS_TOOLS.some(value => value === tool)
    || !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'local_tps_samples'").get()) return null
  const totals = db.prepare(`
    SELECT SUM(output) AS output, SUM(ms) AS ms FROM (
      SELECT MIN(output) AS output, MIN(ms) AS ms FROM local_tps_samples s
      WHERE device = ? AND tool = ? AND session = ? AND EXISTS (
        SELECT 1 FROM records r WHERE r.tool = s.tool AND r.session_id = s.session
          AND r.source_file = s.file AND r.device_instance_id = s.device AND r.origin = 'local'
      )
      GROUP BY request HAVING MIN(output) = MAX(output) AND MIN(ms) = MAX(ms)
    )
  `).get(device, tool, session) as { output: number | null; ms: number | null }
  return totals.ms && totals.output !== null ? totals.output * 1000 / totals.ms : null
}
