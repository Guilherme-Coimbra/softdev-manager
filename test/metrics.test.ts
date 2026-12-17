import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appendAudit } from '../src/core/audit'
import { Journal, type IssueRef } from '../src/core/journal'
import { readMetrics } from '../src/core/metrics'
import { writeOwnerView } from '../src/core/ownerView'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function root(): string {
  const path = mkdtempSync(join(tmpdir(), 'sdm-metrics-'))
  roots.push(path)
  return path
}

const NOW = new Date('2026-11-18T12:00:00.000Z')

function daysAgo(days: number, minutes = 0): string {
  return new Date(NOW.getTime() - days * 86_400_000 + minutes * 60_000).toISOString()
}

async function track(journal: Journal, ref: IssueRef): Promise<void> {
  await journal.writeIssue(ref.owner, ref.repo, ref.number, {
    tracked: true,
    paused: false,
    title: `issue ${ref.number}`,
    overrides: {},
    state: 'OPEN',
    labels: ['stage:test'],
  })
}

async function stageRun(
  journal: Journal,
  ref: IssueRef,
  stage: string,
  startedAt: string,
  endedAt: string,
  outcome: 'handed-off' | 'failed' | 'needs-human' | 'interrupted',
  handoffAt?: string,
): Promise<void> {
  const run = await journal.createRun(ref, {
    kind: 'headless',
    stage,
    label: `stage:${stage.toLowerCase()}`,
    sessionId: `session-${stage}-${startedAt}`,
    cwd: '/repo',
    name: `r#${ref.number} ${stage}`,
    startedAt,
  })
  await journal.updateRun(ref, run.runId, {
    endedAt,
    outcome,
    ...(handoffAt ? { handoffAt } : {}),
  })
}

describe('delivery metrics', () => {
  it('summarises sessions, completions, durations, quality, queue and handoff lag', async () => {
    const dir = root()
    const journal = new Journal(dir)
    const one: IssueRef = { owner: 'o', repo: 'r', number: 1 }
    const two: IssueRef = { owner: 'o', repo: 'r', number: 2 }
    await track(journal, one)
    await track(journal, two)

    await stageRun(journal, one, 'Test', daysAgo(3), daysAgo(3, 10), 'handed-off')
    await stageRun(journal, one, 'Implement', daysAgo(2), daysAgo(2, 20), 'handed-off', daysAgo(2, 18))
    await stageRun(journal, two, 'Test', daysAgo(1), daysAgo(1, 5), 'failed')

    await writeOwnerView(dir, {
      version: 1,
      at: NOW.toISOString(),
      pid: process.pid,
      issues: [
        { issue: 'o/r#1', tracked: true, status: 'human-review', color: 'green' },
        { issue: 'o/r#2', tracked: true, status: 'ready', color: 'green' },
      ],
    })
    await appendAudit(dir, { at: daysAgo(1), actor: 'owner', type: 'issue.queued', issue: 'o/r#2' })
    await appendAudit(dir, { at: daysAgo(1, 30), actor: 'owner', type: 'issue.queue-released', issue: 'o/r#2' })

    const metrics = await readMetrics(dir, { days: 7, now: NOW })
    expect(metrics.sessions.total).toBe(3)
    expect(metrics.sessions.live).toBe(0)
    expect(metrics.sessions.perDay).toHaveLength(7)
    expect(metrics.completions.total).toBe(1)
    expect(metrics.completions.perDay.find((day) => day.total === 1)?.day).toBe(daysAgo(2).slice(0, 10))
    expect(metrics.cycle).toMatchObject({ count: 1, medianHours: 24.3 })
    expect(metrics.stage).toMatchObject({ count: 2, meanMinutes: 15, medianMinutes: 15 })
    expect(metrics.durations).toEqual([
      { stage: 'Implement', count: 1, meanMinutes: 20, medianMinutes: 20 },
      { stage: 'Test', count: 1, meanMinutes: 10, medianMinutes: 10 },
    ])
    expect(metrics.quality).toMatchObject({ total: 3, handedOff: 2, failed: 1, failureRate: 0.33 })
    expect(metrics.queue).toMatchObject({ count: 1, meanMinutes: 30, medianMinutes: 30 })
    expect(metrics.handoff).toMatchObject({ count: 1, meanSeconds: 120, medianSeconds: 120 })
    expect(metrics.repos).toEqual([
      { repo: 'o/r', sessions: 3, completed: 1, medianStageMinutes: 15, failureRate: 0.33 },
    ])
    expect(metrics.history).toHaveLength(7)
    expect(metrics.history.find((day) => day.completed === 1)).toMatchObject({
      day: '2026-11-16',
      medianCycleHours: 24.33,
      medianHandoffSeconds: 120,
    })
    expect(metrics.history.find((day) => day.failures === 1)).toMatchObject({
      day: '2026-11-17',
      ended: 1,
      failureRate: 1,
      medianQueueMinutes: 30,
    })
    expect(metrics.scorecard).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: 'Test', runs: 2, handedOff: 1, failed: 1 }),
      expect.objectContaining({ stage: 'Implement', runs: 1, handedOff: 1 }),
    ]))
  })

  it('filters by repository and ignores issues outside it', async () => {
    const dir = root()
    const journal = new Journal(dir)
    const inside: IssueRef = { owner: 'o', repo: 'r', number: 1 }
    const outside: IssueRef = { owner: 'o', repo: 'other', number: 2 }
    await track(journal, inside)
    await track(journal, outside)
    await stageRun(journal, inside, 'Test', daysAgo(1), daysAgo(1, 10), 'handed-off')
    await stageRun(journal, outside, 'Test', daysAgo(1), daysAgo(1, 10), 'handed-off')

    const metrics = await readMetrics(dir, { days: 7, repo: 'r', now: NOW })
    expect(metrics.repo).toBe('r')
    expect(metrics.sessions.total).toBe(1)
    expect(metrics.repos.map((repo) => repo.repo)).toEqual(['o/r'])
  })

  it('counts a live session and a completed closed issue', async () => {
    const dir = root()
    const journal = new Journal(dir)
    const ref: IssueRef = { owner: 'o', repo: 'r', number: 1 }
    await track(journal, ref)
    await journal.writeIssue('o', 'r', 1, {
      tracked: true,
      paused: false,
      title: 'issue 1',
      overrides: {},
      state: 'CLOSED',
      labels: [],
    })
    await stageRun(journal, ref, 'Test', daysAgo(2), daysAgo(2, 10), 'handed-off')
    const live = await journal.createRun(ref, {
      kind: 'headless',
      stage: 'Implement',
      label: 'stage:implement',
      sessionId: 'live-session',
      cwd: '/repo',
      name: 'r#1 Implement',
      startedAt: daysAgo(0, -3),
    })
    expect(live.endedAt).toBeUndefined()
    await writeOwnerView(dir, {
      version: 1,
      at: NOW.toISOString(),
      pid: process.pid,
      issues: [{ issue: 'o/r#1', tracked: true, status: 'running', color: 'green' }],
    })

    const metrics = await readMetrics(dir, { days: 7, now: NOW })
    expect(metrics.sessions.live).toBe(1)
    expect(metrics.completions.total).toBe(1)
  })
})
