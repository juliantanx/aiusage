import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'

// A missing opener (xdg-open on a headless Linux box) is reported as an async
// 'error' event on the child process, not a throw. An EventEmitter without an
// 'error' listener throws on emit, which is what crashed `aiusage menu`.

const spawn = vi.fn()

vi.mock('node:child_process', () => ({
  spawn,
  spawnSync: vi.fn(),
  execSync: vi.fn(),
}))

const { openBrowser } = await import('../../src/commands/menu.js')

const original = process.platform
function setPlatform(value: string) {
  Object.defineProperty(process, 'platform', { value })
}

describe('openBrowser', () => {
  beforeEach(() => spawn.mockReset())
  afterEach(() => setPlatform(original))

  it.each([
    ['linux', 'xdg-open'],
    ['darwin', 'open'],
  ])('launches %s with %s', (platform, bin) => {
    setPlatform(platform)
    spawn.mockReturnValue(Object.assign(new EventEmitter(), { unref: vi.fn() }))
    openBrowser('http://localhost:3847')
    expect(spawn.mock.calls[0]?.[0]).toBe(bin)
  })

  it.each(['linux', 'darwin'])('does not crash when the opener is missing (%s)', (platform) => {
    setPlatform(platform)
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
    spawn.mockReturnValue(child)
    openBrowser('http://localhost:3847')
    const err = Object.assign(new Error('spawn xdg-open ENOENT'), { code: 'ENOENT' })
    expect(() => child.emit('error', err)).not.toThrow()
  })
})
