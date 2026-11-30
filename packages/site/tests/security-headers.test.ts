import { expect, it, vi } from 'vitest'
import { handle } from '../src/hooks.server.js'

vi.mock('$lib/server/db/schema.js', () => ({ runMigrations: vi.fn() }))
vi.mock('$lib/server/db/cleanup.js', () => ({ startCleanupCron: vi.fn() }))
vi.mock('$lib/server/auth/session.js', () => ({ getUserFromEvent: vi.fn() }))

it('allows the site fonts, GitHub counters and local image previews on HTML responses', async () => {
  const url = new URL('http://localhost/')
  const response = await handle({
    event: { url, request: new Request(url), locals: {} } as Parameters<typeof handle>[0]['event'],
    resolve: async () => new Response('<!doctype html>'),
  })
  const directives = response.headers.get('Content-Security-Policy')?.split('; ')
  expect(directives).toContain("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com")
  expect(directives).toContain("font-src 'self' https://fonts.gstatic.com")
  expect(directives).toContain("connect-src 'self' https://api.github.com")
  expect(directives).toContain("img-src 'self' data: blob: https:")
})
