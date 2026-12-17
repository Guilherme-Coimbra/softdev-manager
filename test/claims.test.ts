import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireClaim, claimedByOther, readClaim, releaseClaim, renewClaim } from '../src/core/claims'

const ref = { owner: 'o', repo: 'r', number: 42 }
let root: string | undefined

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = undefined
})

describe('issue claims', () => {
  it('one worker owns an issue and another is refused', async () => {
    root = mkdtempSync(join(tmpdir(), 'sdm-claims-'))
    expect(await acquireClaim(root, ref, { worker: 'dev1', role: 'issues', project: 'p' }, 60_000)).toBe(true)
    expect(await acquireClaim(root, ref, { worker: 'dev2', role: 'issues', project: 'p' }, 60_000)).toBe(false)
    expect(await claimedByOther(root, ref, 'dev2')).toBe(true)
    expect(await renewClaim(root, ref, 'dev2')).toBe(false)
    expect(await renewClaim(root, ref, 'dev1')).toBe(true)
    await releaseClaim(root, ref, 'dev2')
    expect((await readClaim(root, ref))?.worker).toBe('dev1')
    await releaseClaim(root, ref, 'dev1')
    expect(await readClaim(root, ref)).toBeUndefined()
  })

  it('an expired lease can be taken over', async () => {
    root = mkdtempSync(join(tmpdir(), 'sdm-claims-'))
    expect(await acquireClaim(root, ref, { worker: 'dev1', role: 'issues', project: 'p' }, 20)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(await claimedByOther(root, ref, 'dev2')).toBe(false)
    expect(await acquireClaim(root, ref, { worker: 'dev2', role: 'issues', project: 'p' }, 60_000)).toBe(true)
    expect((await readClaim(root, ref))?.worker).toBe('dev2')
  })

  it('rejects a traversing issue reference', async () => {
    root = mkdtempSync(join(tmpdir(), 'sdm-claims-'))
    await expect(readClaim(root, { owner: '..', repo: 'r', number: 42 })).rejects.toThrow('invalid issue reference')
  })
})
