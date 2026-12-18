import { updateJson } from './fakes/state.mjs'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadPipeline, loadUserConfig, type Pipeline, type UserConfig } from '../src/core/config'
import { GhGitHub } from '../src/core/github'
import { Journal } from '../src/core/journal'
import { Orchestrator, type OrchestratorDeps, type OrchestratorEvent } from '../src/core/orchestrator'
import { Runner } from '../src/core/runner'

export const FAKE_GH = new URL('./fakes/gh.mjs', import.meta.url).pathname
export const FAKE_CLAUDE = new URL('./fakes/claude.mjs', import.meta.url).pathname
export const FAKE_TMUX = new URL('./fakes/tmux.mjs', import.meta.url).pathname
const ACME = new URL('../examples/acme.pipeline.json', import.meta.url).pathname
/** A stand-in MCP server entry for the test world's Claude configuration. */
export const TEST_MCP_SERVER = { type: 'http', url: 'https://example.test/mcp' }

chmodSync(FAKE_GH, 0o755)
chmodSync(FAKE_CLAUDE, 0o755)
chmodSync(FAKE_TMUX, 0o755)

export interface FakeComment {
  body: string
  createdAt: string
}

export interface FakeIssue {
  title: string
  state: 'OPEN' | 'CLOSED'
  url: string
  labels: string[]
  comments: FakeComment[]
  body?: string
  updatedAt?: string
  /** Pull requests that closed this issue and are merged. */
  mergedPrs?: number[]
  /** Pull requests linked for advisor tests. */
  linkedPrs?: number[]
  /** Comments on the issue's open pull requests (fake gh `reviews(last` query). */
  prComments?: { pr: number; body: string; createdAt: string }[]
  /** Label changes as GitHub's timeline reports them, oldest first. */
  labelEvents?: { at: string; event: 'labeled' | 'unlabeled'; label: string }[]
  /** Native GitHub blockers: `"67"` (same repo) or `"owner/repo#67"`. */
  blockedBy?: string[]
  /** GitHub issue type name. */
  type?: string
  /** Logins the issue is assigned to. */
  assignees?: string[]
  /** Sub-issues as `owner/repo#n`. */
  subIssues?: string[]
}

export interface FakePullRequest {
  number: number
  title: string
  url?: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  mergeStateStatus?: 'BEHIND' | 'BLOCKED' | 'CLEAN' | 'DIRTY' | 'DRAFT' | 'HAS_HOOKS' | 'UNKNOWN' | 'UNSTABLE'
  reviewDecision?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED'
  baseRefName: string
  headRefName: string
  updatedAt: string
  mergedAt?: string
  body?: string
  diff?: string
  statusCheckRollup?: unknown[]
  closingIssuesReferences?: { number: number; repository: { name: string; owner: { login: string } } }[]
  comments?: FakeComment[]
  merged?: boolean
}

export interface FakeBoardItem {
  repo: string
  number: number
  state: string
  column: string
  scope?: string
  priority?: string
}

export interface FakeGhState {
  repo: string
  issues: Record<string, FakeIssue>
  /** Issue types the organization defines. */
  issueTypes?: string[]
  pullRequests?: Record<string, FakePullRequest>
  mergeMethods?: { merge: boolean; squash: boolean; rebase: boolean }
  variables: Record<string, string>
  board: FakeBoardItem[]
  failNext: number
  /** Optional argv prefix ("issue comment") that failNext applies to. */
  failCommand?: string
  calls: string[][]
}

export interface PermissionDenial {
  tool_name: string
  tool_use_id?: string
  tool_input?: unknown
}

export interface ScenarioStep {
  removeLabel?: string
  addLabel?: string
  comment?: string
  close?: boolean
  /** The fake session waits this long, so two sessions can be in flight at once. */
  sleep?: number
}

export interface Scenario {
  issue?: string
  /** Steps per stage name, chosen from the `-n "<repo>#<n> <Stage>"` argument. */
  stepsByStage?: Record<string, ScenarioStep[]>
  steps?: ScenarioStep[]
  result?: null | {
    subtype?: string
    isError?: boolean
    numTurns?: number
    durationMs?: number
    costUsd?: number
    usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
    modelUsage?: Record<string, Record<string, unknown>>
    permissionDenials?: PermissionDenial[]
    text?: string
  }
  exitCode?: number
  /** Result texts for successive planner invocations, when the worker uses an AI planner. */
  plannerResults?: {
    text: string
    costUsd?: number
    usage?: {
      input_tokens?: number
      output_tokens?: number
      cache_read_input_tokens?: number
      cache_creation_input_tokens?: number
    }
  }[]
  hang?: boolean
  /** Hang only runs whose `-n` name contains one of these stage names. */
  hangStages?: string[]
}

export interface ClaudeRecord {
  argv: string[]
  cwd: string
  env: Record<string, string>
  /** 'eof' when the inherited stdin was already closed (stdio: 'ignore'). */
  stdin?: string
}

export interface WorldOptions {
  /** Include the example pipeline's `wip` block (default: no wip). */
  wip?: boolean
  /** Mutate the pipeline JSON before validating it. */
  pipelinePatch?: (pipeline: any) => void
  /** Mutate the user config JSON before validating it. */
  configPatch?: (config: any) => void
  issueLabels?: string[]
  variables?: Record<string, string>
  board?: FakeBoardItem[]
  issues?: Record<string, Partial<FakeIssue>>
  pullRequests?: Record<string, FakePullRequest>
}

export interface World {
  root: string
  repoPath: string
  pipelinePath: string
  configPath: string
  journalRoot: string
  ghStatePath: string
  scenarioPath: string
  recordPath: string
  ghPath: string
  claudePath: string
  pipeline(): Pipeline
  config(): UserConfig
  readState(): FakeGhState
  writeState(mutate: (state: FakeGhState) => void): void
  setScenario(scenario: Scenario): void
  setLabels(labels: string[], number?: string): void
  addComment(body: string, createdAt?: string, number?: string): void
  setFailNext(count: number, command?: string): void
  calls(): string[][]
  writeCalls(): string[][]
  records(): ClaudeRecord[]
  cleanup(): void
}

let worldCounter = 0

export function makeWorld(options: WorldOptions = {}): World {
  const root = mkdtempSync(join(tmpdir(), `sdm-world-${worldCounter++}-`))
  const repoPath = join(root, 'repo')
  mkdirSync(repoPath, { recursive: true })
  const xdgConfig = join(root, 'xdg-config')
  const xdgData = join(root, 'xdg-data')
  // The CLI resolves the journal through $XDG_DATA_HOME, so the tests use the same path.
  const journalRoot = join(xdgData, 'softdev-manager')
  mkdirSync(xdgConfig, { recursive: true })
  mkdirSync(xdgData, { recursive: true })

  const pipelineJson = JSON.parse(readFileSync(ACME, 'utf8')) as Record<string, unknown>
  if (!options.wip) delete pipelineJson.wip
  options.pipelinePatch?.(pipelineJson)
  const pipelinePath = join(repoPath, '.softdev', 'pipeline.json')
  mkdirSync(join(repoPath, '.softdev'), { recursive: true })
  writeFileSync(pipelinePath, JSON.stringify(pipelineJson, null, 2))

  const configJson: Record<string, unknown> = {
    repos: [{ path: repoPath }],
    profiles: {
      claude: {},
      deepseek: {
        env: {
          ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
          ANTHROPIC_MODEL: 'deepseek-flash[1m]',
        },
        effort: 'medium',
      },
    },
    defaultProfile: 'claude',
    pollSeconds: 30,
    quietMinutes: 10,
    maxRunsPerStage: 3,
    claudePath: FAKE_CLAUDE,
    ghPath: FAKE_GH,
  }
  options.configPatch?.(configJson)
  const configPath = join(root, 'config.json')
  writeFileSync(configPath, JSON.stringify(configJson, null, 2))

  const ghStatePath = join(root, 'gh-state.json')
  const issues: Record<string, FakeIssue> = {
    '42': {
      title: 'Add a settings page',
      state: 'OPEN',
      url: 'https://github.com/o/r/issues/42',
      labels: options.issueLabels ?? ['agent:ready-to-test'],
      comments: [],
    },
  }
  for (const [number, patch] of Object.entries(options.issues ?? {})) {
    issues[number] = {
      title: `Issue ${number}`,
      state: 'OPEN',
      url: `https://github.com/o/r/issues/${number}`,
      labels: ['agent:ready-to-test'],
      comments: [],
      ...patch,
    }
  }
  const state: FakeGhState = {
    repo: 'o/r',
    issues,
    ...(options.pullRequests ? { pullRequests: options.pullRequests } : {}),
    variables: options.variables ?? {},
    board: options.board ?? [],
    failNext: 0,
    calls: [],
  }
  writeFileSync(ghStatePath, JSON.stringify(state, null, 2))

  const scenarioPath = join(root, 'claude-scenario.json')
  const recordPath = join(root, 'claude-record.json')
  writeFileSync(scenarioPath, JSON.stringify({ steps: [] }, null, 2))

  process.env.FAKE_GH_STATE = ghStatePath
  process.env.FAKE_CLAUDE_SCENARIO = scenarioPath
  process.env.FAKE_CLAUDE_RECORD = recordPath
  process.env.XDG_CONFIG_HOME = xdgConfig
  process.env.XDG_DATA_HOME = xdgData
  const claudeConfig = join(root, 'claude')
  mkdirSync(claudeConfig, { recursive: true })
  // The MCP servers the example pipeline and Advisors load, so tests never depend on the developer's own Claude setup.
  writeFileSync(join(claudeConfig, '.claude.json'), JSON.stringify({ mcpServers: { 'notion-local': TEST_MCP_SERVER } }))
  process.env.CLAUDE_CONFIG_DIR = claudeConfig
  // The app falls back to ~/.claude.json (and may write to it): point HOME into the test world.
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  process.env.HOME = home
  process.env.SOFTDEV_MANAGER_CONFIG = configPath
  // Never capture the developer's real login shell in tests that spawn the CLI.
  process.env.SOFTDEV_LOGIN_ENV = 'off'

  return {
    root,
    repoPath,
    pipelinePath,
    configPath,
    journalRoot,
    ghStatePath,
    scenarioPath,
    recordPath,
    ghPath: FAKE_GH,
    claudePath: FAKE_CLAUDE,
    pipeline: () => loadPipeline(pipelinePath),
    config: () => loadUserConfig(configPath),
    readState: () => JSON.parse(readFileSync(ghStatePath, 'utf8')) as FakeGhState,
    writeState: (mutate) => {
      updateJson(ghStatePath, (current: FakeGhState) => mutate(current))
    },
    setScenario: (scenario) => writeFileSync(scenarioPath, JSON.stringify(scenario, null, 2)),
    setLabels: (labels, number = '42') => {
      updateJson(ghStatePath, (current: FakeGhState) => {
        current.issues[number].labels = [...labels]
      })
    },
    addComment: (body, createdAt = new Date().toISOString(), number = '42') => {
      updateJson(ghStatePath, (current: FakeGhState) => {
        current.issues[number].comments.push({ body, createdAt })
      })
    },
    setFailNext: (count, command) => {
      updateJson(ghStatePath, (current: FakeGhState) => {
        current.failNext = count
        current.failCommand = command
      })
    },
    calls: () => readCalls(ghStatePath),
    writeCalls: () =>
      readCalls(ghStatePath).filter(
        (argv) =>
          (argv[0] === 'issue' && (argv[1] === 'comment' || argv[1] === 'edit')) ||
          (argv[0] === 'pr' && (argv[1] === 'comment' || argv[1] === 'merge')),
      ),
    records: () => (existsSync(recordPath) ? (JSON.parse(readFileSync(recordPath, 'utf8')) as ClaudeRecord[]) : []),
    cleanup: () => {
      try {
        rmSync(root, { recursive: true, force: true })
      } catch {
        // a child process of a stopped run may still be writing into it
      }
    },
  }
}

function readCalls(statePath: string): string[][] {
  const callsPath = `${statePath}.calls.jsonl`
  if (!existsSync(callsPath)) return []
  return readFileSync(callsPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as string[])
}

/** Poll a predicate until it is true (tests use tiny intervals; no long sleeps). */
export async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 20000): Promise<void> {
  const started = Date.now()
  for (;;) {
    if (await predicate()) return
    if (Date.now() - started > timeoutMs) throw new Error('waitUntil: timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

export interface TestOrchestrator {
  orchestrator: Orchestrator
  journal: Journal
  runner: Runner
  github: GhGitHub
  config: UserConfig
  pipeline: Pipeline
  events: OrchestratorEvent[]
  statuses(): string[]
}

/** Builds an orchestrator over a world, with tiny intervals and a real journal and runner. */
export function makeOrchestrator(
  world: World,
  options: {
    pollMs?: number
    livenessMs?: number
    archivePollMs?: number
    clock?: () => Date
    preCheck?: OrchestratorDeps['preCheck']
    dependencies?: OrchestratorDeps['dependencies']
    repoPath?: string
    pipeline?: Pipeline
    config?: UserConfig
    slack?: OrchestratorDeps['slack']
    nextWorkIntervalMs?: number
    reviewWakeIntervalMs?: number
    signalsIntervalMs?: number
    decisionFetch?: typeof fetch
    slackApi?: OrchestratorDeps['slackApi']
    networkUp?: OrchestratorDeps['networkUp']
  } = {},
): TestOrchestrator {
  const journal = new Journal(world.journalRoot)
  const config = options.config ?? world.config()
  // Pin this orchestrator to its own world, so a late call from a previous
  // test can never touch another world's fake state.
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    FAKE_GH_STATE: world.ghStatePath,
    FAKE_CLAUDE_SCENARIO: world.scenarioPath,
    FAKE_CLAUDE_RECORD: world.recordPath,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? '',
    XDG_DATA_HOME: process.env.XDG_DATA_HOME ?? '',
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? '',
  }
  const runner = new Runner({ claudePath: world.claudePath, tmuxPath: FAKE_TMUX, journal, baseEnv: env, clock: options.clock })
  const github = new GhGitHub(world.ghPath, env)
  const pipeline = options.pipeline ?? world.pipeline()
  const [owner, name] = world.readState().repo.split('/')
  const events: OrchestratorEvent[] = []
  const orchestrator = new Orchestrator({
    repos: [{ owner, name, path: options.repoPath ?? world.repoPath, pipeline }],
    github,
    journal,
    runner,
    config,
    pollMs: options.pollMs ?? 5,
    livenessMs: options.livenessMs ?? 5,
    archivePollMs: options.archivePollMs,
    clock: options.clock,
    preCheck: options.preCheck,
    dependencies: options.dependencies,
    slack: options.slack,
    nextWorkIntervalMs: options.nextWorkIntervalMs ?? 0,
    waitingListIntervalMs: 0,
    reviewWakeIntervalMs: options.reviewWakeIntervalMs ?? 0,
    signalsIntervalMs: options.signalsIntervalMs ?? 0,
    qualityIntervalMs: 0,
    limitsIntervalMs: 0,
    pullCommentsEveryMs: 0,
    ...(options.decisionFetch ? { decisionFetch: options.decisionFetch } : {}),
    ...(options.slackApi ? { slackApi: options.slackApi } : {}),
    ...(options.networkUp ? { networkUp: options.networkUp } : {}),
    onEvent: (event) => {
      events.push(event)
    },
  })
  return {
    orchestrator,
    journal,
    runner,
    github,
    config,
    pipeline,
    events,
    statuses: () =>
      events.filter((event) => event.type === 'status').map((event) => {
        const status = (event as { status: { status: string; stage?: string } }).status
        return `${status.status}${status.stage ? `:${status.stage}` : ''}`
      }),
  }
}
