import { afterEach, describe, expect, it } from 'vitest'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { Journal } from '../src/core/journal'
import { FAKE_TMUX, makeWorld, waitUntil, type World } from './helpers'

const CLI = join(process.cwd(), 'dist', 'cli.js')
let world: World | undefined
let server: ChildProcess | undefined

function cli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { timeout: 30000 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0
      resolve({ code, stdout, stderr })
    })
  })
}

async function stopServer(): Promise<void> {
  if (!server || server.exitCode !== null) return
  const exited = new Promise<void>((resolve) => server?.once('exit', () => resolve()))
  server.kill('SIGTERM')
  await exited
  server = undefined
}

afterEach(async () => {
  await stopServer()
  world?.cleanup()
  world = undefined
})

describe('standalone serve', () => {
  it('D2 opens Prepare through softdev open, tracks it as running, and stops it without repair', async () => {
    world = makeWorld({
      issueLabels: ['agent:ready-to-prepare'],
      configPatch: (config) => {
        config.pollSeconds = 0.02
        config.tmuxPath = FAKE_TMUX
      },
    })
    world.setScenario({ hang: true })
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    try {
      await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
      expect((await cli(['start', 'r#42', '--all', 'claude,fable'])).code).toBe(0)
      const opened = await cli(['open', 'r#42'])
      expect(opened.stderr).toBe('')
      expect(opened.code).toBe(0)
      expect(opened.stdout).toContain('Remote Control')
      await waitUntil(() => world?.records().length === 1)
      expect(world.records()[0].argv).toContain('--remote-control')
      expect((await cli(['show', 'r#42', '--json'])).stdout).toContain('"status": "running"')

      expect((await cli(['stop', 'r#42'])).code).toBe(0)
      await waitUntil(async () => (await cli(['show', 'r#42'])).code === 3)
      expect(world.writeCalls()).toEqual([])
    } finally {
      await cli(['stop', 'r#42'])
      await stopServer()
    }
  })

  it('D3 starts a generic session in detached tmux with Remote Control and records its end', async () => {
    world = makeWorld({
      issueLabels: [],
      configPatch: (config) => {
        config.pollSeconds = 0.02
        config.tmuxPath = FAKE_TMUX
      },
    })
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    const opened = await cli(['generic', 'softdev-controller', '--cwd', world.repoPath, '--profile', 'claude'])
    expect(opened.stderr).toBe('')
    expect(opened.code).toBe(0)
    expect(opened.stdout).toContain('Remote Control')
    await waitUntil(() => world?.records().length === 1)
    const record = world.records()[0]
    expect(record.cwd).toBe(world.repoPath)
    expect(record.argv.slice(2)).toEqual(['-n', 'softdev-controller', '--remote-control', 'softdev-controller'])

    const journal = new Journal(world.journalRoot)
    const { runs } = await journal.listGenericRuns()
    expect(runs).toHaveLength(1)
    await waitUntil(async () => (await journal.readGenericRun(runs[0].runId))?.endedAt !== undefined)
  })

  it('D5 continues into the next headless stage when detached Prepare ends', async () => {
    world = makeWorld({
      issueLabels: ['agent:ready-to-prepare'],
      configPatch: (config) => {
        config.pollSeconds = 0.02
        config.tmuxPath = FAKE_TMUX
      },
    })
    world.setScenario({
      stepsByStage: {
        Prepare: [
          { removeLabel: 'agent:ready-to-prepare' },
          { comment: '## Prepare: done' },
          { addLabel: 'agent:ready-to-test' },
        ],
        Test: [
          { removeLabel: 'agent:ready-to-test' },
          { comment: '## Test: done' },
          { addLabel: 'ready-for-human-review' },
        ],
      },
    })
    server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
    await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    await cli(['start', 'r#42', '--all', 'claude,fable'])
    expect((await cli(['open', 'r#42'])).code).toBe(0)
    await waitUntil(async () => (await cli(['show', 'r#42'])).code === 0)
    expect(world.records()).toHaveLength(2)
    expect(world.records()[1].argv[0]).toBe('-p')
    expect(world.writeCalls()).toEqual([])
  })

  it('D4 adopts detached interactive and generic sessions after a serve restart', async () => {
    world = makeWorld({
      issueLabels: ['agent:ready-to-prepare'],
      configPatch: (config) => {
        config.pollSeconds = 0.02
        config.tmuxPath = FAKE_TMUX
      },
    })
    world.setScenario({ hang: true })
    const startServer = async (): Promise<void> => {
      server = spawn(process.execPath, [CLI, 'serve'], { stdio: ['ignore', 'pipe', 'pipe'] })
      await waitUntil(async () => (await cli(['list'])).stdout.includes('softdev-manager is running (serve'))
    }
    await startServer()
    const journal = new Journal(world.journalRoot)
    let genericPid: number | undefined
    try {
      await cli(['start', 'r#42', '--all', 'claude,fable'])
      expect((await cli(['open', 'r#42'])).code).toBe(0)
      expect((await cli(['generic', 'controller', '--profile', 'claude'])).code).toBe(0)
      await waitUntil(() => world?.records().length === 2)
      const { runs } = await journal.listGenericRuns()
      genericPid = runs[0].pid
      expect(genericPid).toBeGreaterThan(0)

      await stopServer()
      expect((await journal.readGenericRun(runs[0].runId))?.endedAt).toBeUndefined()
      await startServer()
      await waitUntil(async () => (await cli(['show', 'r#42', '--json'])).stdout.includes('"status": "running"'))

      process.kill(genericPid as number, 'SIGTERM')
      await waitUntil(async () => (await journal.readGenericRun(runs[0].runId))?.endedAt !== undefined)
      genericPid = undefined
      expect((await cli(['stop', 'r#42'])).code).toBe(0)
      await waitUntil(async () => (await cli(['show', 'r#42'])).code === 3)
      expect(world.writeCalls()).toEqual([])
    } finally {
      if (genericPid !== undefined) {
        try { process.kill(genericPid, 'SIGTERM') } catch { /* already ended */ }
      }
      await cli(['stop', 'r#42'])
      await stopServer()
    }
  })
})
