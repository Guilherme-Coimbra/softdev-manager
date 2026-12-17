import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { Journal, runIdFor, slugify } from '../src/core/journal'
import type { RunMeta } from '../src/core/status'

const START = new Date('2026-11-11T09:30:00.000Z')

function tempJournal(): Journal {
  return new Journal(mkdtempSync(join(tmpdir(), 'sdm-journal-')))
}

function meta(over: Partial<Omit<RunMeta, 'runId'>> = {}): Omit<RunMeta, 'runId'> {
  return {
    kind: 'headless',
    stage: 'Test review',
    label: 'agent:ready-to-test-review',
    sessionId: '11111111-1111-4111-8111-111111111111',
    cwd: '/repo',
    name: 'r#42 Test review',
    startedAt: START.toISOString(),
    ...over
  }
}

describe('S4.3 journal reading and writing', () => {
  it('S4.3 creates meta.json at the SPEC §5 path with the runId format', async () => {
    const journal = tempJournal()
    expect(slugify('Test review')).toBe('test-review')
    expect(runIdFor(START, 'Test review')).toBe('20261111T093000Z-test-review')
    expect(runIdFor(START, undefined)).toBe('20261111T093000Z-generic')

    const created = await journal.createRun({ owner: 'o', repo: 'r', number: 42 }, meta())
    expect(created.runId).toBe('20261111T093000Z-test-review')
    const path = join(
      journal.root,
      'issues/o/r/42/runs/20261111T093000Z-test-review/meta.json',
    )
    expect(existsSync(path)).toBe(true)
    expect(JSON.parse(await readFile(path, 'utf8')).runId).toBe('20261111T093000Z-test-review')
    expect(existsSync(journal.streamPath('o', 'r', 42, created.runId))).toBe(true)
    expect(existsSync(journal.stderrPath('o', 'r', 42, created.runId))).toBe(true)
  })

  it('S4.3 updateRun merges fields and listRuns returns them oldest first', async () => {
    const journal = tempJournal()
    const first = await journal.createRun({ owner: 'o', repo: 'r', number: 42 }, meta())
    const second = await journal.createRun(
      { owner: 'o', repo: 'r', number: 42 },
      meta({ startedAt: '2026-11-11T10:30:00.000Z' }),
    )
    const updated = await journal.updateRun({ owner: 'o', repo: 'r', number: 42 }, first.runId, {
      endedAt: '2026-11-11T09:40:00.000Z',
      exitCode: 0,
      result: { subtype: 'success', isError: false, numTurns: 3, durationMs: 100, costUsd: 0.01 },
      outcome: 'handed-off',
    })
    expect(updated.stage).toBe('Test review')
    expect(updated.sessionId).toBe(meta().sessionId)
    expect(updated.endedAt).toBe('2026-11-11T09:40:00.000Z')
    expect(updated.result?.numTurns).toBe(3)

    const { runs, warnings } = await journal.listRuns({ owner: 'o', repo: 'r', number: 42 })
    expect(warnings).toEqual([])
    expect(runs.map((run) => run.runId)).toEqual([first.runId, second.runId])
    expect(runs[0].outcome).toBe('handed-off')
  })

  it('S4.3 issue.json round-trips tracked, paused and overrides', async () => {
    const journal = tempJournal()
    const entry = {
      tracked: true,
      paused: true,
      title: 'Add a settings page',
      overrides: { Implement: { profile: 'deepseek', model: 'm', effort: 'high' } },
      type: 'Feature',
      lastStage: 'Prepare',
    }
    await journal.writeIssue('o', 'r', 42, entry)
    expect(await journal.readIssue('o', 'r', 42)).toEqual(entry)
    expect(await journal.readIssue('o', 'r', 43)).toBeUndefined()
  })
})

describe('S4.4 atomic writes', () => {
  it('S4.4 leaves no .tmp file behind', async () => {
    const journal = tempJournal()
    await journal.createRun({ owner: 'o', repo: 'r', number: 42 }, meta())
    await journal.writeIssue('o', 'r', 42, { tracked: true, paused: false, title: 't', overrides: {} })
    const issueDir = join(journal.root, 'issues/o/r/42')
    const all = [issueDir, join(issueDir, 'runs/20261111T093000Z-test-review')]
    for (const dir of all) {
      for (const name of readdirSync(dir)) expect(name.endsWith('.tmp')).toBe(false)
    }
  })

  it('S4.4 a reader never sees partial JSON', async () => {
    const journal = tempJournal()
    await journal.writeIssue('o', 'r', 42, { tracked: true, paused: false, title: 't', overrides: {} })
    const path = journal.issuePath('o', 'r', 42)
    const reads: Promise<void>[] = []
    for (let i = 0; i < 200; i++) {
      await journal.writeIssue('o', 'r', 42, {
        tracked: true,
        paused: i % 2 === 0,
        title: `t${i}`,
        overrides: {},
      })
      reads.push(
        readFile(path, 'utf8').then((text) => {
          const parsed = JSON.parse(text) as { title: string }
          expect(parsed.title).toMatch(/^t\d+$/)
        }),
      )
    }
    await Promise.all(reads)
  })
})

describe('S4.5 unreadable journal entries', () => {
  it('S4.5 a corrupt meta.json is skipped with a warning, other runs still load', async () => {
    const journal = tempJournal()
    const good = await journal.createRun({ owner: 'o', repo: 'r', number: 42 }, meta())
    const badDir = join(journal.root, 'issues/o/r/42/runs/broken')
    mkdirSync(badDir, { recursive: true })
    writeFileSync(join(badDir, 'meta.json'), '{ not json')

    const { runs, warnings } = await journal.listRuns({ owner: 'o', repo: 'r', number: 42 })
    expect(runs.map((run) => run.runId)).toEqual([good.runId])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('broken')
  })
})

describe('S4.6 tracked issues', () => {
  it('S4.6 listTrackedIssues finds every tracked issue.json across repos', async () => {
    const journal = tempJournal()
    await journal.writeIssue('o', 'r', 42, { tracked: true, paused: false, title: 'a', overrides: {} })
    await journal.writeIssue('o', 'other', 7, { tracked: true, paused: false, title: 'b', overrides: {} })
    await journal.writeIssue('o', 'r', 43, { tracked: false, paused: false, title: 'c', overrides: {} })

    const { issues, warnings } = await journal.listTrackedIssues()
    expect(warnings).toEqual([])
    expect(issues.map((issue) => `${issue.owner}/${issue.repo}#${issue.number}:${issue.entry.title}`).sort()).toEqual([
      'o/other#7:b',
      'o/r#42:a',
    ])
  })
})
