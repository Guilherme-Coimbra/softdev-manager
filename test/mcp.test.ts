import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { McpHealthChecker, parseMcpList, readMcpHealth } from '../src/core/mcp'

let root: string | undefined

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = undefined
})

function script(content: string): string {
  root = root ?? mkdtempSync(join(tmpdir(), 'sdm-mcp-'))
  const path = join(root, 'mcp')
  writeFileSync(path, `#!/bin/sh\n${content}\n`)
  chmodSync(path, 0o755)
  return path
}

describe('MCP health', () => {
  it('parses connected servers and the claude.ai connectors warning', () => {
    const parsed = parseMcpList(
      [
        '\u001b[33m⚠ claude.ai connectors are disabled because ANTHROPIC_API_KEY is set\u001b[0m',
        'Checking MCP server health…',
        '',
        'figma-local: https://mcp.figma.com/mcp (HTTP) - ✔ Connected',
        'notion-local: https://mcp.notion.com/mcp (HTTP) - ✔ Connected',
      ].join('\n'),
    )
    expect(parsed.warning).toContain('claude.ai connectors are disabled')
    expect(parsed.servers).toEqual([
      { name: 'figma-local', target: 'https://mcp.figma.com/mcp', transport: 'HTTP', state: 'connected', detail: '✔ Connected' },
      { name: 'notion-local', target: 'https://mcp.notion.com/mcp', transport: 'HTTP', state: 'connected', detail: '✔ Connected' },
    ])
  })

  it('classifies degraded, failed, pending, auth and disabled servers without dropping them', () => {
    const parsed = parseMcpList(
      [
        'slow: https://example.test/mcp (HTTP) - ! Connected · tools fetch failed — Request timed out',
        'broken: npx broken-server (stdio) - ✗ Failed to connect',
        'project: npx project-server (stdio) - ⏸ Pending approval',
        'private: https://example.test/mcp (HTTP) - ! Needs authentication',
        'off: npx off-server (stdio) - Disabled',
      ].join('\n'),
    )
    expect(parsed.servers.map((server) => server.state)).toEqual([
      'degraded',
      'failed',
      'pending',
      'needs-auth',
      'disabled',
    ])
    expect(parsed.servers.every((server) => server.detail !== '')).toBe(true)
  })

  it('runs claude mcp list and returns the parsed answer', async () => {
    const claude = script('printf "figma-local: https://mcp.figma.com/mcp (HTTP) - ✔ Connected\\n"')
    const health = await readMcpHealth({ claudePath: claude, cwd: process.cwd(), timeoutMs: 5_000 })
    expect(health.error).toBeUndefined()
    expect(health.servers).toHaveLength(1)
    expect(health.servers[0]).toMatchObject({ name: 'figma-local', state: 'connected' })
  })

  it('reports a non-zero exit with its stderr', async () => {
    const claude = script('echo "not logged in" >&2; exit 3')
    const health = await readMcpHealth({ claudePath: claude, cwd: process.cwd(), timeoutMs: 5_000 })
    expect(health.error).toContain('not logged in')
  })

  it('times out instead of hanging the console', async () => {
    const claude = script('sleep 10')
    const health = await readMcpHealth({ claudePath: claude, cwd: process.cwd(), timeoutMs: 50 })
    expect(health.error).toContain('timed out after 50 ms')
  })

  it('caches a successful check until it is refreshed', async () => {
    root = mkdtempSync(join(tmpdir(), 'sdm-mcp-'))
    const counter = join(root, 'count')
    const claude = script(`echo x >> "${counter}"; printf "a: http://a (HTTP) - ✔ Connected\\n"`)
    const checker = new McpHealthChecker({ claudePath: claude, cwd: process.cwd(), ttlMs: 60_000 })
    await checker.get()
    await checker.get()
    expect(readFileSync(counter, 'utf8').trim().split('\n')).toHaveLength(1)
    await checker.get({ refresh: true })
    expect(readFileSync(counter, 'utf8').trim().split('\n')).toHaveLength(2)
  })
})
