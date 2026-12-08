import { expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import * as zlib from 'node:zlib'
import Database from 'better-sqlite3'
import { claudeRequestSamples } from '../../src/claude-tps.js'
import { codexRequestSamples } from '../../src/codex-tps.js'
import { kimiRequestSamples } from '../../src/kimi-tps.js'
import { runParseAntigravity } from '../../src/commands/parse-antigravity.js'
import { runParse } from '../../src/commands/parse.js'
import { extractSessionId } from '../../src/commands/session-id.js'
import { initializeDatabase } from '../../src/db/index.js'
import { AIUSAGE_DIR } from '../../src/config.js'
import { sessionTps } from '../../src/session-tps.js'
import { parseDshV4Payload } from '../../src/commands/parse-dsh.js'

const start = 1_800_000_000_000
const iso = (offset: number) => new Date(start + offset).toISOString()
const lines = (...rows: unknown[]) => rows.map(row => JSON.stringify(row))

it('requires Claude requestRef, the first block and final usage on the same message', () => {
  const parse = (output: number | undefined, requestRef = 'req', failure = false) => {
    const request = { type: 'api-request', id: 'req', timestamp: iso(10), sessionId: 'session' }
    const first = { type: 'assistant', requestRef, apiBlockIndex: 0, timestamp: iso(500), sessionId: 'session', message: { id: 'msg' } }
    const final = { ...first, apiBlockIndex: 1, timestamp: iso(2010), error: failure ? 'synthetic' : undefined,
      message: { id: 'msg', stop_reason: 'end_turn', usage: { output_tokens: output } } }
    return claudeRequestSamples(lines(request, first, final, final), start, 'session')
  }
  expect(parse(12)).toEqual([expect.objectContaining({ outputTokens: 12, latencyMs: 2000 })])
  expect(parse(0)).toEqual([expect.objectContaining({ outputTokens: 0 })])
  expect(parse(undefined)).toEqual([])
  expect(parse(12, 'different')).toEqual([])
  expect(parse(12, 'req', true)).toEqual([])
})

it('estimates Codex from rollout events, excluding a completed tool interval and failed turn', () => {
  const row = (type: string, offset: number, payload: object) => ({ type, timestamp: iso(offset), payload })
  const event = (type: string, offset: number, data = {}) => row('event_msg', offset, { type, ...data })
  const parse = (output: number | undefined, fail = false) => codexRequestSamples(lines(
    row('session_meta', 0, { id: 'native-id' }),
    row('turn_context', 100, {}),
    row('response_item', 1100, { type: 'function_call' }),
    row('response_item', 8100, { type: 'function_call_output' }),
    event('token_count', 8110, { info: { last_token_usage: { input_tokens: 20, output_tokens: output } } }),
    event(fail ? 'turn_aborted' : 'task_complete', 9000),
  ), 'rollout-test-native-id.jsonl', start)
  expect(parse(10)).toEqual([expect.objectContaining({ outputTokens: 10, latencyMs: 1000 })])
  expect(parse(0)).toEqual([expect.objectContaining({ outputTokens: 0 })])
  expect(parse(undefined)).toEqual([])
  expect(parse(10, true)).toEqual([])
})

it('uses Kimi final attempt durations, excluding previous attempts and step-end delay', () => {
  const loop = (time: number, event: object) => ({ type: 'context.append_loop_event', time, event })
  const request = (time: number) => ({ type: 'llm.request', kind: 'loop', agentId: 'main', turnStep: 'turn.1', time })
  const parse = (output: number | undefined, wait: number | undefined, error?: string) => kimiRequestSamples(lines(
    loop(start + 1, { type: 'step.begin', uuid: 'step', turnId: 'turn', step: 1 }),
    request(start + 10), request(start + 8000),
    loop(start + 16000, { type: 'step.end', uuid: 'step', messageId: 'msg', error, usage: { output },
      llmFirstTokenLatencyMs: wait, llmStreamDurationMs: 100 }),
  ), 'main', start)
  expect(parse(10, 50)).toEqual([expect.objectContaining({ outputTokens: 10, latencyMs: 150 })])
  expect(parse(0, 50)).toEqual([expect.objectContaining({ outputTokens: 0 })])
  expect(parse(undefined, 50)).toEqual([])
  expect(parse(10, undefined)).toEqual([])
  expect(parse(10, 50, 'failure')).toEqual([])
})

it('uses Kimi native step durations without the optional llm.request marker', () => {
  const loop = (time: number, event: object) => ({ type: 'context.append_loop_event', time, event })
  const pair = (begin: number, output: number | undefined, error?: string, timing = true) => [
    loop(begin, { type: 'step.begin', uuid: 'step', turnId: 'turn', step: 1 }),
    loop(begin + 1600, { type: 'step.end', uuid: 'step', turnId: 'turn', step: 1, messageId: 'msg', error,
      usage: { output }, ...(timing ? { llmFirstTokenLatencyMs: 500, llmStreamDurationMs: 1000 } : {}) }),
  ]
  const parse = (rows: unknown[]) => kimiRequestSamples(lines(...rows), 'main', start)
  expect(parse(pair(start + 10, 10))).toEqual([expect.objectContaining({ outputTokens: 10, latencyMs: 1500 })])
  expect(parse(pair(start - 1, 10))).toEqual([])
  expect(parse(pair(start + 10, 10, 'failure'))).toEqual([])
  expect(parse(pair(start + 10, 10, undefined, false))).toEqual([])
  const [begin, terminal] = pair(start + 10, 10)
  expect(parse([begin, terminal, { ...terminal, time: start + 1601 }])).toEqual([])
})

it('uses only DSH starts and successful terminals from the same turn and step', () => {
  const id = 'session-12345678-1234-4234-9234-123456789abc'
  const begin = (step: number, time: number) => ({ type: 'step/start', time, data: { turn: 1, step } })
  const terminal = (step: number, outputTokens: number | undefined, error?: string) => ({
    type: 'assistant/message', time: start + 9000,
    data: { turn: 1, step, error, usage: { outputTokens },
      message: { id: 'msg', role: 'assistant', source: { kind: 'model', model: 'model', provider: 'provider' } } },
  })
  const parse = (output: number | undefined) => parseDshV4Payload(lines(
    { type: 'session', version: 4, id }, begin(1, start),
    terminal(1, 550, 'failure'), terminal(1, 550), begin(2, start + 8500),
    terminal(2, output), terminal(2, output),
  ).join('\n') + '\n', { cutoffMs: start, sessionDirectoryName: id })
  expect(parse(10)).toEqual([expect.objectContaining({ outputTokens: 10, latencyMs: 500 })])
  expect(parse(0)).toEqual([expect.objectContaining({ outputTokens: 0 })])
  expect(parse(undefined)).toEqual([])
})

function varint(value: number): Buffer {
  const bytes = []
  while (value >= 128) {
    bytes.push(value % 128 + 128)
    value = Math.floor(value / 128)
  }
  return Buffer.from([...bytes, value])
}
function field(id: number, value: number | Buffer): Buffer {
  return typeof value === 'number'
    ? Buffer.concat([varint(id * 8), varint(value)])
    : Buffer.concat([varint(id * 8 + 2), varint(value.length), value])
}
function stamp(ms: number): Buffer {
  return Buffer.concat([field(1, Math.floor(ms / 1000)), field(2, ms % 1000 * 1_000_000)])
}

it('uses Antigravity response timing and explicit output, excluding retry usage', () => {
  const native = new Database(':memory:')
  try {
    native.exec('CREATE TABLE gen_metadata (idx INTEGER, data BLOB); CREATE TABLE steps (idx INTEGER, metadata BLOB)')
    native.prepare('INSERT INTO steps VALUES (0, ?)').run(Buffer.concat([
      field(1, stamp(start)), field(20, Buffer.alloc(0)),
    ]))
    const identity = (id: string) => [
      field(7, Buffer.from(`message-${id}`)),
      field(11, Buffer.from(`response-${id}`)),
      field(12, Buffer.from(`provider-${id}`)),
    ]
    const parse = (output: number | undefined, first: number | undefined) => {
      native.exec('DELETE FROM gen_metadata')
      const response = Buffer.concat([
        field(4, Buffer.concat([field(2, 20), ...(output === undefined ? [] : [field(3, output)]),
          ...identity('shared')])),
        // Retry ledger entries repeat the successful response ids with higher
        // and lower outputs; they must neither supply nor invalidate the sample.
        field(17, field(2, Buffer.concat([field(3, 999), ...identity('shared')]))),
        field(17, field(2, Buffer.concat([field(3, 1), ...identity('shared')]))),
        ...(first === undefined ? [] : [field(11, stamp(first))]), field(12, stamp(5)),
      ])
      native.prepare('INSERT INTO gen_metadata VALUES (0, ?)').run(Buffer.concat([field(1, response), field(2, 0)]))
      return runParseAntigravity(native, {
        dbPath: 'native.db', now: start + 1000, startIndex: 0, fallbackTs: start,
        device: 'device', deviceInstanceId: 'instance', tpsCutoffMs: start,
      }).tpsSamples
    }
    expect(parse(10, 2)).toEqual([expect.objectContaining({ outputTokens: 10, latencyMs: 7 })])
    expect(parse(0, 2)).toEqual([expect.objectContaining({ outputTokens: 0 })])
    expect(parse(undefined, 2)).toEqual([])
    expect(parse(10, undefined)).toEqual([])
  } finally {
    native.close()
  }
})

it('drops two successful Antigravity records that share a response identity', () => {
  const native = new Database(':memory:')
  try {
    native.exec('CREATE TABLE gen_metadata (idx INTEGER, data BLOB); CREATE TABLE steps (idx INTEGER, metadata BLOB)')
    const identity = (id: string) => [
      field(7, Buffer.from(`message-${id}`)),
      field(11, Buffer.from(`response-${id}`)),
      field(12, Buffer.from(`provider-${id}`)),
    ]
    const generation = (index: number, output: number, first: number, id: string) => {
      const response = Buffer.concat([
        field(4, Buffer.concat([field(2, 20), field(3, output), ...identity(id)])),
        field(11, stamp(first)), field(12, stamp(5)),
      ])
      native.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(index,
        Buffer.concat([field(1, response), field(2, index)]))
    }
    const step = (index: number, reference: number) => {
      native.prepare('INSERT INTO steps VALUES (?, ?)').run(index,
        Buffer.concat([field(1, stamp(start)), field(20, field(3, reference))]))
    }
    generation(0, 10, 2, 'shared')
    generation(1, 20, 3, 'shared')
    step(0, 0)
    step(1, 1)
    expect(runParseAntigravity(native, {
      dbPath: 'native.db', now: start + 1000, startIndex: 0, fallbackTs: start,
      device: 'device', deviceInstanceId: 'instance', tpsCutoffMs: start,
    }).tpsSamples).toEqual([])
  } finally {
    native.close()
  }
})

it('collects new Kimi and DSH requests through runParse without mixing pre-cutover usage', async () => {
  const db = new Database(':memory:')
  const device = 'synthetic-device'
  const root = realpathSync(homedir())
  const kimiRoot = join(root, 'synthetic-kimi')
  const wire = join(kimiRoot, 'workspace', 'kimi-session', 'agents', 'main', 'wire.jsonl')
  const dshRoot = join(root, 'synthetic-dsh')
  const id = '12345678-1234-4234-9234-123456789abc'
  const dsh = join(dshRoot, 'sessions', 'project', 'session-' + id, 'session.v4.jsonl')
  const save = (file: string, rows: unknown[]) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, lines(...rows).join('\n') + '\n')
  }
  const loop = (time: number, event: object) => ({ type: 'context.append_loop_event', time, event })
  const kimiRequest = (id: string, when: number, output: number) => [
    loop(when, { type: 'step.begin', uuid: id, turnId: id, step: 1 }),
    { type: 'llm.request', kind: 'loop', agentId: 'main', turnStep: id + '.1', time: when + 1 },
    loop(when + 1001, { type: 'step.end', uuid: id, messageId: id, model: 'fixture-model',
      usage: { input: 11, output }, llmFirstTokenLatencyMs: 450, llmStreamDurationMs: 550 }),
  ]
  try {
    initializeDatabase(db)
    mkdirSync(AIUSAGE_DIR, { recursive: true })
    writeFileSync(join(AIUSAGE_DIR, 'state.json'), JSON.stringify({ deviceInstanceId: device }))
    vi.stubEnv('AIUSAGE_KIMI_PATH', kimiRoot)
    vi.stubEnv('DSH_HOME', dshRoot)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    const old = kimiRequest('old', start - 3000, 999)
    save(wire, old)
    expect((await runParse(db, 'kimi')).errors).toEqual([])
    const kimiId = extractSessionId(wire, 'kimi')
    expect(sessionTps(db, device, 'kimi', kimiId, true)).toBeNull()
    clock.mockReturnValue(start + 10000)
    save(wire, [...old, ...kimiRequest('new', start + 100, 10)])
    expect((await runParse(db, 'kimi')).errors).toEqual([])
    expect(sessionTps(db, device, 'kimi', kimiId, true)).toBe(10)
    save(dsh, [
      { type: 'session', version: 4, id },
      { type: 'step/start', time: start + 100, data: { turn: 1, step: 1 } },
      { type: 'assistant/message', time: start + 600, data: {
        turn: 1, step: 1, usage: { outputTokens: 0 },
        message: { id: 'zero', role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture-model' } },
      } },
    ])
    expect((await runParse(db, 'dsh')).parsedCount).toBe(1)
    expect((await runParse(db, 'dsh')).parsedCount).toBe(0)
    expect(sessionTps(db, device, 'dsh', id, true)).toBe(0)
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    db.close()
  }
})

it('discovers DSH sessions whose native directory is a bare UUID', async () => {
  const db = new Database(':memory:')
  const device = 'synthetic-dsh-owner'
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'aiusage-dsh-forms-')))
  const dshRoot = join(root, 'harness')
  const bare = '12345678-1234-4234-9234-123456789abc'
  const prefixed = '22345678-1234-4234-9234-123456789abc'
  const save = (file: string, id: string) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, lines(
      { type: 'session', version: 4, id },
      { type: 'step/start', time: start + 100, data: { turn: 1, step: 1 } },
      { type: 'assistant/message', time: start + 600, data: {
        turn: 1, step: 1, usage: { outputTokens: 10 },
        message: { id: `message-${id}`, role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture-model' } },
      } },
    ).join('\n') + '\n')
  }
  try {
    initializeDatabase(db)
    mkdirSync(AIUSAGE_DIR, { recursive: true })
    writeFileSync(join(AIUSAGE_DIR, 'state.json'), JSON.stringify({ deviceInstanceId: device }))
    vi.stubEnv('DSH_HOME', dshRoot)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    expect((await runParse(db, 'dsh')).parsedCount).toBe(0)
    clock.mockReturnValue(start + 10_000)
    save(join(dshRoot, 'sessions', 'project', bare, 'session.v4.jsonl'), bare)
    save(join(dshRoot, 'sessions', 'project', `session-${prefixed}`, 'session.v4.jsonl'), prefixed)
    expect((await runParse(db, 'dsh')).parsedCount).toBe(2)
    expect(sessionTps(db, device, 'dsh', bare, true)).toBe(20)
    expect(sessionTps(db, device, 'dsh', prefixed, true)).toBe(20)
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

const hasNativeZstd = typeof zlib.zstdCompressSync === 'function'
  && typeof zlib.zstdDecompressSync === 'function'

/** Two zstd frames whose boundary falls inside one JSONL line. */
function dshZstdExport() {
  const sessionId = '32345678-1234-4234-9234-123456789abc'
  const event = (type: string, time: number, data: object) => ({ type, time, data })
  const request = (turn: number, step: number, output: number, latency: number) => [
    event('step/start', start + 100, { turn, step }),
    event('assistant/message', start + 100 + latency, {
      turn, step, usage: { outputTokens: output },
      message: { id: `message-${turn}-${step}`, role: 'assistant',
        source: { kind: 'model', provider: 'fixture', model: 'fixture-model' } },
    }),
  ]
  const head = lines({ type: 'session', version: 4, id: sessionId },
    ...request(1, 1, 30, 1000), ...request(1, 2, 30, 1000)).join('\n') + '\n'
  const tail = lines(...request(2, 1, 30, 2000), ...request(2, 2, 30, 2000)).join('\n') + '\n'
  const cut = Math.floor(tail.indexOf('\n') / 2)
  return {
    sessionId,
    first: zlib.zstdCompressSync(Buffer.from(head + tail.slice(0, cut), 'utf8')),
    second: zlib.zstdCompressSync(Buffer.from(tail.slice(cut), 'utf8')),
  }
}

const dshUsage = (db: Database.Database) =>
  db.prepare("SELECT COUNT(*) AS n, SUM(output_tokens) AS output FROM records WHERE tool = 'dsh'").get()

async function withDshZstdExport(run: (context: {
  db: Database.Database; device: string; file: string; sessionId: string; first: Buffer; second: Buffer
}) => Promise<void>) {
  const db = new Database(':memory:')
  const device = 'synthetic-dsh-zstd'
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'aiusage-dsh-zstd-')))
  const dshRoot = join(root, 'harness')
  const { sessionId, first, second } = dshZstdExport()
  const file = join(dshRoot, 'sessions', 'project', `session-${sessionId}`, 'session.v4.jsonl.zstd')
  try {
    initializeDatabase(db)
    mkdirSync(AIUSAGE_DIR, { recursive: true })
    writeFileSync(join(AIUSAGE_DIR, 'state.json'), JSON.stringify({ deviceInstanceId: device }))
    vi.stubEnv('DSH_HOME', dshRoot)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start)
    await runParse(db, 'dsh')
    clock.mockReturnValue(start + 10_000)
    mkdirSync(dirname(file), { recursive: true })
    await run({ db, device, file, sessionId, first, second })
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

it.skipIf(!hasNativeZstd)('imports every frame of a multi-frame DSH zstd snapshot on the first run', async () => {
  await withDshZstdExport(async ({ db, device, file, sessionId, first, second }) => {
    writeFileSync(file, Buffer.concat([first, second]))
    const result = await runParse(db, 'dsh')
    expect(result.warnings).toEqual([])
    expect(result.parsedCount).toBe(4)
    expect(dshUsage(db)).toEqual({ n: 4, output: 120 })
    expect(sessionTps(db, device, 'dsh', sessionId, true)).toBe(20)
  })
})

it.skipIf(!hasNativeZstd)('appends a later DSH zstd frame and recomputes usage and TPS idempotently', async () => {
  await withDshZstdExport(async ({ db, device, file, sessionId, first, second }) => {
    writeFileSync(file, first)
    expect((await runParse(db, 'dsh')).parsedCount).toBe(2)
    expect(dshUsage(db)).toEqual({ n: 2, output: 60 })
    expect(sessionTps(db, device, 'dsh', sessionId, true)).toBe(30)

    appendFileSync(file, second)
    expect((await runParse(db, 'dsh')).parsedCount).toBe(2)
    expect(dshUsage(db)).toEqual({ n: 4, output: 120 })
    expect(sessionTps(db, device, 'dsh', sessionId, true)).toBe(20)

    expect((await runParse(db, 'dsh')).parsedCount).toBe(0)
    expect(dshUsage(db)).toEqual({ n: 4, output: 120 })
    expect(sessionTps(db, device, 'dsh', sessionId, true)).toBe(20)
  })
})
