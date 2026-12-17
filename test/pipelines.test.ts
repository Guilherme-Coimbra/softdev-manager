import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Pipeline } from '../src/core/config'
import {
  collaboratorDefaultPipelines,
  effectiveWorkerPipelines,
  managerDefaultPipelines,
  parseWorkerPipelines,
  saveWorkerPipelines,
  pipelineForIssue,
  resumeMessageFor,
  stageOverrideFor,
  workerPipelinesPath,
} from '../src/core/pipelines'
import { pipelineFor, startMatches } from '../src/core/connectors'
import { personaOf } from '../src/core/persona'
import { cloneWorker, parseWorkerConfig, saveWorkerConfig, type WorkerConfig } from '../src/core/worker'

const repoPipeline = (): Pipeline => ({
  version: 1,
  labels: { done: 'ready-for-human-review', waiting: ['wait:decision', 'wait:human'], pmWaiting: ['wait:decision'], repairWaiting: 'wait:human' },
  permissionMode: 'auto',
  stages: [
    { name: 'Prepare', label: 'agent:ready-to-prepare', prompt: 'Prepare {issue}', interactive: true },
    { name: 'Implement', label: 'agent:ready-to-implement', prompt: 'Implement {issue}', interactive: false, mcp: ['notion'] },
    { name: 'Investigate', label: 'agent:ready-to-investigate', prompt: 'Investigate {issue}', interactive: false, types: ['Bug'] },
  ],
})

const config = (patch: Partial<WorkerConfig> = {}): WorkerConfig =>
  parseWorkerConfig({
    version: 1,
    project: 'Acme',
    projectId: 'acme',
    teamId: 'development',
    repos: ['o/api'],
    profile: 'claude',
    model: 'sonnet',
    maxActive: 1,
    maxWorking: 1,
    pollSeconds: 30,
    ...patch,
  })

const saved = { config: process.env.SOFTDEV_MANAGER_CONFIG, data: process.env.XDG_DATA_HOME }
let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sdm-pipelines-'))
  mkdirSync(join(dir, 'cfg', 'workers'), { recursive: true })
  process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'cfg', 'config.json')
  process.env.XDG_DATA_HOME = join(dir, 'data')
})

afterEach(() => {
  if (saved.config === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
  else process.env.SOFTDEV_MANAGER_CONFIG = saved.config
  if (saved.data === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = saved.data
})

describe('worker pipelines', () => {
  it('P1 parses a pipeline and rejects broken graphs', () => {
    const good = {
      version: 1,
      pipelines: [
        {
          id: 'decide',
          name: 'Decide',
          enabled: true,
          maxInstances: 2,
          nodes: [
            { id: 'e1', type: 'event', kind: 'start', source: 'github.label', filter: { label: 'wait:decision' } },
            { id: 's1', type: 'step', kind: 'decide', name: 'Decide', prompt: 'Decide {issue}', resume: false },
          ],
          edges: [{ from: 'e1', to: 's1' }],
        },
      ],
    }
    expect(parseWorkerPipelines(good).pipelines[0].maxInstances).toBe(2)
    const broken = (patch: (p: any) => void) => {
      const copy = JSON.parse(JSON.stringify(good))
      patch(copy.pipelines[0])
      return () => parseWorkerPipelines(copy)
    }
    expect(broken((p) => p.edges.push({ from: 'e1', to: 'nope' }))).toThrow(/unknown node/)
    expect(broken((p) => p.nodes.push({ id: 'e1', type: 'event', kind: 'end' }))).toThrow(/duplicate node/)
    expect(broken((p) => (p.maxInstances = 0))).toThrow(/maxInstances/)
    expect(broken((p) => (p.nodes[1].prompt = ''))).toThrow(/prompt/)
    expect(broken((p) => (p.nodes[0].kind = 'circle'))).toThrow(/kind/)
    expect(() => parseWorkerPipelines({ version: 1, pipelines: [good.pipelines[0], good.pipelines[0]] })).toThrow(/duplicate pipeline/)
  })

  it('P2 builds the default collaborator pipeline from the repo stages', () => {
    const untyped = repoPipeline()
    untyped.stages = untyped.stages.map((stage) => ({ ...stage, types: undefined }))
    const pipelines = collaboratorDefaultPipelines(untyped)
    expect(pipelines.map((pipeline) => pipeline.id)).toEqual(['issue-lifecycle', 'default'])
    const [lifecycle] = pipelines
    const steps = lifecycle.nodes.filter((node) => node.type === 'step')
    expect(steps.map((step) => (step as { name: string }).name)).toEqual(['Prepare', 'Implement', 'Investigate'])
    const events = lifecycle.nodes.filter((node) => node.type === 'event' && node.kind !== 'end')
    expect(events.map((event) => (event as { filter?: { label?: string } }).filter?.label)).toEqual([
      'agent:ready-to-prepare',
      'agent:ready-to-implement',
      'agent:ready-to-investigate',
    ])
    // the first stage starts an instance; each later one continues it when its label arrives
    expect(events.map((event) => event.kind)).toEqual(['start', 'resume', 'resume'])
    const implement = steps.find((step) => (step as { name: string }).name === 'Implement') as { mcp?: string[]; prompt: string }
    expect(implement.mcp).toEqual(['notion'])
    expect(implement.prompt).toBe('Implement {issue}')
    expect(lifecycle.nodes.some((node) => node.type === 'event' && node.kind === 'end' && (node as { filter?: { label?: string } }).filter?.label === 'ready-for-human-review')).toBe(true)
    // every edge points at a node that exists, so it round-trips through the parser
    expect(() => parseWorkerPipelines({ version: 1, pipelines: [lifecycle] })).not.toThrow()
  })

  it('P2b splits the stages into one pipeline per group of issue types, each limited to its types', () => {
    const stage = (name: string, label: string, types?: string[]) => ({ name, label, prompt: `${name} {issue}`, interactive: false, ...(types ? { types } : {}) })
    const repo: Pipeline = {
      ...repoPipeline(),
      stages: [
        stage('Prepare', 'stage:prepare'),
        stage('Test', 'stage:test', ['Feature', 'Bug']),
        stage('Implement', 'stage:implement', ['Feature', 'Bug', 'Task']),
        stage('Investigate', 'stage:investigate', ['Spike']),
        stage('Final review', 'stage:final-review'),
      ],
    }
    const pipelines = collaboratorDefaultPipelines(repo)
    expect(pipelines.map((pipeline) => pipeline.name)).toEqual(['Feature / Bug', 'Task', 'Spike', 'Default'])
    const stepNames = (index: number) => pipelines[index].nodes.filter((node) => node.type === 'step').map((node) => (node as { name: string }).name)
    expect(stepNames(0)).toEqual(['Prepare', 'Test', 'Implement', 'Final review'])
    expect(stepNames(1)).toEqual(['Prepare', 'Implement', 'Final review'])
    expect(stepNames(2)).toEqual(['Prepare', 'Investigate', 'Final review'])
    const start = pipelines[2].nodes.find((node) => node.id === 'e-prepare') as unknown as { kind: string; filter: { label: string; type: string[] } }
    expect(start.kind).toBe('start')
    expect(start.filter).toEqual({ label: 'stage:prepare', type: ['Spike'] })
    expect(() => parseWorkerPipelines({ version: 1, pipelines })).not.toThrow()
  })

  it('P3 builds the default Team Manager pipelines from its settings', () => {
    const manager = config({ role: 'manager', prompts: { planner: 'Pick the best issue.' } })
    const pipelines = managerDefaultPipelines(manager, { humanReview: 'Review {issue}', needsHuman: 'Decide {issue}' })
    expect(pipelines.map((p) => p.id)).toEqual(['human-review', 'decide', 'select-batch', 'attention', 'daily-note', 'default'])
    const prompt = (id: string) => (pipelines.find((p) => p.id === id)!.nodes.find((n) => n.type === 'step') as { prompt: string }).prompt
    expect(prompt('human-review')).toBe('Review {issue}')
    expect(prompt('decide')).toBe('Decide {issue}')
    expect(pipelines.find((p) => p.id === 'decide')!.maxInstances).toBeGreaterThan(1)
    expect(() => parseWorkerPipelines({ version: 1, pipelines })).not.toThrow()
  })

  it('P4 falls back to the built-in prompts when the team has none', () => {
    const pipelines = managerDefaultPipelines(config({ role: 'manager' }), undefined)
    const decide = pipelines.find((p) => p.id === 'decide')!.nodes.find((n) => n.type === 'step') as { prompt: string }
    expect(decide.prompt).toMatch(/Waiting rules/)
  })

  it('P5 stores a worker\'s own pipelines apart from its config and prefers them to the defaults', async () => {
    await saveWorkerConfig('acme', config())
    expect((await effectiveWorkerPipelines('acme', config(), repoPipeline())).source).toBe('default')
    const custom = { version: 1, pipelines: [{ id: 'mine', name: 'Mine', enabled: true, maxInstances: 1, nodes: [{ id: 'e', type: 'event', kind: 'start', source: 'github.label' }], edges: [] }] }
    await saveWorkerPipelines('acme', custom)
    const effective = await effectiveWorkerPipelines('acme', config(), repoPipeline())
    expect(effective.source).toBe('custom')
    expect(effective.pipelines.map((p) => p.id)).toEqual(['mine'])
    expect(workerPipelinesPath('acme')).toBe(join(dir, 'cfg', 'workers', 'acme', 'pipelines.json'))
    expect(JSON.parse(readFileSync(workerPipelinesPath('acme'), 'utf8')).pipelines).toHaveLength(1)
  })

  it('P5b a stage starts with the provider, model and effort of its pipeline step, else the old per-stage settings', async () => {
    const withStages = config({ stages: { Implement: { profile: 'ollama', model: 'glm', effort: 'low' } } })
    await saveWorkerConfig('acme', withStages)
    // no own pipelines: the old setting applies, and the default pipeline shows it on the step
    expect(await stageOverrideFor('acme', withStages, 'Implement')).toEqual({ profile: 'ollama', model: 'glm', effort: 'low' })
    expect(await stageOverrideFor('acme', withStages, 'Prepare')).toEqual({ profile: 'claude', model: 'sonnet' })
    const shown = (await effectiveWorkerPipelines('acme', withStages, repoPipeline())).pipelines[0].nodes.find((n) => n.id === 's-implement') as { provider?: string; model?: string }
    expect(shown.provider).toBe('ollama')
    expect(shown.model).toBe('glm')
    // own pipelines: the step decides, the old setting is no longer consulted
    const step = { id: 's-implement', type: 'step', kind: 'implement', name: 'Implement', prompt: 'p', resume: false, model: 'opus' }
    await saveWorkerPipelines('acme', { version: 1, pipelines: [{ id: 'mine', name: 'Mine', enabled: true, maxInstances: 1, nodes: [step], edges: [] }] })
    expect(await stageOverrideFor('acme', withStages, 'Implement')).toEqual({ profile: 'claude', model: 'opus' })
  })

  it('P5c has four trigger kinds, reads the old wait as resume, and keeps a resume message and where a step starts', () => {
    const parsed = parseWorkerPipelines({
      version: 1,
      pipelines: [
        {
          id: 'p',
          name: 'P',
          nodes: [
            { id: 'a', type: 'event', kind: 'start', source: 'github.issue', filter: { type: ['Feature', 'Bug'], assignee: 'none' } },
            { id: 'b', type: 'step', kind: 'write-tests', name: 'Write tests', prompt: 'x {message}', resume: false, workIn: 'project' },
            { id: 'c', type: 'event', kind: 'wait', source: 'slack.thread-reply' },
            { id: 'd', type: 'event', kind: 'pause' },
            { id: 'e', type: 'event', kind: 'resume', source: 'slack.thread-reply', message: 'Resume: {message}' },
            { id: 'f', type: 'event', kind: 'end' },
          ],
          edges: [],
        },
      ],
    })
    const nodes = parsed.pipelines[0].nodes
    expect(nodes.map((node) => (node.type === 'event' ? node.kind : 'step'))).toEqual(['start', 'step', 'resume', 'pause', 'resume', 'end'])
    expect((nodes[1] as { workIn?: string }).workIn).toBe('project')
    expect((nodes[4] as { message?: string }).message).toBe('Resume: {message}')
    expect(() => parseWorkerPipelines({ version: 1, pipelines: [{ id: 'p', name: 'P', nodes: [{ id: 'a', type: 'event', kind: 'bogus' }], edges: [] }] })).toThrow(/start, resume, pause, end/)
  })

  it('P5d picks the pipeline of the issue type, so a step of the same name can differ per type', async () => {
    const step = (id: string, prompt: string) => ({ id, type: 'step', kind: 'prepare', name: 'Prepare', prompt, resume: false })
    const start = (id: string, types?: string[]) => ({ id, type: 'event', kind: 'start', source: 'github.label', filter: { label: 'stage:prepare', ...(types ? { type: types } : {}) } })
    const raw = {
      version: 1,
      pipelines: [
        { id: 'fb', name: 'Feature / Bug', enabled: true, maxInstances: 1, nodes: [start('e1', ['Feature', 'Bug']), { ...step('s1', 'for features'), model: 'opus' }], edges: [{ from: 'e1', to: 's1' }] },
        { id: 'sp', name: 'Spike', enabled: true, maxInstances: 1, nodes: [start('e2', ['Spike']), { ...step('s2', 'for spikes'), model: 'haiku' }], edges: [{ from: 'e2', to: 's2' }] },
        { id: 'any', name: 'Anything', enabled: true, maxInstances: 1, nodes: [start('e3'), step('s3', 'for the rest')], edges: [{ from: 'e3', to: 's3' }] },
      ],
    }
    const { pipelines } = parseWorkerPipelines(raw)
    expect(pipelineForIssue(pipelines, 'spike', 'Prepare')?.id).toBe('sp')
    expect(pipelineForIssue(pipelines, 'Bug', 'Prepare')?.id).toBe('fb')
    expect(pipelineForIssue(pipelines, 'Epic', 'Prepare')?.id).toBe('any')
    expect(pipelineForIssue(pipelines, undefined, 'Prepare')?.id).toBe('fb')
    expect(pipelineForIssue(pipelines, 'Spike', 'Nothing')).toBeUndefined()
    await saveWorkerConfig('acme', config())
    await saveWorkerPipelines('acme', raw)
    expect((await stageOverrideFor('acme', config(), 'Prepare', 'Spike')).model).toBe('haiku')
    expect((await stageOverrideFor('acme', config(), 'Prepare', 'Feature')).model).toBe('opus')
  })

  it('P5e fills a Slack resume trigger\'s message template, else says it plainly', () => {
    const values = { message: 'looks good', sender: '<@U2>', channel: 'C1', issue: 'o/r#42' }
    const withTemplate = parseWorkerPipelines({
      version: 1,
      pipelines: [{ id: 'p', name: 'P', nodes: [{ id: 'r', type: 'event', kind: 'resume', source: 'slack.thread-reply', message: 'Review feedback on {issue} from {sender}: {message}' }], edges: [] }],
    }).pipelines
    expect(resumeMessageFor(withTemplate, undefined, values)).toBe('Review feedback on o/r#42 from <@U2>: looks good')
    expect(resumeMessageFor([], undefined, values)).toBe('A teammate (<@U2>) wrote in Slack: looks good')
  })

  it('P6 does not mistake the pipelines folder for a worker config', async () => {
    const { listWorkerConfigs } = await import('../src/core/worker')
    await saveWorkerConfig('acme', config())
    await saveWorkerPipelines('acme', { version: 1, pipelines: [] })
    expect((await listWorkerConfigs()).map((worker) => worker.name)).toEqual(['acme'])
  })

  it('P7 a cloned worker gets a copy of the pipelines', async () => {
    await saveWorkerConfig('acme', config())
    const custom = { version: 1, pipelines: [{ id: 'mine', name: 'Mine', enabled: true, maxInstances: 1, nodes: [{ id: 'e', type: 'event', kind: 'start', source: 'github.label' }], edges: [] }] }
    await saveWorkerPipelines('acme', custom)
    await cloneWorker('acme', 'acme-2')
    expect(JSON.parse(readFileSync(workerPipelinesPath('acme-2'), 'utf8')).pipelines[0].id).toBe('mine')
  })

  it('P8 matches a Team Manager pipeline to what the issue is waiting for', () => {
    const pipelines = managerDefaultPipelines(config({ role: 'manager' }), undefined)
    const observe = (status: string, waitingLabel?: string) => ({
      status: { status, color: 'red', ...(waitingLabel ? { waitingLabel } : {}) } as any,
      pmWaiting: ['wait:decision'],
    })
    expect(pipelineFor(pipelines, observe('human-review'))?.pipeline.id).toBe('human-review')
    expect(pipelineFor(pipelines, observe('blocked', 'wait:decision'))?.pipeline.id).toBe('decide')
    expect(pipelineFor(pipelines, observe('blocked', 'wait:human'))).toBeUndefined()
    expect(pipelineFor(pipelines, observe('running'))).toBeUndefined()
    expect(pipelineFor(pipelines, observe('human-review'))?.step.name).toBe('Review')
  })

  it('P9 ignores a disabled pipeline and honours a custom filter', () => {
    const all = managerDefaultPipelines(config({ role: 'manager' }), undefined)
    const [review, decide] = ['human-review', 'decide'].map((id) => all.find((p) => p.id === id)!)
    const blocked = { status: { status: 'blocked', waitingLabel: 'wait:human' } as any, pmWaiting: ['wait:decision'] }
    expect(pipelineFor([{ ...review, enabled: false }], { status: { status: 'human-review' } as any, pmWaiting: [] })).toBeUndefined()
    const any = { ...decide, nodes: decide.nodes.map((node) => (node.type === 'event' ? { ...node, filter: { status: 'blocked' } } : node)) }
    expect(pipelineFor([any], blocked)?.pipeline.id).toBe('decide')
    const exact = { ...decide, nodes: decide.nodes.map((node) => (node.type === 'event' ? { ...node, filter: { status: 'blocked', waiting: 'wait:human' } } : node)) }
    expect(pipelineFor([exact], blocked)?.pipeline.id).toBe('decide')
    expect(startMatches(review.nodes[0] as any, blocked)).toBe(false)
  })

  it('P10 gives a worker a Slack persona: its own, else its display name, with a one-word handle', () => {
    expect(personaOf('acme-2', undefined)).toEqual({ name: 'acme-2', handle: 'acme-2', aliases: [] })
    expect(personaOf('acme-2', undefined, 'David - Dev')).toEqual({ name: 'David - Dev', handle: 'david-dev', aliases: [] })
    const configured = config({ persona: { name: 'TM - Paul', handle: 'paul', icon: ':brain:' } })
    expect(personaOf('acme-manager', configured, 'ignored')).toEqual({ name: 'TM - Paul', handle: 'paul', aliases: [], icon: ':brain:' })
    expect(config({ persona: { name: '', handle: '' } }).persona).toBeUndefined()
    expect(() => config({ persona: { handle: 'two words' } })).toThrow(/one word/)
    expect(() => config({ persona: { icon: 'robot' } })).toThrow(/emoji/)
    expect(config({ persona: { icon: 'https://example.com/a.png' } }).persona?.icon).toBe('https://example.com/a.png')
    expect(() => config({ persona: { nick: 'x' } as never })).toThrow(/unknown key/)
  })

  it('P11 lets a worker answer to several names, and refuses a name another worker of the project already has', async () => {
    const { assertHandlesFree } = await import('../src/core/persona')
    const david = config({ persona: { handle: 'david', aliases: ['@dan', 'dani', 'dan', 'david'] } })
    expect(david.persona?.aliases).toEqual(['dan', 'dani'])
    expect(() => config({ persona: { aliases: ['two words'] } })).toThrow(/one word/)
    expect(() => config({ persona: { aliases: Array.from({ length: 11 }, (_, index) => `n${index}`) } })).toThrow(/at most 10/)
    await saveWorkerConfig('david-worker', david)
    await expect(assertHandlesFree('mary', config({ persona: { handle: 'mary', aliases: ['dan'] } }))).rejects.toThrow(/@dan already reaches david-worker/)
    await expect(assertHandlesFree('mary', config({ persona: { handle: 'david-worker' } }))).rejects.toThrow(/already reaches/)
    await expect(assertHandlesFree('mary', config({ persona: { handle: 'mary', aliases: ['mar'] } }))).resolves.toBeUndefined()
    // another project may reuse the word, and a worker never clashes with itself
    await expect(assertHandlesFree('mary', config({ projectId: 'website', project: 'Website', persona: { handle: 'dan' } }))).resolves.toBeUndefined()
    await expect(assertHandlesFree('david-worker', david)).resolves.toBeUndefined()
  })
})
