import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it } from 'vitest'
import { runParse } from '../../src/commands/parse.js'
import { AIUSAGE_DIR } from '../../src/config.js'
import { initializeDatabase } from '../../src/db/index.js'

it('re-imports Gemini token logs after an upgrade and reads new messages at their byte offsets', async () => {
  const source = join(AIUSAGE_DIR, 'gemini')
  const session = join(source, 'session-one.jsonl')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(AIUSAGE_DIR, 'config.json'), JSON.stringify({ sources: { gemini: source } }))
  const message = (id: string) => JSON.stringify({
    id, type: 'gemini', model: 'gemini-3.1-pro', timestamp: '2026-10-01T00:00:00Z', content: '你好',
    tokens: { input: 12_000, output: 300, cached: 9_000, thoughts: 150, tool: 20, total: 12_470 },
  })
  writeFileSync(session, '{"cwd":"/work/project"}\n' + message('m1') + '\n')
  const original = statSync(session)
  writeFileSync(join(AIUSAGE_DIR, 'watermark.json'), JSON.stringify({
    files: { gemini: { [session]: { offset: original.size, size: original.size, mtime: original.mtimeMs } } },
  }))
  const db = new Database(':memory:')
  try {
    initializeDatabase(db)
    expect(await runParse(db, 'gemini')).toMatchObject({ parsedCount: 1, errors: [] })
    const select = db.prepare(`
      SELECT line_offset, cwd, input_tokens, output_tokens, cache_read_tokens, thinking_tokens, provider
      FROM records ORDER BY line_offset
    `)
    const metered = { cwd: '/work/project', input_tokens: 3020, output_tokens: 300, cache_read_tokens: 9000, thinking_tokens: 150, provider: 'google' }
    expect(select.all()).toEqual([{ ...metered, line_offset: Buffer.byteLength('{"cwd":"/work/project"}\n') }])

    const repeated = message('m1') + '\n'
    appendFileSync(session, repeated + message('m2') + '\n')
    expect((await runParse(db, 'gemini')).errors).toEqual([])
    expect(select.all()).toEqual([
      { ...metered, line_offset: Buffer.byteLength('{"cwd":"/work/project"}\n') },
      { ...metered, line_offset: original.size + Buffer.byteLength(repeated) },
    ])
  } finally {
    db.close()
  }
})
