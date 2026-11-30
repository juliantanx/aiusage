import type Database from 'better-sqlite3'
import type { Tool } from '@aiusage/core'
import { extractSessionId, FILE_SCOPED_SESSION_TOOLS } from '../../commands/session-id.js'
import { NEXT_UPDATED_AT } from '../record-version.js'

export function migrateV18(db: Database.Database): void {
  // Hermes output includes reasoning. Keep logged costs and reprice the rows
  // we priced, including sessions whose original database is no longer available.
  const affected = "tool = 'hermes' AND origin = 'local' AND thinking_tokens > 0 AND output_tokens > 0"
  db.exec(`
    INSERT OR IGNORE INTO pending_cost_recalc (record_id)
    SELECT id FROM records WHERE ${affected} AND cost_source = 'pricing'
  `)
  db.prepare(`
    UPDATE records
    SET output_tokens = MAX(0, output_tokens - thinking_tokens), updated_at = ${NEXT_UPDATED_AT}
    WHERE ${affected}
  `).run(Date.now())

  // Record ids stay the same. Republishing updates the session key on peers.
  const placeholders = FILE_SCOPED_SESSION_TOOLS.map(() => '?').join(', ')
  const sessions = db.prepare(`
    SELECT DISTINCT tool, source_file, session_id FROM records
    WHERE origin = 'local' AND source_file LIKE '%.jsonl' AND (
      (tool IN (${placeholders}) AND session_id = 'unknown')
      OR (tool IN ('claude-code', 'openclaw', 'copilot')
          AND instr(session_id, char(92)) > 0)
    )
  `).all(...FILE_SCOPED_SESSION_TOOLS) as { tool: Tool; source_file: string; session_id: string }[]
  const update = db.prepare(`
    UPDATE records SET session_id = ?, updated_at = ${NEXT_UPDATED_AT}
    WHERE tool = ? AND source_file = ? AND session_id = ? AND origin = 'local'
  `)
  const now = Date.now()
  for (const { tool, source_file, session_id } of sessions) {
    const legacyPathId = source_file.split('/').at(-1)?.replace('.jsonl', '')
    if (session_id !== 'unknown' && session_id !== legacyPathId) continue
    const session = extractSessionId(source_file, tool)
    if (session !== session_id) update.run(session, now, tool, source_file, session_id)
  }

  db.exec(`
    DROP INDEX IF EXISTS idx_records_origin;
    CREATE INDEX IF NOT EXISTS idx_records_origin_ts ON records(origin, ts);
    INSERT INTO schema_version (version) VALUES (18);
  `)
}
