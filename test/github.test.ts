import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GhError, GhGitHub, type RepoRef } from '../src/core/github'
import { makeWorld, type World } from './helpers'

const ref: RepoRef = { owner: 'o', name: 'r' }

let world: World

afterEach(() => {
  world?.cleanup()
})

describe('S4.1 the gh calls of SPEC §8', () => {
  it('S4.1 repoIdentity', async () => {
    world = makeWorld()
    const github = new GhGitHub(world.ghPath)
    expect(await github.repoIdentity(world.repoPath)).toBe('o/r')
    expect(world.calls()[0]).toEqual(['repo', 'view', '--json', 'nameWithOwner'])
  })

  it('S4.2 viewer, organizations and repositories for the settings pickers', async () => {
    world = makeWorld()
    const github = new GhGitHub(world.ghPath)
    expect(await github.viewer()).toBe('o')
    expect(await github.organizations()).toEqual(['o'])
    expect(await github.repositories('o')).toEqual([
      { nameWithOwner: 'o/r', owner: 'o', name: 'r', isPrivate: false, description: 'fake repository' },
    ])
    expect(world.calls().slice(0, 3)).toEqual([
      ['api', 'user'],
      ['api', '--paginate', 'user/orgs'],
      ['repo', 'list', 'o', '--limit', '500', '--json', 'nameWithOwner,isPrivate,description'],
    ])
  })

  it('S4.1 snapshot flattens labels to names', async () => {
    world = makeWorld()
    world.addComment('## Test: done', '2026-11-11T09:31:00.000Z')
    const github = new GhGitHub(world.ghPath)
    const snapshot = await github.snapshot(ref, 42)
    expect(snapshot.state).toBe('OPEN')
    expect(snapshot.number).toBe(42)
    expect(snapshot.title).toBe('Add a settings page')
    expect(snapshot.url).toBe('https://github.com/o/r/issues/42')
    expect(snapshot.labels).toEqual(['agent:ready-to-test'])
    expect(snapshot.comments).toEqual([{ body: '## Test: done', createdAt: '2026-11-11T09:31:00.000Z' }])
    expect(world.calls()[0]).toEqual([
      'issue',
      'view',
      '42',
      '-R',
      'o/r',
      '--json',
      'number,title,state,url,labels,comments',
    ])
  })

  it('S4.3 listPullRequests parses readiness fields and closing references', async () => {
    world = makeWorld({
      issues: { '42': { linkedPrs: [7] } },
      pullRequests: {
        '7': {
          number: 7,
          title: 'A change',
          url: 'https://github.com/o/r/pull/7',
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          reviewDecision: 'APPROVED',
          baseRefName: 'dev',
          headRefName: '7-a-change',
          updatedAt: '2026-11-16T10:00:00.000Z',
          body: 'Closes #42\n\n## Follow-ups\nNone.',
          statusCheckRollup: [
            { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' },
          ],
        },
      },
    })
    const github = new GhGitHub(world.ghPath)
    const pulls = await github.listPullRequests(ref)
    expect(pulls).toHaveLength(1)
    expect(pulls[0]).toMatchObject({
      number: 7,
      state: 'OPEN',
      mergeStateStatus: 'CLEAN',
      checks: [{ name: 'ci', state: 'success' }],
      closes: [{ owner: 'o', repo: 'r', number: 42 }],
    })
    expect(world.calls()[0]).toEqual([
      'pr',
      'list',
      '-R',
      'o/r',
      '--state',
      'all',
      '--limit',
      '30',
      '--json',
      'number,title,url,state,isDraft,mergeable,mergeStateStatus,reviewDecision,baseRefName,headRefName,updatedAt,mergedAt,statusCheckRollup,body,closingIssuesReferences',
    ])
  })

  it('S4.3 pullRequest asks for merge state and merged time', async () => {
    world = makeWorld({
      pullRequests: {
        '7': {
          number: 7,
          title: 'A change',
          state: 'MERGED',
          isDraft: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          baseRefName: 'dev',
          headRefName: '7-a-change',
          updatedAt: '2026-11-16T10:00:00.000Z',
          mergedAt: '2026-11-16T11:00:00.000Z',
        },
      },
    })
    const github = new GhGitHub(world.ghPath)
    const pull = await github.pullRequest(ref, 7)
    expect(pull).toMatchObject({ state: 'MERGED', mergeStateStatus: 'CLEAN', mergedAt: '2026-11-16T11:00:00.000Z' })
    expect(world.calls()[0]).toEqual([
      'pr',
      'view',
      '7',
      '-R',
      'o/r',
      '--json',
      'number,title,url,state,isDraft,mergeable,mergeStateStatus,reviewDecision,baseRefName,headRefName,updatedAt,mergedAt,statusCheckRollup,body,closingIssuesReferences',
    ])
  })

  it('S4.1 listOpenIssues', async () => {
    world = makeWorld()
    const github = new GhGitHub(world.ghPath)
    const issues = await github.listOpenIssues(ref)
    expect(issues).toEqual([{ number: 42, title: 'Add a settings page', labels: ['agent:ready-to-test'], url: undefined, assignees: [] }])
    expect(world.calls()[0]).toEqual([
      'issue',
      'list',
      '-R',
      'o/r',
      '--state',
      'open',
      '--limit',
      '200',
      '--json',
      'number,title,labels,assignees,updatedAt',
    ])
  })

  it('S4.1 kills a gh call that hangs past its timeout', async () => {
    world = makeWorld()
    const script = join(world.root, 'hang-gh')
    writeFileSync(script, '#!/bin/sh\nsleep 10\n')
    chmodSync(script, 0o755)
    const github = new GhGitHub(script, {}, 50)
    await expect(github.viewer()).rejects.toThrow('timed out after 50 ms')
  })

  it('S4.1 blockedBy reads native blockers and resolves closed or merged issues', async () => {
    world = makeWorld({
      issues: {
        '42': { blockedBy: ['67', '68', '69', 'other/repo#5'] },
        '67': { state: 'OPEN', mergedPrs: [700] },
        '68': { state: 'CLOSED' },
        '69': { state: 'OPEN' },
      },
    })
    const github = new GhGitHub(world.ghPath)
    const result = await github.blockedBy(ref, 42)
    expect(result.truncated).toBe(false)
    expect(result.nodes).toEqual([
      expect.objectContaining({ ref: 'o/r#67', state: 'OPEN', resolved: true, mergedPullRequests: [700] }),
      expect.objectContaining({ ref: 'o/r#68', state: 'CLOSED', resolved: true }),
      expect.objectContaining({ ref: 'o/r#69', state: 'OPEN', resolved: false }),
      expect.objectContaining({ ref: 'other/repo#5', state: 'OPEN', resolved: false }),
    ])
    const call = world.calls()[0]
    expect(call.slice(0, 3)).toEqual(['api', 'graphql', '-f'])
    expect(call.find((arg) => arg.startsWith('query='))).toContain('blockedBy')
  })

  it('S4.1 comment sends the body on stdin', async () => {
    world = makeWorld()
    const github = new GhGitHub(world.ghPath)
    await github.comment(ref, 42, 'hello ## Test')
    expect(world.readState().issues['42'].comments.at(-1)?.body).toBe('hello ## Test')
    expect(world.calls()[0]).toEqual(['issue', 'comment', '42', '-R', 'o/r', '--body-file', '-'])
  })

  it('S4.1 addLabel', async () => {
    world = makeWorld()
    const github = new GhGitHub(world.ghPath)
    await github.addLabel(ref, 42, 'needs-human-action')
    expect(world.readState().issues['42'].labels).toEqual(['agent:ready-to-test', 'needs-human-action'])
    expect(world.calls()[0]).toEqual(['issue', 'edit', '42', '-R', 'o/r', '--add-label', 'needs-human-action'])
  })
})

describe('S4.2 failing gh calls', () => {
  it('S4.2 rejects with the stderr text and the command name, but never the stdin body', async () => {
    world = makeWorld()
    const github = new GhGitHub(world.ghPath)
    world.setFailNext(1)
    const body = 'this body must not appear in the error'
    let caught: unknown
    try {
      await github.comment(ref, 42, body)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(GhError)
    const error = caught as GhError
    expect(error.command).toBe('issue comment')
    expect(error.message).toContain('injected failure')
    expect(error.message).not.toContain(body)
  })
})

describe('S4.1/S4.2 WIP calls', () => {
  it('S4.1 wipLimits and wipBoard', async () => {
    world = makeWorld({
      variables: { WIP_LIMITS: '{"In progress":2,"In review":1}' },
      board: [{ repo: 'o/r', number: 42, state: 'OPEN', column: 'In progress' }],
    })
    const github = new GhGitHub(world.ghPath)
    expect(await github.wipLimits('acme-org', 'WIP_LIMITS')).toEqual({ 'In progress': 2, 'In review': 1 })
    expect(await github.wipBoard('acme-org', 6, 'Status')).toEqual([
      { repo: 'o/r', number: 42, state: 'OPEN', column: 'In progress' },
    ])
    const calls = world.calls()
    expect(calls[0]).toEqual(['api', 'orgs/acme-org/actions/variables/WIP_LIMITS', '--jq', '.value'])
    expect(calls[1].slice(0, 7)).toEqual([
      'api',
      'graphql',
      '--paginate',
      '-f',
      expect.stringMatching(/^query=/),
      '-f',
      'org=acme-org',
    ])
    expect(calls[1].slice(7)).toEqual(['-F', 'project=6', '-f', 'field=Status', '-f', 'scopeField=Scope', '-f', 'priorityField=Priority'])
  })

  it('S4.2 wipLimits rejects when the variable is missing', async () => {
    world = makeWorld()
    const github = new GhGitHub(world.ghPath)
    await expect(github.wipLimits('org', 'MISSING')).rejects.toBeInstanceOf(GhError)
  })
})

describe('repository from the git remote', () => {
  it('reads owner/name from https and ssh remotes without the network', async () => {
    const { execFileSync } = await import('node:child_process')
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { repoFromRemote } = await import('../src/core/github')
    const dir = mkdtempSync(join(tmpdir(), 'sdm-remote-'))
    execFileSync('git', ['init', '-q', dir])
    expect(repoFromRemote(dir)).toBeUndefined()
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'git@github.com:acme-org/api.git'])
    expect(repoFromRemote(dir)).toBe('acme-org/api')
    execFileSync('git', ['-C', dir, 'remote', 'set-url', 'origin', 'https://github.com/o/r'])
    expect(repoFromRemote(dir)).toBe('o/r')
  })
})
