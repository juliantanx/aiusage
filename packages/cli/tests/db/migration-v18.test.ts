import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { initializeDatabase } from '../../src/db/index.js'
import { migrateV18 } from '../../src/db/migrations/v18.js'
import { insertRecord } from '../../src/db/records.js'
import type { StatsRecord } from '@aiusage/core'

it('corrects historical Hermes usage and file session ids in place', () => {
  const db = new Database(':memory:')
  try {
    initializeDatabase(db)
    db.exec('DELETE FROM schema_version WHERE version = 18')
    const sample: StatsRecord = {
      id: 'old-hermes', ts: 1000, lineOffset: 0, ingestedAt: 1000, updatedAt: 1000,
      syncedAt: 9_000_000_000_000, tool: 'hermes', model: 'claude-sonnet-4', provider: 'anthropic',
      inputTokens: 100, outputTokens: 75, thinkingTokens: 25, cacheReadTokens: 0, cacheWriteTokens: 0,
      cost: 0.25, costSource: 'log', sessionId: 'hermes', sourceFile: '/removed/state.db',
      device: 'host', deviceInstanceId: 'origin',
    }
    const claude = String.raw`C:\Users\me\.claude\projects\proj\abc.jsonl`
    insertRecord(db, sample)
    insertRecord(db, { ...sample, id: 'priced', costSource: 'pricing' })
    insertRecord(db, { ...sample, id: 'peer', origin: 'synced' })
    insertRecord(db, { ...sample, id: 'windows', tool: 'claude-code', sourceFile: claude, sessionId: claude.replace('.jsonl', '') })
    insertRecord(db, { ...sample, id: 'gemini1', tool: 'gemini', sourceFile: '/one/chat.jsonl', sessionId: 'unknown' })
    insertRecord(db, { ...sample, id: 'gemini2', tool: 'gemini', sourceFile: '/two/chat.jsonl', sessionId: 'unknown' })

    db.transaction(() => migrateV18(db))()

    const row = db.prepare('SELECT session_id, output_tokens, thinking_tokens, cost, updated_at FROM records WHERE id = ?')
    expect(row.get('old-hermes')).toMatchObject({
      output_tokens: 50, thinking_tokens: 25, cost: 0.25, updated_at: 9_000_000_000_001,
    })
    expect(db.prepare('SELECT record_id FROM pending_cost_recalc').pluck().all()).toEqual(['priced'])
    expect(row.get('peer')).toMatchObject({ output_tokens: 75, updated_at: 1000 })
    expect(row.get('windows')).toMatchObject({ session_id: 'abc', updated_at: 9_000_000_000_001 })
    expect(row.get('gemini1')).toMatchObject({ session_id: expect.stringMatching(/^chat-/) })
    expect(row.get('gemini1')).not.toEqual(row.get('gemini2'))

    const plan = db.prepare("EXPLAIN QUERY PLAN SELECT SUM(input_tokens) FROM records WHERE origin = 'local' AND ts >= ?").all(1)
    expect(plan).toContainEqual(expect.objectContaining({ detail: expect.stringMatching(/idx_records_origin_ts.*origin=\?.*ts>\?/) }))
  } finally {
    db.close()
  }
})
