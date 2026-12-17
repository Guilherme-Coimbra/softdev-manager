import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { archiveEndedInstances, closeQueuedInstances, collaboratorDesired, listInstances, listInstancesFor, openInstance, runningCount, syncInstances } from '../src/core/instances'

let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sdm-instances-'))
})

describe('pipeline instances', () => {
  it('I1 keeps one open instance per pipeline and key: a second event attaches to it', async () => {
    const first = await openInstance(root, { worker: 'acme-manager', pipeline: 'decide', key: 'o/r#42', state: 'running' })
    const again = await openInstance(root, { worker: 'acme-manager', pipeline: 'decide', key: 'o/r#42', state: 'running' })
    expect(again.id).toBe(first.id)
    expect(await listInstances(root)).toHaveLength(1)
    const other = await openInstance(root, { worker: 'acme-manager', pipeline: 'decide', key: 'o/r#43', state: 'running' })
    expect(other.id).not.toBe(first.id)
    expect(await listInstances(root)).toHaveLength(2)
  })

  it('I1b lists the instances of one key (not a key that only starts the same) and sees a changed file', async () => {
    await openInstance(root, { worker: 'acme-manager', pipeline: 'decide', key: 'o/r#4', state: 'running' })
    await openInstance(root, { worker: 'acme-manager', pipeline: 'task', key: 'o/r#4', state: 'waiting', waitingFor: 'queued' })
    await openInstance(root, { worker: 'acme-manager', pipeline: 'decide', key: 'o/r#42', state: 'running' })
    expect((await listInstancesFor(root, 'o/r#4')).map((entry) => entry.pipeline).sort()).toEqual(['decide', 'task'])
    await closeQueuedInstances(root, 'o/r#4')
    expect((await listInstancesFor(root, 'o/r#4')).find((entry) => entry.pipeline === 'task')?.state).toBe('done')
    expect((await listInstances(root)).find((entry) => entry.pipeline === 'task')?.state).toBe('done')
  })

  it('I2 syncs the open set: opens, updates and closes, and a finished key starts a new instance later', async () => {
    const wanted = (key: string, state: 'running' | 'waiting', waitingFor?: string) => ({
      worker: 'acme-manager',
      pipeline: 'decide',
      key,
      state,
      ...(waitingFor ? { waitingFor } : {}),
    })
    await syncInstances(root, 'decide', [wanted('o/r#1', 'running'), wanted('o/r#2', 'running')])
    await syncInstances(root, 'decide', [wanted('o/r#1', 'waiting', 'a reply'), wanted('o/r#3', 'running')])
    const all = await listInstances(root)
    const byKey = (key: string) => all.filter((instance) => instance.key === key)
    expect(byKey('o/r#1')[0]).toMatchObject({ state: 'waiting', waitingFor: 'a reply' })
    expect(byKey('o/r#2')[0].state).toBe('done')
    expect(byKey('o/r#2')[0].endedAt).toBeTruthy()
    expect(byKey('o/r#3')[0].state).toBe('running')
    await syncInstances(root, 'decide', [wanted('o/r#2', 'running')], new Date(Date.now() + 31 * 60 * 1000))
    expect(byKey('o/r#2')).toHaveLength(1)
    const reopened = (await listInstances(root)).filter((instance) => instance.key === 'o/r#2')
    expect(reopened).toHaveLength(2)
    expect(reopened.filter((instance) => instance.state !== 'done')).toHaveLength(1)
  })

  it('I2b an item closed minutes ago and wanted again reopens its instance, with no new file', async () => {
    const wanted = { worker: 'acme-2', pipeline: 'feature-bug', key: 'o/r#111', state: 'waiting' as const, waitingFor: 'blocked' }
    const t0 = Date.parse('2026-12-02T10:00:00Z')
    for (let i = 0; i < 5; i += 1) {
      await syncInstances(root, 'feature-bug', [wanted], new Date(t0 + i * 60_000))
      await syncInstances(root, 'feature-bug', [], new Date(t0 + i * 60_000 + 30_000))
    }
    await syncInstances(root, 'feature-bug', [wanted], new Date(t0 + 10 * 60_000))
    const all = await listInstances(root)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ state: 'waiting', waitingFor: 'blocked' })
    expect(all[0].endedAt).toBeUndefined()
  })

  it('I2c archives week-old ended instances and older repeats of one key, never open ones', async () => {
    const wanted = (key: string) => ({ worker: 'w', pipeline: 'decide', key, state: 'running' as const, sessionName: `s-${key}` })
    const t0 = Date.parse('2026-12-01T00:00:00Z')
    for (let i = 0; i < 3; i += 1) {
      await openInstance(root, wanted('o/r#1'), new Date(t0 + i * 1000))
      await syncInstances(root, 'decide', [], new Date(t0 + i * 1000 + 500))
    }
    await openInstance(root, wanted('o/r#2'), new Date(t0))
    expect(await listInstances(root)).toHaveLength(4)
    expect(await archiveEndedInstances(root, new Date(t0 + 2 * 60 * 60 * 1000))).toBe(2)
    const left = await listInstances(root)
    expect(left.map((instance) => `${instance.key} ${instance.state}`).sort()).toEqual(['o/r#1 done', 'o/r#2 running'])
    expect(await archiveEndedInstances(root, new Date(t0 + 8 * 24 * 60 * 60 * 1000))).toBe(1)
    const next = await openInstance(root, wanted('o/r#1'), new Date(t0 + 9 * 24 * 60 * 60 * 1000))
    expect(next.state).toBe('running')
  })

  it('I3 sync leaves other pipelines alone', async () => {
    await openInstance(root, { worker: 'w', pipeline: 'issue-lifecycle', key: 'o/r#9', state: 'running' })
    await syncInstances(root, 'decide', [])
    expect((await listInstances(root)).find((instance) => instance.pipeline === 'issue-lifecycle')?.state).toBe('running')
  })

  it('I4 derives collaborator instances from what each worker holds', () => {
    const ref = (number: number) => ({ owner: 'o', repo: 'r', number })
    const status: Record<string, { status: string; stage?: string; waitingLabel?: string }> = {
      'o/r#1': { status: 'running', stage: 'Implement' },
      'o/r#2': { status: 'blocked', stage: 'Prepare', waitingLabel: 'wait:decision' },
      'o/r#3': { status: 'human-review' },
    }
    const desired = collaboratorDesired(
      [
        { name: 'acme', role: 'issues', active: [ref(1), ref(2)] },
        { name: 'acme-2', role: 'issues', active: [ref(3)] },
        { name: 'acme-manager', role: 'manager', active: [ref(9)] },
      ],
      (key) => status[key],
    )
    expect(desired.map((entry) => [entry.worker, entry.key, entry.state, entry.node, entry.waitingFor])).toEqual([
      ['acme', 'o/r#1', 'running', 's-implement', undefined],
      ['acme', 'o/r#2', 'waiting', 's-prepare', 'blocked: wait:decision'],
      ['acme-2', 'o/r#3', 'waiting', undefined, 'human-review'],
    ])
    expect(desired.every((entry) => entry.pipeline === 'issue-lifecycle')).toBe(true)
  })

  it('I5 counts running sessions per worker and pipeline, and closes only queued instances', async () => {
    await openInstance(root, { worker: 'tm', pipeline: 'decide', key: 'o/r#1', state: 'running', sessionName: 'PM · r#1' })
    await openInstance(root, { worker: 'tm', pipeline: 'decide', key: 'o/r#2', state: 'waiting', waitingFor: 'queued' })
    await openInstance(root, { worker: 'tm', pipeline: 'decide', key: 'o/r#3', state: 'waiting', sessionName: 'PM · r#3', waitingFor: 'a reply' })
    await openInstance(root, { worker: 'tm', pipeline: 'issue-lifecycle', key: 'o/r#2', state: 'waiting', waitingFor: 'ready' })
    const all = await listInstances(root)
    expect(runningCount(all, 'tm', 'decide')).toBe(1)
    expect(runningCount(all, 'tm', 'decide', 'o/r#1')).toBe(0)
    expect(runningCount(all, 'other', 'decide')).toBe(0)
    await closeQueuedInstances(root, 'o/r#2')
    await closeQueuedInstances(root, 'o/r#3')
    const after = await listInstances(root)
    const state = (pipeline: string, key: string) => after.find((entry) => entry.pipeline === pipeline && entry.key === key)?.state
    expect(state('decide', 'o/r#2')).toBe('done')
    expect(state('issue-lifecycle', 'o/r#2')).toBe('waiting')
    expect(state('decide', 'o/r#3')).toBe('waiting')
  })
})
