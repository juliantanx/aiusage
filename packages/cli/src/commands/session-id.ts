import { generateSessionKey, type Tool } from '@aiusage/core'

export const FILE_SCOPED_SESSION_TOOLS = ['gemini', 'kimi', 'codebuddy', 'antigravity', 'omp', 'craft', 'droid'] as const satisfies readonly Tool[]
const fileScopedTools = new Set<Tool>(FILE_SCOPED_SESSION_TOOLS)

export function extractSessionId(filePath: string, tool: Tool): string {
  const parts = filePath.split(/[/\\]/).filter(Boolean)
  const filename = parts.at(-1) ?? ''
  const stem = filename.replace(/\.(jsonl|json)$/, '')

  if (tool === 'qoder') {
    const segments = parts.lastIndexOf('segments')
    if (segments > 0) return parts[segments - 1]
  }
  if (tool === 'pi') {
    const id = filename.match(/_([^_]+)\.jsonl$/)?.[1]
    if (id) return id
  }
  if (tool === 'codex' || tool === 'codefuse') {
    const id = filename.match(/rollout-(.+)\.jsonl$/)?.[1]
    if (id) return id
  }
  if (tool === 'codefuse') {
    const id = filename.match(/^ant_cc_(.+)\.json$/)?.[1]
    if (id) return id
  }
  // Some tools put identically named logs in different session directories.
  if (stem && fileScopedTools.has(tool)) {
    return `${stem}-${generateSessionKey(tool, parts.join('/'))}`
  }
  return stem || 'unknown'
}
