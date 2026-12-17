import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appendAudit, auditPath, readAudit } from '../src/core/audit'
import { runHousekeeping } from '../src/core/housekeeping'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function root(): string {
  const path = mkdtempSync(join(tmpdir(), 'sdm-housekeeping-'))
  roots.push(path)
  return path
}

function logsDir(dir: string): string {
  const path = join(dir, 'logs')
  mkdirSync(path, { recursive: true })
  return path
}

describe('housekeeping', () => {
  it('leaves small logs alone', async () => {
    const dir = root()
    writeFileSync(join(logsDir(dir), 'serve.log'), 'short\n')
    const result = await runHousekeeping(dir, { maxLogBytes: 1024 })
    expect(result.rotatedLogs).toEqual([])
    expect(readFileSync(join(dir, 'logs', 'serve.log'), 'utf8')).toBe('short\n')
    expect(existsSync(join(dir, 'logs', 'serve.log.1'))).toBe(false)
  })

  it('copies an oversized log to .1 and truncates it in place', async () => {
    const dir = root()
    const content = `${'x'.repeat(64)}\n`
    writeFileSync(join(logsDir(dir), 'serve.log'), content)
    const result = await runHousekeeping(dir, { maxLogBytes: 16 })
    expect(result.rotatedLogs).toEqual(['serve.log'])
    expect(readFileSync(join(dir, 'logs', 'serve.log.1'), 'utf8')).toBe(content)
    expect(statSync(join(dir, 'logs', 'serve.log')).size).toBe(0)
  })

  it('shifts older archives and drops the one that falls off the end', async () => {
    const dir = root()
    const logs = logsDir(dir)
    writeFileSync(join(logs, 'serve.log'), 'current\n')
    writeFileSync(join(logs, 'serve.log.1'), 'one\n')
    writeFileSync(join(logs, 'serve.log.2'), 'two\n')
    writeFileSync(join(logs, 'serve.log.3'), 'three\n')
    await runHousekeeping(dir, { maxLogBytes: 1, keepLogArchives: 3 })
    expect(readFileSync(join(logs, 'serve.log.1'), 'utf8')).toBe('current\n')
    expect(readFileSync(join(logs, 'serve.log.2'), 'utf8')).toBe('one\n')
    expect(readFileSync(join(logs, 'serve.log.3'), 'utf8')).toBe('two\n')
  })

  it('archives the audit file and reads the archive before the live file', async () => {
    const dir = root()
    await appendAudit(dir, { actor: 'owner', type: 'test.first', message: 'first' })
    await appendAudit(dir, { actor: 'owner', type: 'test.second', message: 'second' })
    const result = await runHousekeeping(dir, {
      maxAuditBytes: 1,
      now: () => new Date('2026-11-18T10:15:00.000Z'),
    })
    expect(result.rotatedAudit).toBe('events-20261118T101500Z.jsonl')
    expect(existsSync(auditPath(dir))).toBe(false)
    await appendAudit(dir, { actor: 'owner', type: 'test.third', message: 'third' })
    const events = await readAudit(dir)
    expect(events.map((event) => event.type)).toEqual(['test.first', 'test.second', 'test.third'])
    const tail = await readAudit(dir, { tail: 2 })
    expect(tail.map((event) => event.type)).toEqual(['test.second', 'test.third'])
    expect((await readAudit(dir, { tail: 0 })).length).toBe(0)
  })

  it('leaves the audit file below the threshold', async () => {
    const dir = root()
    await appendAudit(dir, { actor: 'owner', type: 'test.one' })
    const result = await runHousekeeping(dir, { maxAuditBytes: 1024 * 1024 })
    expect(result.rotatedAudit).toBeUndefined()
    expect(existsSync(auditPath(dir))).toBe(true)
  })

  it('does nothing when the journal has no logs or audit yet', async () => {
    const dir = root()
    await expect(runHousekeeping(dir)).resolves.toEqual({ rotatedLogs: [] })
  })
})
