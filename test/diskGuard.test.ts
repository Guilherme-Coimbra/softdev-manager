import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanFinishedBuilds, diskLevel, wslRoomGb } from '../src/core/diskGuard'

describe('disk guard', () => {
  it('DG1 levels: ok from 20 GB, low below, critical below 10 GB, ok when unknown', () => {
    expect(diskLevel(25)).toBe('ok')
    expect(diskLevel(12)).toBe('low')
    expect(diskLevel(5.2)).toBe('critical')
    expect(diskLevel(undefined)).toBe('ok')
  })

  it('DG2 deletes build output of closed, quiet worktrees only; never source or open items', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'dg-'))
    const old = new Date('2026-12-01T00:00:00Z')
    const make = (path: string): string => {
      mkdirSync(path, { recursive: true })
      writeFileSync(join(path, 'f'), 'x'.repeat(100))
      utimesSync(path, old, old)
      return path
    }
    const closedTarget = make(join(repo, '.worktrees', '207-open', 'backend', 'target'))
    const closedModules = make(join(repo, '.worktrees', '207-open', 'frontend', 'node_modules'))
    const source = make(join(repo, '.worktrees', '207-open', 'backend', 'src'))
    const openTarget = make(join(repo, '.worktrees', '183-tidy', 'backend', 'target'))
    const fresh = join(repo, '.worktrees', '206-pull', 'backend', 'target')
    mkdirSync(fresh, { recursive: true })
    const cleaned = await cleanFinishedBuilds(repo, async (n) => n === 207 || n === 206, Date.parse('2026-12-02T08:00:00Z'))
    expect(cleaned.map((entry) => entry.path).sort()).toEqual([closedTarget, closedModules].sort())
    expect(existsSync(closedTarget) || existsSync(closedModules)).toBe(false)
    expect(existsSync(source) && existsSync(openTarget)).toBe(true)
    // Written to a moment ago (its mtime is now): kept for this round.
    expect(existsSync(fresh)).toBe(true)
  })
})

describe('the room WSL has to write', () => {
  it('counts the space WSL can reuse inside its disk file, not only what C: has free', () => {
    // C: 8.9 GB free, the disk file 272.8 GB with 232.6 GB used inside: ~49 GB of real room
    expect(wslRoomGb({ windowsFree: 8.9, diskFile: 272.8, localUsed: 232.6, localFree: 723 })).toBe(49.1)
    expect(diskLevel(wslRoomGb({ windowsFree: 8.9, diskFile: 272.8, localUsed: 232.6, localFree: 723 }))).toBe('ok')
    // a full disk file and a full C: is critical
    expect(diskLevel(wslRoomGb({ windowsFree: 5, diskFile: 240, localUsed: 239, localFree: 700 }))).toBe('critical')
    // the file size unknown: C: alone, as before
    expect(wslRoomGb({ windowsFree: 8.9, localFree: 723 })).toBe(8.9)
    // never more than WSL's own free space
    expect(wslRoomGb({ windowsFree: 100, diskFile: 300, localUsed: 200, localFree: 50 })).toBe(50)
  })
})
