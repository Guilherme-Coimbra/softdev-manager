import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { finishLook, newLookToken, pendingHandovers, pruneLooks, readLook, recordLook, writeHandover } from '../src/core/looks'

let root: string
afterEach(() => rmSync(root, { recursive: true, force: true }))

const look = (token: string, at = new Date().toISOString()) => ({ token, worker: 'acme-pm', projectId: 'acme', teamId: 'management', match: { step: { id: 's' } }, key: 'daily-look:x', sessionName: 'PM · Widgets · daily look', cwd: '/tmp', context: {}, at })

describe('looks', () => {
  it('records a look, takes one hand-over, and forgets it when done', async () => {
    root = mkdtempSync(join(tmpdir(), 'looks-'))
    const token = newLookToken()
    expect(token).toMatch(/^[a-z0-9]+$/)
    expect(await writeHandover(root, token, 'x')).toBe('unknown')
    await recordLook(root, look(token))
    expect(await writeHandover(root, token, 'Escalate Sprint 2')).toBe('written')
    expect(await writeHandover(root, token, 'again')).toBe('already')
    expect((await pendingHandovers(root)).map((entry) => entry.what)).toEqual(['Escalate Sprint 2'])
    await finishLook(root, token)
    expect(await pendingHandovers(root)).toEqual([])
    expect(await readLook(root, token)).toBeUndefined()
  })

  it('refuses tokens that could leave its folder, and prunes old looks that never handed over', async () => {
    root = mkdtempSync(join(tmpdir(), 'looks-'))
    await expect(recordLook(root, look('../x'))).rejects.toThrow()
    expect(await readLook(root, '../x')).toBeUndefined()
    await recordLook(root, look('old', '2026-01-01T00:00:00Z'))
    await recordLook(root, look('fresh'))
    await pruneLooks(root, new Date())
    expect(await readLook(root, 'old')).toBeUndefined()
    expect(await readLook(root, 'fresh')).toBeDefined()
  })
})
