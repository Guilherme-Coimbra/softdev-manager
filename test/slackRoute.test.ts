import { describe, expect, it } from 'vitest'
import { slackPipelineFor } from '../src/core/connectors'
import type { Factory, FactoryProject } from '../src/core/factory'
import type { PipelineInstance } from '../src/core/instances'
import { managerDefaultPipelines } from '../src/core/pipelines'
import { isPerson } from '../src/core/slack'
import { authorOf } from '../src/core/slackThreads'
import { addressesWorker, deliverable, resolveIssueKey, scopeOfChannel } from '../src/core/slackRoute'
import { parseWorkerConfig } from '../src/core/worker'

const project = (patch: Partial<FactoryProject> = {}): FactoryProject => ({
  id: 'acme',
  name: 'Acme',
  owner: 'org',
  repos: ['api', 'org/api'],
  slackChannel: 'CPROJECT001',
  teams: [
    { id: 'development', name: 'Development', settings: { slackChannel: 'CTEAMDEV001' }, createdAt: '' },
    { id: 'design', name: 'Design', createdAt: '' },
  ],
  createdAt: '',
  updatedAt: '',
  ...patch,
})
const factory = (): Factory => ({ version: 1, projects: [project()], updatedAt: '' })

describe('slack routing', () => {
  it('SR1 finds whose channel a message came in', () => {
    expect(scopeOfChannel(factory(), 'CTEAMDEV001')).toMatchObject({ project: { id: 'acme' }, teamId: 'development' })
    expect(scopeOfChannel(factory(), 'CPROJECT001')).toMatchObject({ project: { id: 'acme' } })
    expect(scopeOfChannel(factory(), 'CPROJECT001')?.teamId).toBeUndefined()
    expect(scopeOfChannel(factory(), 'COTHER00001')).toBeUndefined()
  })

  it('SR2 turns the id a worker wrote into an issue key', () => {
    const p = project()
    expect(resolveIssueKey('org/api#7', p)).toBe('org/api#7')
    expect(resolveIssueKey('api#7', p)).toBe('org/api#7')
    expect(resolveIssueKey('api#42', p)).toBe('org/api#42')
    expect(resolveIssueKey('#42', p)).toBeUndefined()
    expect(resolveIssueKey('42', project({ repos: ['api'] }))).toBe('org/api#42')
    expect(resolveIssueKey('tools#14', p)).toBe('org/tools#14')
    expect(resolveIssueKey('org/.github#1', p)).toBe('org/.github#1')
    expect(resolveIssueKey('someone-else/repo#1', p)).toBeUndefined()
    expect(resolveIssueKey('nonsense', p)).toBeUndefined()
  })

  it('SR3 recognises who a message is addressed to', () => {
    const manager = { name: 'acme-manager', displayName: 'Acme Team Manager' }
    expect(addressesWorker('acme-manager', manager, false)).toBe(true)
    expect(addressesWorker('ACME-MANAGER', manager, false)).toBe(true)
    expect(addressesWorker('TM', manager, true)).toBe(true)
    // in the project channel several managers listen, so the generic name is not enough
    expect(addressesWorker('TM', manager, false)).toBe(false)
    expect(addressesWorker('someone-else', manager, true)).toBe(false)
    // the persona's handle is the way people address a worker
    expect(addressesWorker('paul', { ...manager, handle: 'paul' }, false)).toBe(true)
    expect(addressesWorker('paul', manager, false)).toBe(false)
    expect(addressesWorker('ped', { ...manager, handle: 'paul', aliases: ['ped', 'pe'] }, false)).toBe(true)
  })

  it('SR4 delivers a reply in an instance\'s thread from a person, or from a bot only when it addresses the worker', () => {
    const instance = { worker: 'acme-manager', slack: { channel: 'C1', threadTs: '10.0' }, state: 'waiting' } as PipelineInstance
    const reply = (patch: object) => ({ id: 'e', channel: 'C1', ts: '11.0', threadTs: '10.0', text: 'ok', ...patch })
    expect(deliverable(reply({ user: 'U1' }), instance, ['acme-manager'])).toBe(true)
    expect(deliverable(reply({ botId: 'B1', text: 'my own answer' }), instance, ['acme-manager'])).toBe(false)
    expect(deliverable(reply({ botId: 'B1', text: '@acme-manager r#42 go ahead' }), instance, ['acme-manager'])).toBe(true)
    expect(deliverable(reply({ user: 'U1', threadTs: '99.0' }), instance, ['acme-manager'])).toBe(false)
    expect(deliverable(reply({ user: 'U1', channel: 'C2' }), instance, ['acme-manager'])).toBe(false)
    expect(deliverable(reply({ user: 'U1', threadTs: undefined }), instance, ['acme-manager'])).toBe(false)
  })

  describe('who wrote a message', () => {
    const known = ['U0FOUNDER01']
    // The shapes Slack gives: a message typed in Slack; a post through the app's own user token (the person's `user`,
    // and the app's `bot_id`); a worker's post (`bot_id`, no `user`); the same user-token shape from someone unknown.
    const typed = { user: 'U0FOUNDER01' }
    const viaUserToken = { user: 'U0FOUNDER01', botId: 'B0APPBOT001' }
    const worker = { botId: 'B0APPBOT002' }
    const unknown = { user: 'U0UNKNOWN01', botId: 'B0APPBOT001' }

    it('SR6 takes a known person who posted through the app\'s user token as a person, as when typed', () => {
      expect(isPerson(typed, known)).toBe(true)
      expect(isPerson(viaUserToken, known)).toBe(true)
      expect(isPerson(worker, known)).toBe(false)
      expect(isPerson(unknown, known)).toBe(false)
      // typed in Slack: any user, as before (nobody has to be listed to be heard)
      expect(isPerson({ user: 'U0UNKNOWN01' }, known)).toBe(true)
      expect(isPerson({}, known)).toBe(false)
    })

    it('SR7 delivers a reply posted through the user token to a waiting session; a worker\'s own post still never comes back', () => {
      const instance = { worker: 'acme-manager', slack: { channel: 'C1', threadTs: '10.0' }, state: 'waiting' } as PipelineInstance
      const reply = (patch: object) => ({ id: 'e', channel: 'C1', ts: '11.0', threadTs: '10.0', text: 'ok', ...patch })
      expect(deliverable(reply(viaUserToken), instance, ['acme-manager'], known)).toBe(true)
      expect(deliverable(reply(typed), instance, ['acme-manager'], known)).toBe(true)
      expect(deliverable(reply(worker), instance, ['acme-manager'], known)).toBe(false)
      expect(deliverable(reply(unknown), instance, ['acme-manager'], known)).toBe(false)
      expect(deliverable(reply({ ...viaUserToken }), instance, ['acme-manager'])).toBe(false)
    })

    it('SR8 names no worker as the author of a person\'s post, whatever bot id it carries', () => {
      expect(authorOf({ text: '*Nova:* hi', botId: 'B0APPBOT002' })).toBe('Nova')
      expect(authorOf({ text: '*Nova:* hi', user: 'U0FOUNDER01', botId: 'B0APPBOT001' }, known)).toBeUndefined()
      expect(authorOf({ text: '*Nova:* hi', user: 'U0UNKNOWN01', botId: 'B0APPBOT001' }, known)).toBe('Nova')
    })
  })

  it('SR5 matches a request to the pipeline that listens to that channel, and to the state the issue is in', () => {
    const config = parseWorkerConfig({ version: 1, role: 'manager', project: 'Acme', repos: ['r'], profile: 'claude', model: 'sonnet', maxActive: 1, maxWorking: 1, pollSeconds: 30 })
    const pipelines = managerDefaultPipelines(config, undefined)
    const blocked = { status: { status: 'blocked', color: 'yellow', waitingLabel: 'waiting:decision' }, pmWaiting: ['waiting:decision'] } as never
    const running = { status: { status: 'running', color: 'green' }, pmWaiting: ['waiting:decision'] } as never
    // a blocked issue goes to Decide; any other message about an issue goes to the Default pipeline
    expect(slackPipelineFor(pipelines, { teamChannel: true }, true, blocked)?.pipeline.id).toBe('decide')
    expect(slackPipelineFor(pipelines, { teamChannel: true }, true, running)?.pipeline.id).toBe('default')
    expect(slackPipelineFor(pipelines, { teamChannel: true }, true)?.pipeline.id).toBe('default')
    expect(slackPipelineFor(pipelines, { teamChannel: false }, true, blocked)).toBeUndefined()
    const project = slackPipelineFor(
      pipelines.map((p) => (p.id === 'decide' ? { ...p, nodes: p.nodes.map((n) => (n.type === 'event' && n.source === 'slack.message' ? { ...n, filter: { channel: 'project', status: 'blocked', waiting: 'pm-waiting' } } : n)) } : p)),
      { teamChannel: false },
      true,
      blocked,
    )
    expect(project?.pipeline.id).toBe('decide')
    expect(slackPipelineFor(pipelines.map((p) => ({ ...p, enabled: false })), { teamChannel: true }, true, blocked)).toBeUndefined()
  })
})
