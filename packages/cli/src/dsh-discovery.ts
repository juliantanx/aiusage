import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Native session directories appear both as `session-<uuid>` and as the bare
// `<uuid>`; the decoder accepts the same two forms for header.id.
const SESSION_DIRECTORY = /^(?:session-)?[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const SESSION_FILES = ['session.v4.jsonl', 'session.v4.jsonl.zstd']

export function dshSessionRoot(home: string, env: NodeJS.ProcessEnv): string | null {
  const base = resolve(env.DSH_HOME || join(home, '.dsh'))
  try {
    if (!lstatSync(base).isDirectory()) return null
    const root = join(realpathSync(base), 'sessions')
    return lstatSync(root).isDirectory() ? root : null
  } catch {
    return null
  }
}

function directories(path: string): string[] {
  try {
    if (!lstatSync(path).isDirectory() || realpathSync(path) !== path) return []
    return readdirSync(path, { withFileTypes: true })
      .filter(entry => entry.isDirectory()).map(entry => entry.name)
  } catch {
    return []
  }
}

export function findDshSessionFiles(root: string): string[] {
  const files: string[] = []
  for (const project of directories(root)) {
    const projectPath = join(root, project)
    for (const session of directories(projectPath)) {
      if (!SESSION_DIRECTORY.test(session)) continue
      for (const name of SESSION_FILES) {
        const path = join(projectPath, session, name)
        try {
          if (lstatSync(path).isFile() && realpathSync(path) === path) files.push(path)
        } catch {}
      }
    }
  }
  return files.sort()
}
