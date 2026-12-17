import { describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { processRequests, submitRequest, writeOwner } from '../src/core/requests'

describe('a request the owner does not answer in time', () => {
  it('stays queued for a person (the owner is busy after a boot), and the owner runs it later', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-requests-'))
    await writeOwner(root, 'serve')
    let slow = 0
    const result = await submitRequest(root, { action: 'resume' }, { timeoutMs: 100, intervalMs: 10, slowMs: 20, onSlow: () => { slow += 1 }, queueOnTimeout: true })
    expect(result.ok).toBe(true)
    expect(result.message).toMatch(/queued/)
    expect(slow).toBe(1)
    const handled: string[] = []
    expect(await processRequests(root, async (request) => { handled.push(request.action); return 'done' })).toBe(1)
    expect(handled).toEqual(['resume'])
  })

  it('is withdrawn for a caller that retries by itself (a worker), as before', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-requests-'))
    await writeOwner(root, 'serve')
    await expect(submitRequest(root, { action: 'resume' }, { timeoutMs: 50, intervalMs: 10 })).rejects.toThrow('did not answer in time')
    expect(readdirSync(join(root, 'requests')).filter((name) => name.endsWith('.json'))).toEqual([])
  })
})
