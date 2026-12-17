import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readAudit } from '../src/core/audit'
import { readWorkerState, startWorkersAtOwnerStart, workerSupervisor, writeWorkerState, type WorkerState } from '../src/core/worker'

const state = (name: string, status: WorkerState['status'], pid: number): WorkerState => ({
  name,
  project: 'P',
  status,
  pid,
  active: [],
  parked: [],
  blocked: {},
  updatedAt: new Date().toISOString(),
})

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'sdm-supervisor-'))
  const started: string[] = []
  const paused: string[] = []
  const check = workerSupervisor('/x/cli.js', {
    root,
    graceMs: 1_000,
    start: async (name) => {
      started.push(name)
      return `worker ${name} started`
    },
    pause: async (name) => {
      paused.push(name)
      return 'paused'
    },
  })
  return { root, started, paused, check }
}

describe('worker supervisor', () => {
  it('restarts a crashed worker after the grace period, and leaves live and stopped ones alone', async () => {
    const { root, started, check } = setup()
    await writeWorkerState(root, state('crashed', 'running', 999_999))
    await writeWorkerState(root, state('stopped', 'stopped', 999_998))
    await writeWorkerState(root, state('alive', 'running', process.pid))
    expect(await check(10_000)).toEqual([]) // only just noticed
    expect(await check(10_500)).toEqual([])
    expect(await check(11_500)).toEqual(['crashed'])
    expect(started).toEqual(['crashed'])
    expect((await readAudit(root)).some((event) => event.type === 'worker.restarted-by-owner' && event.worker === 'crashed')).toBe(true)
  })

  it('keeps a worker that was paused paused', async () => {
    const { root, started, paused, check } = setup()
    await writeWorkerState(root, state('night', 'paused', 999_999))
    await check(0)
    await check(2_000)
    expect(started).toEqual(['night'])
    expect(paused).toEqual(['night'])
  })

  it('gives up on a worker that keeps dying, five restarts an hour', async () => {
    const { root, started, check } = setup()
    const dead = state('flaky', 'running', 999_999)
    for (let i = 0; i < 8; i += 1) {
      await writeWorkerState(root, dead) // the stub does not revive it, so it is "gone" again
      await check(i * 10_000)
      await check(i * 10_000 + 2_000)
    }
    expect(started).toHaveLength(5)
  })

  it('tries again when a restart fails (an outage at start), instead of leaving the worker stopped', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-supervisor-'))
    let attempts = 0
    const check = workerSupervisor('/x/cli.js', {
      root,
      graceMs: 1_000,
      start: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('gh repo view: HTTP 503')
        return 'started'
      },
      pause: async () => 'paused',
    })
    await writeWorkerState(root, state('elon', 'running', 999_999))
    await check(0)
    await check(2_000)
    expect(attempts).toBe(1)
    await check(4_000)
    await check(6_000)
    expect(attempts).toBe(2)
  })

  it('does nothing when there are no workers', async () => {
    const { check } = setup()
    expect(await check(0)).toEqual([])
  })
})

describe('worker controllers at the owner\'s start', () => {
  it('starts every AI-driven worker left running or paused with a dead pid at once, and stops a person-held one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-boot-'))
    const started: string[] = []
    const paused: string[] = []
    await writeWorkerState(root, state('alice', 'running', 999_999))
    await writeWorkerState(root, state('night', 'paused', 999_998))
    await writeWorkerState(root, { ...state('ray', 'running', 999_997), driver: 'person' })
    await writeWorkerState(root, state('off', 'stopped', 0))
    await writeWorkerState(root, state('alive', 'running', process.pid))
    const lines = await startWorkersAtOwnerStart('/x/cli.js', {
      root,
      start: async (name) => {
        started.push(name)
        return `worker ${name} started`
      },
      pause: async (name) => {
        paused.push(name)
        return 'paused'
      },
    })
    expect(started).toEqual(['alice', 'night'])
    expect(paused).toEqual(['night'])
    expect(lines).toHaveLength(3)
    expect((await readWorkerState(root, 'ray'))?.status).toBe('stopped')
    expect((await readWorkerState(root, 'off'))?.status).toBe('stopped')
    const audit = await readAudit(root)
    expect(audit.filter((event) => event.type === 'worker.started-at-owner-start').map((event) => event.worker)).toEqual(['alice', 'night'])
  })

  it('keeps the worker\'s status when its start fails, so the supervisor tries again', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-boot-'))
    await writeWorkerState(root, state('alice', 'running', 999_999))
    await startWorkersAtOwnerStart('/x/cli.js', {
      root,
      start: async () => {
        throw new Error('gh repo view: HTTP 503')
      },
      pause: async () => 'paused',
    })
    expect((await readWorkerState(root, 'alice'))?.status).toBe('running')
    expect((await readAudit(root)).some((event) => event.type === 'worker.restart-failed')).toBe(true)
  })
})
