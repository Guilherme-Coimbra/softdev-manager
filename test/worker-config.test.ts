import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  activeHoursState,
  createWorker,
  deleteWorker,
  loadWorkerConfig,
  parseWorkerConfig,
  readWorkerState,
  renameWorker,
  saveWorkerConfig,
  updateWorkerState,
  writeWorkerState,
} from '../src/core/worker'
import { parsePlannerJson } from '../src/core/workerRuntime'

const base = {
  version: 1,
  project: 'Acme',
  repos: ['api', 'widgets'],
  profile: 'ollama',
  model: 'deepseek-v4.1-flash:cloud[1m]',
}

let dir: string | undefined
let previousConfigPath: string | undefined
let previousDataHome: string | undefined

afterEach(() => {
  if (previousConfigPath === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
  else process.env.SOFTDEV_MANAGER_CONFIG = previousConfigPath
  previousConfigPath = undefined
  if (previousDataHome === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = previousDataHome
  previousDataHome = undefined
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

describe('worker configuration', () => {
  it('parses defaults, stage overrides and working hours', () => {
    const config = parseWorkerConfig({
      ...base,
      effort: 'medium',
      stages: { Test: { profile: 'claude', model: 'fable' } },
      activeHours: { from: '09:00', to: '19:00', timezone: 'Europe/London', days: [1, 2, 3, 4, 5] },
    })
    expect(config).toEqual({
      version: 1,
      role: 'issues',
      project: 'Acme',
      repos: ['api', 'widgets'],
      profile: 'ollama',
      model: 'deepseek-v4.1-flash:cloud[1m]',
      effort: 'medium',
      stages: { Test: { profile: 'claude', model: 'fable' } },
      activeHours: { from: '09:00', to: '19:00', timezone: 'Europe/London', days: [1, 2, 3, 4, 5] },
      maxActive: 1,
      maxWorking: 1,
      pollSeconds: 30,
    })
  })

  it('binds a worker to a stable project and team', () => {
    const config = parseWorkerConfig({ ...base, projectId: 'acme', teamId: 'core-development' })
    expect(config.projectId).toBe('acme')
    expect(config.teamId).toBe('core-development')
    expect(() => parseWorkerConfig({ ...base, projectId: '..' })).toThrow('projectId')
    expect(() => parseWorkerConfig({ ...base, teamId: 'Core Dev' })).toThrow('teamId')
  })

  it('rejects unknown keys, bad hours and invalid time zones', () => {
    expect(() => parseWorkerConfig({ ...base, nope: true })).toThrow('unknown key')
    expect(() => parseWorkerConfig({ ...base, activeHours: { from: '9:00', to: '19:00', timezone: 'UTC', days: [1] } })).toThrow(
      'from must be HH:MM',
    )
    expect(() => parseWorkerConfig({ ...base, activeHours: { from: '09:00', to: '09:00', timezone: 'UTC', days: [1] } })).toThrow(
      'must differ',
    )
    expect(() =>
      parseWorkerConfig({ ...base, activeHours: { from: '09:00', to: '19:00', timezone: 'Mars/Olympus', days: [1] } }),
    ).toThrow('timezone')
    expect(() => parseWorkerConfig({ ...base, activeHours: { from: '09:00', to: '19:00', timezone: 'UTC', days: [] } })).toThrow(
      'days',
    )
    expect(() =>
      parseWorkerConfig({ ...base, activeHours: { from: '09:00', to: '19:00', timezone: 'UTC', days: [7] } }),
    ).toThrow('days')
    expect(() => parseWorkerConfig({ ...base, maxActive: 0 })).toThrow('maxActive')
  })

  it('parses a planner override separate from stage defaults', () => {
    const config = parseWorkerConfig({
      ...base,
      planner: { profile: 'claude', model: 'claude-opus-5-5', effort: 'high' },
    })
    expect(config.planner).toEqual({ profile: 'claude', model: 'claude-opus-5-5', effort: 'high' })
    expect(() => parseWorkerConfig({ ...base, planner: { effort: 'huge' } })).toThrow('planner.effort')
    expect(() => parseWorkerConfig({ ...base, planner: { extra: 1 } })).toThrow('planner.extra')
  })

  it('reports whether a time is inside the configured window', () => {
    const hours = { from: '09:00', to: '19:00', timezone: 'UTC', days: [4] }
    expect(activeHoursState(undefined, new Date('2026-11-12T10:00:00Z'))).toMatchObject({ active: true })
    expect(activeHoursState(hours, new Date('2026-11-12T10:00:00Z'))).toMatchObject({ active: true })
    const evening = activeHoursState(hours, new Date('2026-11-12T20:00:00Z'))
    expect(evening.active).toBe(false)
    expect(evening.reason).toContain('09:00')
    expect(activeHoursState(hours, new Date('2026-11-13T10:00:00Z')).active).toBe(false)
  })

  it('runs an overnight window through the following morning', () => {
    const hours = { from: '22:00', to: '07:00', timezone: 'UTC', days: [4] }
    expect(activeHoursState(hours, new Date('2026-11-12T21:59:00Z')).active).toBe(false)
    expect(activeHoursState(hours, new Date('2026-11-12T22:00:00Z')).active).toBe(true)
    expect(activeHoursState(hours, new Date('2026-11-13T06:59:00Z')).active).toBe(true)
    expect(activeHoursState(hours, new Date('2026-11-13T07:00:00Z')).active).toBe(false)
    expect(activeHoursState(hours, new Date('2026-11-13T23:00:00Z')).active).toBe(false)
  })

  it('extracts the planner JSON from a bare object, a fence or prose', () => {
    const choice = { issue: 'o/r#42', reason: 'first', dependencies: [] }
    expect(parsePlannerJson(JSON.stringify(choice))).toEqual(choice)
    expect(parsePlannerJson('```json\n' + JSON.stringify(choice) + '\n```')).toEqual(choice)
    expect(parsePlannerJson('Daily-note order: next is o/r#42.\n\n```json\n' + JSON.stringify(choice) + '\n```')).toEqual(
      choice,
    )
    expect(parsePlannerJson('I chose this one: ' + JSON.stringify(choice))).toEqual(choice)
    expect(() => parsePlannerJson('no json here')).toThrow('not JSON')
  })

  it('creates a stopped worker and deletes it into the archive', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sdm-worker-lifecycle-'))
    previousConfigPath = process.env.SOFTDEV_MANAGER_CONFIG
    previousDataHome = process.env.XDG_DATA_HOME
    process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'config.json')
    process.env.XDG_DATA_HOME = join(dir, 'data')

    await createWorker('dev2', base)
    expect(existsSync(join(dir, 'workers', 'dev2.json'))).toBe(true)
    const statePath = join(dir, 'data', 'softdev-manager', 'workers', 'dev2', 'state.json')
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toMatchObject({
      name: 'dev2',
      status: 'stopped',
      role: 'issues',
    })
    await expect(createWorker('dev2', base)).rejects.toThrow('already exists')

    await deleteWorker('dev2')
    expect(existsSync(join(dir, 'workers', 'dev2.json'))).toBe(false)
    const archive = join(dir, 'data', 'softdev-manager', 'workers', 'archive')
    expect(readdirSync(archive).some((entry) => entry.startsWith('dev2-'))).toBe(true)
    await expect(deleteWorker('dev2')).rejects.toThrow('unknown worker')
  })

  it('applies concurrent worker-state patches without losing either', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sdm-worker-state-lock-'))
    previousConfigPath = process.env.SOFTDEV_MANAGER_CONFIG
    previousDataHome = process.env.XDG_DATA_HOME
    process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'config.json')
    process.env.XDG_DATA_HOME = join(dir, 'data')
    await createWorker('dev2', base)
    const root = join(dir, 'data', 'softdev-manager')
    await Promise.all([
      updateWorkerState(root, 'dev2', { warning: 'github is slow' }),
      updateWorkerState(root, 'dev2', { waiting: 'outside working hours' }),
      updateWorkerState(root, 'dev2', { displayName: 'Developer Two' }),
    ])
    expect(await readWorkerState(root, 'dev2')).toMatchObject({
      warning: 'github is slow',
      waiting: 'outside working hours',
      displayName: 'Developer Two',
      status: 'stopped',
    })
  })

  it('changes only the display name and leaves the worker id and controller running', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sdm-worker-rename-'))
    previousConfigPath = process.env.SOFTDEV_MANAGER_CONFIG
    previousDataHome = process.env.XDG_DATA_HOME
    process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'config.json')
    process.env.XDG_DATA_HOME = join(dir, 'data')
    await createWorker('dev2', base)
    const root = join(dir, 'data', 'softdev-manager')
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
    try {
      const current = await readWorkerState(root, 'dev2')
      if (!current || !child.pid) throw new Error('no worker state or child pid')
      const pid = child.pid
      await writeWorkerState(root, { ...current, pid, status: 'paused' })
      await renameWorker('dev2', 'Developer Two')
      expect(existsSync(join(dir, 'workers', 'dev2.json'))).toBe(true)
      expect(await readWorkerState(root, 'dev2')).toMatchObject({
        name: 'dev2',
        displayName: 'Developer Two',
        status: 'paused',
        pid,
      })
      expect(() => process.kill(pid, 0)).not.toThrow()

      await renameWorker('dev2', 'dev2')
      expect((await readWorkerState(root, 'dev2'))?.displayName).toBeUndefined()

      await deleteWorker('dev2')
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('saves and loads a validated config atomically and rejects a traversing name', async () => {
    dir = mkdtempSync(join(tmpdir(), 'sdm-worker-config-'))
    previousConfigPath = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'config.json')

    const saved = await saveWorkerConfig('acme', { ...base, activeHours: { from: '09:00', to: '19:00', timezone: 'UTC', days: [1, 2, 3, 4, 5] } })
    expect(saved.activeHours?.timezone).toBe('UTC')
    expect(JSON.parse(readFileSync(join(dir, 'workers', 'acme.json'), 'utf8'))).toMatchObject({
      version: 1,
      project: 'Acme',
    })
    expect(await loadWorkerConfig('acme')).toMatchObject({ repos: ['api', 'widgets'], pollSeconds: 30 })
    await expect(saveWorkerConfig('../escape', base)).rejects.toThrow('worker name')
  })
})

describe('who drives a worker', () => {
  it('reads driver ai or person, refuses anything else, and only an AI-driven running worker works', async () => {
    const { parseWorkerConfig, aiWorking } = await import('../src/core/worker')
    const base = { version: 1, project: 'P', repos: ['r'], profile: 'claude', model: 'sonnet', pollSeconds: 30, maxActive: 1, maxWorking: 1 }
    expect(parseWorkerConfig({ ...base, driver: 'person' }).driver).toBe('person')
    expect(parseWorkerConfig({ ...base, driver: 'ai' }).driver).toBeUndefined()
    expect(() => parseWorkerConfig({ ...base, driver: 'robot' })).toThrow(/driver must be ai or person/)
    expect(aiWorking({ status: 'running' })).toBe(true)
    expect(aiWorking({ status: 'running', driver: 'person' })).toBe(false)
    expect(aiWorking({ status: 'paused' })).toBe(false)
  })
})
