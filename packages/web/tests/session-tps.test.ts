import { expect, it } from 'vitest'
import { get } from 'svelte/store'
import { formatSessionTps, sessionTpsBasis, sessionTpsTitle } from '../src/lib/session-tps.js'
import { lang, t } from '../src/lib/i18n.js'

it('uses one decimal for numeric TPS, including explicit zero', () => {
  expect(formatSessionTps(0)).toBe('0.0')
  expect(formatSessionTps(12.345)).toBe('12.3')
  expect(formatSessionTps(null)).toBe('—')
})

it('maps the TPS basis deterministically from the session tool', () => {
  for (const tool of ['antigravity', 'kimi', 'dsh']) {
    expect(sessionTpsBasis(tool)).toBe('measured')
  }
  for (const tool of ['codex', 'claude-code']) {
    expect(sessionTpsBasis(tool)).toBe('estimated')
  }
  expect(sessionTpsBasis('hermes')).toBeNull()
  expect(sessionTpsBasis(undefined)).toBeNull()
})

it('titles only real values with their basis, including zero', () => {
  const translate = (key: string) => key
  for (const tool of ['antigravity', 'kimi', 'dsh']) {
    expect(sessionTpsTitle(12.3, tool, translate)).toBe('sessions.tpsMeasured')
    expect(sessionTpsTitle(0, tool, translate)).toBe('sessions.tpsMeasured')
  }
  for (const tool of ['codex', 'claude-code']) {
    expect(sessionTpsTitle(12.3, tool, translate)).toBe('sessions.tpsEstimated')
    expect(sessionTpsTitle(0, tool, translate)).toBe('sessions.tpsEstimated')
  }
  expect(sessionTpsTitle(null, 'antigravity', translate)).toBeUndefined()
  expect(sessionTpsTitle(undefined, 'codex', translate)).toBeUndefined()
  expect(sessionTpsTitle(12.3, 'hermes', translate)).toBeUndefined()
  expect(sessionTpsTitle(12.3, undefined, translate)).toBeUndefined()
})

it('uses the measured and estimated labels in both locales', () => {
  try {
    lang.set('en')
    expect(get(t)('sessions.tpsMeasured')).toBe('Measured')
    expect(get(t)('sessions.tpsEstimated')).toBe('Estimated from logs')
    lang.set('zh')
    expect(get(t)('sessions.tpsMeasured')).toBe('实测')
    expect(get(t)('sessions.tpsEstimated')).toBe('根据日志估算')
  } finally {
    lang.set('en')
  }
})
