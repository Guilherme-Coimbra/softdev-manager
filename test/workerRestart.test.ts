import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeOwner } from '../src/core/requests'
import { readWorkerState, restartRunningWorkers, restartWorker, saveWorkerConfig, writeWorkerState } from '../src/core/worker'

describe('worker restart', () => {
  it('has nothing to restart in an empty journal and refuses an unknown worker', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-restart-'))
    expect(await restartRunningWorkers('/nonexistent/cli.js', root)).toEqual([])
    await expect(restartWorker('ghost', '/nonexistent/cli.js', root)).rejects.toThrow(/unknown worker/)
  })

  it('puts a paused worker back to paused even when its controller is slow to report ready', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sdm-slowstart-'))
    mkdirSync(join(dir, 'cfg'), { recursive: true })
    const saved = { config: process.env.SOFTDEV_MANAGER_CONFIG, data: process.env.XDG_DATA_HOME }
    process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'cfg', 'config.json')
    process.env.XDG_DATA_HOME = join(dir, 'data')
    const root = join(dir, 'data', 'softdev-manager')
    // A stand-in for the old controller, and an entry that reports ready only after a while.
    const old = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' })
    const entry = join(dir, 'slow-entry.mjs')
    writeFileSync(
      entry,
      `import { mkdirSync, writeFileSync } from 'node:fs'
const name = process.argv[4]
setTimeout(() => {
  mkdirSync(${JSON.stringify(join(root, 'workers', 'slowpoke'))}, { recursive: true })
  writeFileSync(${JSON.stringify(join(root, 'workers', 'slowpoke', 'state.json'))}, JSON.stringify({ name, project: 'P', role: 'issues', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() }))
}, 1500)
setInterval(() => {}, 1e6)
`,
    )
    try {
      await saveWorkerConfig('slowpoke', { version: 1, project: 'P', repos: ['r'], profile: 'claude', model: 'm' })
      await writeOwner(root, 'serve')
      await writeWorkerState(root, { name: 'slowpoke', project: 'P', role: 'issues', status: 'paused', pid: old.pid as number, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
      const message = await restartWorker('slowpoke', entry, root, { readyMs: 300, lateMs: 15_000 })
      expect(message).toContain('paused again')
      const state = await readWorkerState(root, 'slowpoke')
      expect(state?.status).toBe('paused')
      if (state?.pid) process.kill(state.pid, 'SIGKILL')
    } finally {
      old.kill('SIGKILL')
      for (const [key, value] of [['SOFTDEV_MANAGER_CONFIG', saved.config], ['XDG_DATA_HOME', saved.data]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }, 30_000)
  it('starts a worker whose state says running but whose process is gone (after a boot), instead of saying none ran', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sdm-deadstart-'))
    mkdirSync(join(dir, 'cfg'), { recursive: true })
    const saved = { config: process.env.SOFTDEV_MANAGER_CONFIG, data: process.env.XDG_DATA_HOME }
    process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'cfg', 'config.json')
    process.env.XDG_DATA_HOME = join(dir, 'data')
    const root = join(dir, 'data', 'softdev-manager')
    const entry = join(dir, 'entry.mjs')
    writeFileSync(
      entry,
      `import { mkdirSync, writeFileSync } from 'node:fs'
const name = process.argv[4]
mkdirSync(${JSON.stringify(join(root, 'workers'))} + '/' + name, { recursive: true })
writeFileSync(${JSON.stringify(join(root, 'workers'))} + '/' + name + '/state.json', JSON.stringify({ name, project: 'P', role: 'issues', status: 'running', pid: process.pid, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() }))
setInterval(() => {}, 1e6)
`,
    )
    try {
      await saveWorkerConfig('alice', { version: 1, project: 'P', repos: ['r'], profile: 'claude', model: 'm' })
      await writeOwner(root, 'serve')
      await writeWorkerState(root, { name: 'alice', project: 'P', role: 'issues', status: 'running', pid: 999_999, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
      await writeWorkerState(root, { name: 'off', project: 'P', role: 'issues', status: 'stopped', pid: 0, active: [], parked: [], blocked: {}, updatedAt: new Date().toISOString() })
      const lines = await restartRunningWorkers(entry, root)
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain('worker alice')
      const state = await readWorkerState(root, 'alice')
      expect(state?.status).toBe('running')
      expect(state?.pid).not.toBe(999_999)
      if (state?.pid) process.kill(state.pid, 'SIGKILL')
      expect((await readWorkerState(root, 'off'))?.status).toBe('stopped')
    } finally {
      for (const [key, value] of [['SOFTDEV_MANAGER_CONFIG', saved.config], ['XDG_DATA_HOME', saved.data]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }, 30_000)
})
