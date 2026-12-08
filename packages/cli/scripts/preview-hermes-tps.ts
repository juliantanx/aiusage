import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cliDir = fileURLToPath(new URL('../', import.meta.url))
const repoDir = fileURLToPath(new URL('../../../', import.meta.url))
const fixture = join(cliDir, 'scripts', 'fixtures', 'hermes-tps.ndjson')
const entry = join(cliDir, 'dist', 'index.js')
const workDir = join(realpathSync(repoDir), '.local-preview')

async function seed() {
  const seedHome = realpathSync(homedir())
  if (dirname(seedHome) !== workDir || !basename(seedHome).startsWith('hermes-tps-')) {
    throw new Error('Seed requires an isolated Hermes TPS preview home.')
  }
  const { AIUSAGE_DIR, saveConfig } = await import('../src/config.js')
  const { ensureAiusageDir, getState } = await import('../src/init.js')
  const { createDatabase } = await import('../src/db/index.js')
  ensureAiusageDir(AIUSAGE_DIR)
  const deviceId = getState(AIUSAGE_DIR)!.deviceInstanceId
  saveConfig({ device: 'synthetic-preview', exchangeRate: 0.14 })
  const db = createDatabase(join(AIUSAGE_DIR, 'cache.db'))
  try {
    const insert = db.prepare(`
      INSERT INTO records (
        id, ts, ingested_at, updated_at, line_offset, tool, model, provider,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, thinking_tokens,
        cost, cost_source, session_id, source_file, device, device_instance_id, origin
      ) VALUES (
        @id, @ts, @ts, @ts, 0, @tool, @model, 'preview',
        1000, @tokens, 0, 0, 0, 0, 'pricing', @id, @source, @device, @owner, @origin
      )
    `)
    const now = Date.now()
    const rows = [
      { id: 'hermes-measured', tool: 'hermes', model: 'preview-measured', tokens: 900, origin: 'local' },
      { id: 'hermes-legacy', tool: 'hermes', model: 'preview-legacy', tokens: 500, origin: 'local' },
      { id: 'claude-preview', tool: 'claude-code', model: 'preview-claude', tokens: 300, origin: 'local' },
      { id: 'hermes-synced', tool: 'hermes', model: 'preview-synced', tokens: 400, origin: 'synced' },
    ]
    rows.forEach((row, index) => insert.run({
      ...row,
      ts: now - index * 1000,
      source: join(AIUSAGE_DIR, row.id + '.synthetic'),
      device: row.origin === 'local' ? 'synthetic-preview' : 'synthetic-remote',
      owner: row.origin === 'local' ? deviceId : 'preview-remote',
    }))
  } finally {
    db.close()
  }
}

async function preview() {
  if (!existsSync(entry) || !existsSync(join(cliDir, 'dist', 'web', 'index.html'))) {
    throw new Error('Build the web and CLI packages before starting the preview.')
  }
  mkdirSync(workDir, { recursive: true })
  if (realpathSync(workDir) !== workDir) {
    throw new Error('The preview directory must be inside the candidate checkout.')
  }
  const previewHome = mkdtempSync(join(workDir, 'hermes-tps-'))
  const env = { HOME: previewHome, USERPROFILE: previewHome, TMPDIR: previewHome }
  const seedProcess = spawnSync(process.execPath, [
    '--import', 'tsx', fileURLToPath(import.meta.url), '--seed',
  ], { cwd: cliDir, env, stdio: 'inherit' })
  if (seedProcess.error) throw seedProcess.error
  if (seedProcess.status !== 0) throw new Error('Failed to seed the synthetic preview database.')

  console.log('Sessions preview: http://127.0.0.1:3848/sessions')
  console.log('Synthetic preview data:', previewHome)
  const server = spawn(process.execPath, [
    entry, 'serve', '--host', '127.0.0.1', '--port', '3848', '--hermes-tps-path', fixture,
  ], { cwd: cliDir, env, stdio: 'inherit' })
  server.on('error', error => {
    console.error(error)
    process.exitCode = 1
  })
  server.on('exit', code => { process.exitCode = code ?? 1 })
  process.once('SIGINT', () => server.kill('SIGINT'))
  process.once('SIGTERM', () => server.kill('SIGTERM'))
}

const run = process.argv[2] === '--seed' ? seed : preview
void run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
