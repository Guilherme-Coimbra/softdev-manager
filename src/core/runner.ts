import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readdir, readFile } from 'node:fs/promises'
import { agyArgv, agyConversationId, agyModelId, ensureAgyMcp, parseAgyResult } from './agy'
import { trustAgyFolder } from './limits'
import { collaboratorStepFor, holderNameFor, teamLaunchFor } from './teamLaunch'
import { readSlackBotToken } from './slackConfig'

/** The name of the Slack tool softdev ships; a pipeline step lists it in `mcp` to load it. */
export const BUILTIN_SLACK_MCP = 'softdev-slack'
export const BUILTIN_MEETING_MCP = 'softdev-meeting'
import { activeAccount, buildEnv, launchScope, loadEnvFile, modelFor, renderPrompt, withActiveAccount, type Pipeline, type Profile, type Stage } from './config'
import type { IssueRef, Journal } from './journal'
import { loginEnvironment, mergeLoginEnv, resolveExecutable } from './loginEnv'
import type { ModelUsage, PermissionDenial, PmTriggerInfo, RunMeta, RunResult, TokenUsage } from './status'

export interface Command {
  argv: string[]
  env: Record<string, string>
  cwd: string
  /** Another executable than Claude Code (an agy profile). */
  executable?: string
  /** Append the session's output here (agy writes its stream to stdout). */
  stdoutFile?: string
}

function shellQuote(word: string): string {
  return /^[A-Za-z0-9_\/.:=@-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`
}

export interface RunnerDeps {
  claudePath: string
  /** tmux executable used for standalone interactive sessions (default: `tmux`). */
  tmuxPath?: string
  journal: Journal
  baseEnv?: Record<string, string | undefined>
  /**
   * `true` captures the login shell environment before the first session starts;
   * an object injects one (used by tests). Default off.
   */
  loginEnv?: boolean | Record<string, string>
  clock?: () => Date
  /** Start interactive and generic sessions with Remote Control (first-party login only). */
  remoteControl?: boolean
  /** Add the app's MCP servers to agy's global config before an agy session (the real app; never in tests). */
  ensureAgyMcp?: boolean
}

export interface HeadlessRunRequest {
  ref: IssueRef
  repoPath: string
  pipeline: Pipeline
  stage: Stage
  profileName?: string
  profile?: Profile
  model?: string
  effort?: string
  /** Continue this earlier run's session instead of starting a fresh one. */
  resume?: { runId: string; sessionId: string }
  /** With a resume: what someone wrote to the session (a Slack message), given to it as the reason to continue. */
  message?: string
}

export type InteractiveRequest = HeadlessRunRequest

export interface GenericRequest {
  cwd: string
  name: string
  profile?: Profile
  profileName?: string
  model?: string
  effort?: string
  permissionMode?: string
  /** Factory project this session belongs to. */
  project?: string
  /** Team whose Team Manager started this session. */
  team?: string
  /** What this session loads, instead of the project manager's (a Team Manager's own limits). */
  /** `worker`: the worker the session speaks for, so the built-in Slack tool signs as it. */
  launch?: {
    mcp?: string[]
    disablePlugins?: string[]
    worker?: string
    meeting?: { id: string; participant: string }
    /** Outside the company (an Advisor): no built-in tools, no Slack, no MCP server but the meeting's. */
    isolated?: boolean
    /** With `isolated`: the web tools only (WebSearch, WebFetch). */
    web?: boolean
    notion?: boolean
    /** A look (`looks.ts`): its Slack tool reads and hands over instead of posting, and it gets no meeting tool. */
    look?: string
    /** A try-out (Settings → Try): a person types in it; agy runs interactive, not one print-mode turn. */
    trial?: boolean
  }
  /** Initial instruction passed to the interactive session. */
  prompt?: string
  /** Continue this earlier generic session. */
  resume?: { runId: string; sessionId: string; message?: string }
  /** The issue state that caused the owner to auto-start this PM. */
  pmTrigger?: PmTriggerInfo
}

/**
 * Full auto means unattended. Claude Code's bypassPermissions allows the tools,
 * but an interactive session can still stop on AskUserQuestion or a plain-text
 * confirmation request. This prompt makes the expectation explicit and the
 * command also disables AskUserQuestion.
 */
export const FULL_AUTO_SYSTEM_PROMPT = [
  'You are running unattended: nobody watches this terminal. Never ask for confirmation, offer choices or wait for a reply here; decide and act within your role.',
  'Who may do what (merge, close, label, decide) is in the rules of the repository you work in, not here. When you need something you cannot do or decide, take the waiting path those rules describe.',
  'Finish when your task is done; do not poll or wait for other sessions. Report what you did and any blocker in your last message.',
].join(' ')

interface ResultLine {
  subtype?: string
  is_error?: boolean
  num_turns?: number
  duration_ms?: number
  total_cost_usd?: number
  usage?: Record<string, unknown>
  modelUsage?: Record<string, Record<string, unknown>>
  permission_denials?: { tool_name?: string; tool_input?: unknown }[]
  result?: unknown
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function tokenUsage(raw: Record<string, unknown> | undefined): TokenUsage | undefined {
  if (!raw) return undefined
  const usage = {
    inputTokens: count(raw.input_tokens ?? raw.inputTokens),
    outputTokens: count(raw.output_tokens ?? raw.outputTokens),
    cacheReadTokens: count(raw.cache_read_input_tokens ?? raw.cacheReadInputTokens),
    cacheCreationTokens: count(raw.cache_creation_input_tokens ?? raw.cacheCreationInputTokens),
  }
  return Object.values(usage).some((value) => value > 0) ? usage : undefined
}

function modelUsages(raw: Record<string, Record<string, unknown>> | undefined): Record<string, ModelUsage> | undefined {
  if (!raw) return undefined
  const out: Record<string, ModelUsage> = {}
  for (const [model, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== 'object') continue
    const usage = tokenUsage(entry) ?? {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    }
    out[model] = {
      ...usage,
      costUsd: count(entry.costUSD ?? entry.cost_usd ?? entry.costUsd),
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export interface ParsedResult {
  result?: RunResult
  permissionDenials?: PermissionDenial[]
}

/** The last `result` line of a stream, if there is one (§7.2 step 5). */
export function parseResultLine(stream: string): ParsedResult {
  let last: ResultLine | undefined
  for (const raw of stream.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '') continue
    try {
      const parsed = JSON.parse(line) as { type?: string } & ResultLine
      if (parsed?.type === 'result') last = parsed
    } catch {
      // unknown or partial line: ignored
    }
  }
  if (!last) return {}
  const denials = (last.permission_denials ?? []).map((denial) => ({
    tool: String(denial.tool_name ?? ''),
    input: JSON.stringify(denial.tool_input ?? {}).slice(0, 500),
  }))
  const usage = tokenUsage(last.usage)
  const models = modelUsages(last.modelUsage)
  return {
    result: {
      subtype: String(last.subtype ?? 'unknown'),
      isError: last.is_error === true,
      numTurns: Number(last.num_turns ?? 0),
      durationMs: Number(last.duration_ms ?? 0),
      costUsd: Number(last.total_cost_usd ?? 0),
      ...(usage ? { usage } : {}),
      ...(models ? { modelUsage: models } : {}),
      ...(typeof last.result === 'string' && last.result !== '' ? { text: last.result.slice(0, 300) } : {}),
    },
    permissionDenials: denials,
  }
}

/**
 * Finds a running Claude session by its session id. A detached session normally
 * records its pid; when the pid is absent or invalid, scan /proc for the id.
 * The session id is the reliable link between the journal and the live process.
 */
export async function findSessionPid(sessionId: string): Promise<number | undefined> {
  if (!sessionId) return undefined
  try {
    for (const entry of await readdir('/proc')) {
      if (!/^\d+$/.test(entry)) continue
      try {
        const cmdline = await readFile(`/proc/${entry}/cmdline`, 'utf8')
        if (cmdline.includes(sessionId)) return Number(entry)
      } catch {
        // The process disappeared or is not readable.
      }
    }
  } catch {
    // No /proc (not Linux): the pid fallback below is the only check.
  }
  return undefined
}

/** Spawns headless sessions, checks liveness, builds interactive commands (§7.2, §7.3). */
/** True while the recorded pid exists and its cmdline still contains the session id. */
function accountMeta(profile: Profile | undefined): { account?: string } {
  const account = activeAccount(profile)
  return account === undefined ? {} : { account }
}

export async function runProcessAlive(meta: Pick<RunMeta, 'pid' | 'sessionId'>): Promise<boolean> {
  if (meta.pid === undefined || meta.pid <= 0) {
    return (await findSessionPid(meta.sessionId)) !== undefined
  }
  try {
    process.kill(meta.pid, 0)
  } catch {
    return false
  }
  try {
    const stat = await readFile(`/proc/${meta.pid}/stat`, 'utf8')
    const state = stat.slice(stat.lastIndexOf(')') + 2).charAt(0)
    if (state === 'Z') return false
  } catch {
    // no /proc: trust the pid
  }
  try {
    const cmdline = await readFile(`/proc/${meta.pid}/cmdline`, 'utf8')
    return cmdline.length === 0 || cmdline.includes(meta.sessionId)
  } catch {
    return true
  }
}

export class Runner {
  /** Exit code of each session this process spawned, known once Node reports the exit. */
  private readonly exits = new Map<string, Promise<number | null>>()
  private readonly baseEnv: Record<string, string | undefined>
  private readonly loginEnv?: boolean | Record<string, string>
  private loginBase?: Record<string, string | undefined>
  private readonly clock: () => Date

  constructor(private readonly deps: RunnerDeps) {
    this.baseEnv = deps.baseEnv ?? process.env
    this.loginEnv = deps.loginEnv
    this.clock = deps.clock ?? (() => new Date())
  }

  newSessionId(): string {
    return randomUUID()
  }

  /**
   * The login environment is resolved lazily so CLI commands that never start a
   * session do not pay for a login shell.
   */
  private sessionBase(): Record<string, string | undefined> {
    if (!this.loginBase) {
      const login =
        this.loginEnv === true
          ? loginEnvironment()
          : this.loginEnv && typeof this.loginEnv === 'object'
            ? this.loginEnv
            : {}
      this.loginBase = mergeLoginEnv(this.baseEnv, login)
    }
    return this.loginBase
  }

  sessionEnv(profile: Profile | undefined): Record<string, string> {
    const envFileValues = profile?.envFile ? loadEnvFile(profile.envFile) : {}
    // A worker's rules are the company's (its repositories and records), never the memory a person's own Claude Code
    // keeps for the same folder: that memory holds their private notes, so sessions start without it.
    const env: Record<string, string> = { ...buildEnv(withActiveAccount(profile), this.sessionBase(), envFileValues), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
    // A native build uses every core by default: four at once keeps a session's build small.
    if (!env.CARGO_BUILD_JOBS) env.CARGO_BUILD_JOBS = '4'
    return env
  }

  private promptFor(request: HeadlessRunRequest): string {
    const step = collaboratorStepFor(this.deps.journal.root, request.ref, request.stage.name)
    const prompt = renderPrompt(step?.prompt ?? request.stage.prompt, {
      owner: request.ref.owner,
      repo: request.ref.repo,
      number: request.ref.number,
      stage: request.stage.name,
    })
    const team = teamLaunchFor(this.deps.journal.root, request.ref)
    // The brief comes first whatever the prompt is: a Contributor's own step replaces the stage's prompt, not who runs it.
    return [request.stage.brief?.trim(), team?.prompt?.trim(), prompt].filter(Boolean).join('\n\n')
  }

  private resumePromptFor(request: HeadlessRunRequest): string {
    if (request.message) {
      return (
        `Continue the ${request.stage.name} stage of ${request.ref.repo}#${request.ref.number}. ` +
        `${request.message}\n\nFirst read the issue's current labels and comments, and the state of its branch, then act on it and hand off as the stage instructions say.`
      )
    }
    return (
      `This session was interrupted. Continue the ${request.stage.name} stage of ` +
      `${request.ref.repo}#${request.ref.number} from where it stopped. First read the issue's current labels ` +
      `and comments, and the state of its branch, then finish the stage and hand off as its instructions say.`
    )
  }

  private runName(ref: IssueRef, stage: Stage): string {
    return `${ref.repo}#${ref.number} ${stage.name}`
  }

  private headlessArgv(request: HeadlessRunRequest, sessionId: string, prompt: string): string[] {
    const argv = [
      '-p',
      prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      request.resume ? '--resume' : '--session-id',
      sessionId,
      '--permission-mode',
      collaboratorStepFor(this.deps.journal.root, request.ref, request.stage.name)?.permissionMode ?? request.pipeline.permissionMode,
      '--permission-prompts',
      'none',
      '-n',
      this.runName(request.ref, request.stage),
    ]
    if (request.model !== undefined) argv.push('--model', modelFor(request.profile, request.model))
    if (request.effort !== undefined) argv.push('--effort', request.effort)
    argv.push(...this.launchArgs(request))
    return argv
  }

  /**
   * Keeps a stage from loading what it never uses (every MCP tool and plugin skill is
   * sent to the model on each turn). Nothing is added unless the pipeline asks for it.
   */
  private launchArgs(request: HeadlessRunRequest): string[] {
    const scope = launchScope(request.pipeline, request.stage)
    // The team of the collaborator holding the issue narrows what its sessions load.
    const team = teamLaunchFor(this.deps.journal.root, request.ref)
    // The collaborator's own pipeline step is the most specific: it replaces the team's and the stage's choice.
    const step = collaboratorStepFor(this.deps.journal.root, request.ref, request.stage.name)
    const mcp = step?.mcp ?? team?.mcp ?? scope.mcp
    return this.scopeArgs(
      {
        ...(mcp !== undefined ? { mcp } : {}),
        disablePlugins: step?.disablePlugins ?? [...new Set([...scope.disablePlugins, ...(team?.disablePlugins ?? [])])],
      },
      this.sessionEnv(request.profile),
      request.stage.name,
      holderNameFor(this.deps.journal.root, request.ref),
    )
  }

  /**
   * The built-in Slack tool (`softdev slack-mcp`) for a session that speaks for a worker, once the bot token is
   * saved. A session that picks its MCP servers loads it only when `softdev-slack` is among them; the default
   * (everything configured) gets it added.
   */
  private slackServer(_scope: { mcp?: string[] }, worker: string | undefined, look?: string): Record<string, unknown> | undefined {
    // How workers talk (the company's rules): always there for a worker's session, whatever else its step loads.
    if (!worker || !readSlackBotToken()) return undefined
    const pass: Record<string, string> = {}
    for (const key of ['HOME', 'PATH', 'SOFTDEV_MANAGER_CONFIG', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) {
      const value = process.env[key]
      if (value) pass[key] = value
    }
    return { command: process.execPath, args: [process.argv[1] ?? 'softdev', 'slack-mcp'], env: { ...pass, SOFTDEV_WORKER: worker, ...(look ? { SOFTDEV_LOOK: look } : {}) } }
  }

  /** The built-in meeting tool (`softdev meeting-mcp`) for a session that takes part in a meeting. */
  private meetingServer(meeting: { id: string; participant: string } | { worker: string }): Record<string, unknown> {
    const pass: Record<string, string> = {}
    for (const key of ['HOME', 'PATH', 'SOFTDEV_MANAGER_CONFIG', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) {
      const value = process.env[key]
      if (value) pass[key] = value
    }
    return { command: process.execPath, args: [process.argv[1] ?? 'softdev', 'meeting-mcp'], env: { ...pass, ...('worker' in meeting ? { SOFTDEV_WORKER: meeting.worker } : { SOFTDEV_MEETING: meeting.id, SOFTDEV_PARTICIPANT: meeting.participant }), SOFTDEV_MEETING_ROOT: this.deps.journal.root } }
  }

  private scopeArgs(scope: { mcp?: string[]; disablePlugins: string[] }, env: Record<string, string>, what: string, worker?: string, meeting?: { id: string; participant: string } | { worker: string }, look?: string): string[] {
    const args: string[] = []
    const dir = join(this.deps.journal.root, 'launch')
    const names = scope.mcp?.filter((name) => name !== BUILTIN_SLACK_MCP && name !== BUILTIN_MEETING_MCP)
    const slack = this.slackServer(scope, worker, look)
    const room = meeting ? this.meetingServer(meeting) : undefined
    if (scope.mcp !== undefined) args.push('--strict-mcp-config')
    if ((names && names.length > 0) || slack || room) {
      const servers = names && names.length > 0 ? readMcpServers(env, names, what) : {}
      mkdirSync(dir, { recursive: true })
      const label = [...(names ?? []), ...(slack ? [`softdev-slack-${worker}${look ? `-look-${look}` : ''}`] : []), ...(meeting ? ['worker' in meeting ? `meetings-${meeting.worker}` : `meeting-${meeting.id}-${meeting.participant}`] : [])].join('+').replace(/[^A-Za-z0-9._+-]/g, '_')
      const file = join(dir, `mcp-${label || 'none'}.json`)
      writeFileSync(file, JSON.stringify({ mcpServers: { ...servers, ...(slack ? { [BUILTIN_SLACK_MCP]: slack } : {}), ...(room ? { [BUILTIN_MEETING_MCP]: room } : {}) } }), { mode: 0o600 })
      args.push('--mcp-config', file)
    }
    if (scope.disablePlugins.length > 0) {
      const enabled = readEnabledPlugins(env.CLAUDE_CONFIG_DIR)
      const off: Record<string, false> = {}
      for (const name of scope.disablePlugins) {
        const ids = name.includes('@') ? [name] : enabled.filter((id) => id.startsWith(`${name}@`))
        for (const id of ids.length > 0 ? ids : [name]) off[id] = false
      }
      mkdirSync(dir, { recursive: true })
      const file = join(dir, `plugins-off-${Object.keys(off).join('+').replace(/[^A-Za-z0-9._+@-]/g, '_')}.json`)
      writeFileSync(file, JSON.stringify({ enabledPlugins: off }), { mode: 0o600 })
      args.push('--settings', file)
    }
    return args
  }

  /**
   * Creates the run directory and `meta.json`, spawns the session detached with
   * stdin ignored, and writes its pid. An unresolved `${VAR}` throws before
   * anything is created.
   */
  async startHeadless(request: HeadlessRunRequest): Promise<RunMeta> {
    const env = this.sessionEnv(request.profile)
    const sessionId = request.resume?.sessionId ?? this.newSessionId()
    const prompt = request.resume ? this.resumePromptFor(request) : this.promptFor(request)
    const agy = request.profile?.harness === 'agy'
    const conversation = agy && request.resume ? (await this.deps.journal.readRun(request.ref, request.resume.runId).catch(() => undefined))?.conversationId : undefined
    const runDir = dirname(this.deps.journal.issuePath(request.ref.owner, request.ref.repo, request.ref.number))
    if (agy) mkdirSync(runDir, { recursive: true })
    const argv = agy
      ? agyArgv({ prompt, ...(request.model ? { model: request.model } : {}), ...(request.effort ? { effort: request.effort } : {}), ...(conversation ? { conversation } : {}), logFile: join(runDir, `agy-${sessionId}.log`) })
      : this.headlessArgv(request, sessionId, prompt)
    if (agy) {
      this.agyReady()
      const holder = holderNameFor(this.deps.journal.root, request.ref)
      if (holder) env.SOFTDEV_WORKER = holder
    }

    const meta = await this.deps.journal.createRun(request.ref, {
      kind: 'headless',
      stage: request.stage.name,
      label: request.stage.label,
      sessionId,
      profile: request.profileName,
      ...accountMeta(request.profile),
      model: request.model,
      effort: request.effort,
      cwd: request.repoPath,
      prompt,
      name: this.runName(request.ref, request.stage),
      startedAt: this.clock().toISOString(),
      ...(request.resume ? { resumeOf: request.resume.runId } : {}),
      ...(agy ? { harness: 'agy' as const, ...(conversation ? { conversationId: conversation } : {}) } : {}),
      ...(holderNameFor(this.deps.journal.root, request.ref) ? { worker: holderNameFor(this.deps.journal.root, request.ref) } : {}),
    })

    const streamPath = this.deps.journal.streamPath(
      request.ref.owner,
      request.ref.repo,
      request.ref.number,
      meta.runId,
    )
    const stderrPath = this.deps.journal.stderrPath(
      request.ref.owner,
      request.ref.repo,
      request.ref.number,
      meta.runId,
    )
    const outFd = openSync(streamPath, 'a')
    const errFd = openSync(stderrPath, 'a')
    const claude = agy ? resolveExecutable(request.profile?.command ?? 'agy', env) : resolveExecutable(this.deps.claudePath, env)
    let child
    try {
      child = spawn(claude, argv, {
        cwd: request.repoPath,
        env,
        detached: true,
        stdio: ['ignore', outFd, errFd],
      })
    } finally {
      closeSync(outFd)
      closeSync(errFd)
    }
    this.exits.set(
      meta.runId,
      new Promise((resolve) => {
        child.once('exit', (code) => resolve(code))
        child.once('error', () => resolve(null))
      }),
    )
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
    } catch (err) {
      this.exits.delete(meta.runId)
      await this.deps.journal.updateRun(request.ref, meta.runId, { endedAt: this.clock().toISOString() })
      throw new Error(`cannot run ${claude}: ${(err as Error).message}`)
    }
    child.unref()

    const withPid = await this.deps.journal.updateRun(request.ref, meta.runId, { pid: child.pid })
    return withPid
  }

  private agyMcpChecked = false

  /** The app's Slack and meeting tools in agy's global MCP config (once per process; `agy.ts`). */
  private agyReady(): void {
    if (this.agyMcpChecked || !this.deps.ensureAgyMcp || !process.argv[1]) return
    this.agyMcpChecked = true
    try {
      ensureAgyMcp(process.execPath, process.argv[1])
    } catch {
      // agy then runs without the app's tools; the session says so if it needs them.
    }
  }

  /** Alive while its pid exists and (on systems with /proc) its cmdline has the session id. */
  async isAlive(meta: RunMeta): Promise<boolean> {
    return runProcessAlive(meta)
  }

  async stop(meta: RunMeta, ref: IssueRef): Promise<RunMeta> {
    const updated = await this.deps.journal.updateRun(ref, meta.runId, { stoppedByUser: true })
    if (meta.pid !== undefined) {
      try {
        process.kill(meta.pid, 'SIGTERM')
      } catch {
        // already gone
      }
    }
    return updated
  }

  /** Fills `endedAt`, `exitCode`, `result` and `permissionDenials` after the process ended. */
  async finish(meta: RunMeta, ref: IssueRef): Promise<RunMeta> {
    const stream = await this.deps.journal.readStream(ref, meta.runId)
    const agyResult = meta.harness === 'agy' ? parseAgyResult(stream) : undefined
    const parsed = meta.harness === 'agy' ? (agyResult ? { result: agyResult } : {}) : parseResultLine(stream)
    const patch: Partial<RunMeta> = { endedAt: this.clock().toISOString() }
    if (meta.harness === 'agy') {
      const conversation = agyConversationId(stream)
      if (conversation) patch.conversationId = conversation
    }
    // The process is known to be gone, so the exit event is at most a moment away.
    const exitCode = await Promise.race([
      this.exits.get(meta.runId) ?? Promise.resolve(null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
    ])
    if (exitCode !== null) patch.exitCode = exitCode
    if (parsed.result) patch.result = parsed.result
    if (parsed.permissionDenials && parsed.permissionDenials.length > 0) patch.permissionDenials = parsed.permissionDenials
    this.exits.delete(meta.runId)
    return this.deps.journal.updateRun(ref, meta.runId, patch)
  }

  /** Creates the interactive run's journal entry and the command for its terminal. */
  async startInteractive(request: InteractiveRequest): Promise<{ meta: RunMeta; command: Command }> {
    const sessionId = request.resume?.sessionId ?? this.newSessionId()
    const command = this.interactiveCommand(sessionId, request)
    const meta = await this.deps.journal.createRun(request.ref, {
      kind: 'interactive',
      stage: request.stage.name,
      label: request.stage.label,
      sessionId,
      profile: request.profileName,
      ...accountMeta(request.profile),
      model: request.model,
      effort: request.effort,
      cwd: request.repoPath,
      prompt: request.resume ? undefined : this.promptFor(request),
      ...(request.resume ? { resumeOf: request.resume.runId } : {}),
      name: this.runName(request.ref, request.stage),
      startedAt: this.clock().toISOString(),
    })
    return { meta, command }
  }

  /** Starts an interactive session in its own detached tmux server, so the pane inherits exactly `command.env`. */
  async startDetachedInteractive(request: InteractiveRequest): Promise<{ meta: RunMeta; command: Command }> {
    const { meta, command } = await this.startInteractive(request)
    try {
      const pid = await this.tmuxPid(meta.sessionId, command)
      return { meta: await this.deps.journal.updateRun(request.ref, meta.runId, { pid }), command }
    } catch (err) {
      await this.deps.journal.updateRun(request.ref, meta.runId, { endedAt: this.clock().toISOString() })
      throw err
    }
  }

  private tmuxPid(sessionId: string, command: Command): Promise<number> {
    const tmux = resolveExecutable(this.deps.tmuxPath ?? 'tmux', command.env)
    const claude = command.executable ?? resolveExecutable(this.deps.claudePath, command.env)
    const shell = `exec ${[claude, ...command.argv].map(shellQuote).join(' ')}${command.stdoutFile ? ` >> ${shellQuote(command.stdoutFile)}` : ''}`
    return new Promise((resolve, reject) => {
      execFile(
        tmux,
        ['-L', `softdev-manager-${sessionId}`, 'new-session', '-d', '-P', '-F', '#{pane_pid}', '-s', 'softdev', '-c', command.cwd, shell],
        { env: command.env },
        (err, stdout, stderr) => {
          const pid = Number(stdout.trim())
          if (err || !Number.isInteger(pid) || pid <= 0) {
            reject(new Error(`cannot run ${tmux}: ${err?.message || stderr.trim() || 'tmux returned no pane pid'}`))
            return
          }
          resolve(pid)
        },
      )
    })
  }

  /** Creates a generic session's journal entry and the command for its terminal. */
  async startGeneric(request: GenericRequest): Promise<{ meta: RunMeta; command: Command }> {
    if (request.profile?.harness === 'agy') return this.startAgyGeneric(request)
    const sessionId = request.resume?.sessionId ?? this.newSessionId()
    const command = this.genericCommand(sessionId, request, request.resume)
    const meta = await this.deps.journal.createGenericRun({
      kind: 'generic',
      sessionId,
      profile: request.profileName,
      ...accountMeta(request.profile),
      ...(request.model ? { model: request.model } : {}),
      ...(request.effort ? { effort: request.effort } : {}),
      ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}),
      ...(request.resume ? { resumeOf: request.resume.runId } : {}),
      cwd: request.cwd,
      name: request.name,
      ...(request.project ? { project: request.project } : {}),
      ...(request.team ? { team: request.team } : {}),
      ...(request.prompt ? { prompt: request.prompt } : {}),
      ...(request.pmTrigger ? { pmTrigger: request.pmTrigger } : {}),
      ...(request.launch ? { launch: request.launch } : {}),
      startedAt: this.clock().toISOString(),
    })
    return { meta, command }
  }

  /**
   * A worker session on agy (`agy.ts`): one turn in print mode, in tmux, its stream appended to the run's folder.
   * A resumed one continues the conversation with the message as its prompt. Each run gets its own session id (agy has
   * none to give), which its log file carries, so the process can be found.
   */
  private async startAgyGeneric(request: GenericRequest): Promise<{ meta: RunMeta; command: Command }> {
    // An Advisor on agy: it works in its own folder (outside the project), reads the shared/personal AGENTS.md and
    // docs there, and has the app's meeting and Notion MCP servers; no worker identity, so no Slack.
    const sessionId = this.newSessionId()
    const env = this.sessionEnv(request.profile)
    const previous = request.resume ? await this.deps.journal.readGenericRun(request.resume.runId).catch(() => undefined) : undefined
    const conversation = previous ? (previous.conversationId ?? agyConversationId(readFileSync(this.agyStreamPath(previous.runId), 'utf8'))) : undefined
    const prompt = request.resume ? (request.resume.message ?? 'Carry on from where you stopped: read the current state first, then finish your task.') : (request.prompt ?? '')
    const meta = await this.deps.journal.createGenericRun({
      kind: 'generic',
      sessionId,
      profile: request.profileName,
      ...accountMeta(request.profile),
      ...(request.model ? { model: request.model } : {}),
      ...(request.effort ? { effort: request.effort } : {}),
      ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}),
      ...(request.resume ? { resumeOf: request.resume.runId } : {}),
      cwd: request.cwd,
      name: request.name,
      ...(request.project ? { project: request.project } : {}),
      ...(request.team ? { team: request.team } : {}),
      ...(request.prompt ? { prompt: request.prompt } : {}),
      ...(request.pmTrigger ? { pmTrigger: request.pmTrigger } : {}),
      ...(request.launch ? { launch: request.launch } : {}),
      harness: 'agy',
      ...(conversation ? { conversationId: conversation } : {}),
      startedAt: this.clock().toISOString(),
    })
    this.agyReady()
    // The app's MCP servers are agy's global ones; they learn whom they serve from the session's environment.
    const launch = request.launch
    if (launch?.worker) env.SOFTDEV_WORKER = launch.worker
    if (launch?.look) env.SOFTDEV_LOOK = launch.look
    if (launch?.meeting) {
      env.SOFTDEV_MEETING = launch.meeting.id
      env.SOFTDEV_PARTICIPANT = launch.meeting.participant
      env.SOFTDEV_MEETING_ROOT = this.deps.journal.root
      if (launch.isolated) delete env.SOFTDEV_WORKER
    }
    mkdirSync(this.deps.journal.genericDir(meta.runId), { recursive: true })
    if (launch?.trial) {
      // A person types in it: agy itself, interactive, in the app's trusted empty folder.
      mkdirSync(request.cwd, { recursive: true })
      trustAgyFolder(request.cwd)
      return {
        meta,
        command: {
          executable: resolveExecutable(request.profile?.command ?? 'agy', env),
          argv: [...(request.model ? ['--model', agyModelId(request.model, request.effort)] : []), '--log-file', join(this.deps.journal.genericDir(meta.runId), `agy-${sessionId}.log`)],
          cwd: request.cwd,
          env,
        },
      }
    }
    const command: Command = {
      executable: resolveExecutable(request.profile?.command ?? 'agy', env),
      argv: agyArgv({ prompt, ...(request.model ? { model: request.model } : {}), ...(request.effort ? { effort: request.effort } : {}), ...(conversation ? { conversation } : {}), logFile: join(this.deps.journal.genericDir(meta.runId), `agy-${sessionId}.log`) }),
      cwd: request.cwd,
      env,
      stdoutFile: this.agyStreamPath(meta.runId),
    }
    return { meta, command }
  }

  /** Where an agy worker session's stream is kept. */
  agyStreamPath(runId: string): string {
    return join(this.deps.journal.genericDir(runId), 'stream.jsonl')
  }

  /** Stops the detached tmux server of a generic/interactive session. */
  async stopDetachedSession(sessionId: string): Promise<void> {
    const tmux = resolveExecutable(this.deps.tmuxPath ?? 'tmux', this.sessionEnv(undefined))
    await new Promise<void>((resolve, reject) => {
      execFile(tmux, ['-L', `softdev-manager-${sessionId}`, 'kill-server'], { timeout: 4_000 }, (err, _stdout, stderr) => {
        if (err) reject(new Error(stderr.trim() || err.message))
        else resolve()
      })
    })
  }

  /**
   * Types a message into a detached session once Claude's prompt is up, then presses
   * Enter. A resumed conversation waits for input, so this is what makes it carry on.
   */
  async nudgeDetached(sessionId: string, text: string, waitMs = 60_000): Promise<void> {
    const tmux = resolveExecutable(this.deps.tmuxPath ?? 'tmux', this.sessionEnv(undefined))
    const run = (args: string[]): Promise<string> =>
      new Promise((resolve, reject) => {
        execFile(tmux, ['-L', `softdev-manager-${sessionId}`, ...args], { timeout: 4_000 }, (err, stdout, stderr) => {
          if (err) reject(new Error(stderr.trim() || err.message))
          else resolve(stdout)
        })
      })
    const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms).unref())
    const ready = /bypass permissions|accept edits on|plan mode on|\? for shortcuts|ctx \[/
    const deadline = Date.now() + waitMs
    while (Date.now() < deadline) {
      const screen = await run(['capture-pane', '-p', '-t', 'softdev']).catch(() => '')
      if (ready.test(screen)) {
        await sleep(1_500)
        await run(['send-keys', '-t', 'softdev', '-l', '--', text])
        await run(['send-keys', '-t', 'softdev', 'C-m'])
        return
      }
      await sleep(1_000)
    }
  }

  /** Starts a generic session in detached tmux and records the pane pid. */
  async startDetachedGeneric(request: GenericRequest): Promise<{ meta: RunMeta; command: Command }> {
    const { meta, command } = await this.startGeneric(request)
    try {
      const pid = await this.tmuxPid(meta.sessionId, command)
      return { meta: await this.deps.journal.updateGenericRun(meta.runId, { pid }), command }
    } catch (err) {
      await this.deps.journal.updateGenericRun(meta.runId, { endedAt: this.clock().toISOString() })
      throw err
    }
  }

  /**
   * Remote Control lets the person follow and answer the session from another device.
   * It belongs to the claude.ai login, so a profile that points at another API has none.
   */
  private remoteControlArgs(profile: Profile | undefined, name: string): string[] {
    if (this.deps.remoteControl !== true) return []
    if (profile?.env.ANTHROPIC_BASE_URL !== undefined) return []
    return ['--remote-control', name]
  }

  interactiveCommand(sessionId: string, request: InteractiveRequest): Command {
    const argv = request.resume ? ['--resume', request.resume.sessionId] : ['--session-id', sessionId]
    argv.push('--permission-mode', request.pipeline.permissionMode, '-n', this.runName(request.ref, request.stage))
    if (request.model !== undefined) argv.push('--model', modelFor(request.profile, request.model))
    if (request.effort !== undefined) argv.push('--effort', request.effort)
    argv.push(...this.launchArgs(request))
    argv.push(...this.remoteControlArgs(request.profile, this.runName(request.ref, request.stage)))
    // `--` ends the options: list-taking flags (--mcp-config, --tools, --disallowedTools) would read the prompt as theirs.
    if (!request.resume) argv.push('--', this.promptFor(request))
    return { argv, cwd: request.repoPath, env: this.sessionEnv(request.profile) }
  }

  genericCommand(sessionId: string, request: GenericRequest, resume?: { runId: string; sessionId: string }): Command {
    const argv = resume
      ? ['--resume', resume.sessionId, '-n', request.name, ...this.remoteControlArgs(request.profile, request.name)]
      : ['--session-id', sessionId, '-n', request.name, ...this.remoteControlArgs(request.profile, request.name)]
    if (request.permissionMode) argv.push('--permission-mode', request.permissionMode)
    if (request.permissionMode === 'bypassPermissions') {
      argv.push('--append-system-prompt', FULL_AUTO_SYSTEM_PROMPT, '--disallowedTools', 'AskUserQuestion')
    }
    if (request.model !== undefined) argv.push('--model', modelFor(request.profile, request.model))
    if (request.effort !== undefined) argv.push('--effort', request.effort)
    const env = this.sessionEnv(request.profile)
    const base = readPmLaunch(this.deps.journal.root, request.project)
    if (request.launch?.isolated) {
      // An interactive session in a folder Claude Code has not seen waits on a "trust this folder?" question.
      mkdirSync(request.cwd, { recursive: true })
      trustFolder(request.cwd, env)
      argv.push('--tools', request.launch.web ? 'WebSearch,WebFetch' : '', ...this.scopeArgs({ mcp: request.launch.notion ? ['notion-local'] : [], disablePlugins: [] }, env, 'an Advisor', undefined, request.launch.meeting))
      if (request.prompt && !resume) argv.push('--', request.prompt)
      return { argv, cwd: request.cwd, env }
    }
    argv.push(...this.scopeArgs({ ...base, ...(request.launch?.mcp !== undefined ? { mcp: request.launch.mcp } : {}), ...(request.launch?.disablePlugins !== undefined ? { disablePlugins: request.launch.disablePlugins } : {}) }, env, 'PM/advisor sessions', request.launch?.worker, request.launch?.meeting ?? (request.launch?.worker && !request.launch.look ? { worker: request.launch.worker } : undefined), request.launch?.look))
    // `--` ends the options: list-taking flags (--mcp-config, --tools, --disallowedTools) would read the prompt as theirs.
    if (request.prompt && !resume) argv.push('--', request.prompt)
    return {
      argv,
      cwd: request.cwd,
      env,
    }
  }

  resumeCommand(meta: RunMeta, profile: Profile | undefined): Command {
    return { argv: ['--resume', meta.sessionId], cwd: meta.cwd, env: this.sessionEnv(profile) }
  }
}

/**
 * Records a folder as trusted in the Claude configuration (what answering "Yes, I trust this folder" writes), so an
 * unattended session does not stop on the question. Only for folders the app owns (the Advisors' empty folder); it
 * writes once, when the folder is not trusted yet.
 */
export function trustFolder(dir: string, env: Record<string, string | undefined>): void {
  const file = env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, '.claude.json') : join(homedir(), '.claude.json')
  const config = readJsonFile(file)
  if (!config) return
  const projects = (config.projects !== null && typeof config.projects === 'object' ? config.projects : {}) as Record<string, Record<string, unknown>>
  if (projects[dir]?.hasTrustDialogAccepted === true) return
  projects[dir] = { ...(projects[dir] ?? {}), hasTrustDialogAccepted: true }
  const temporary = `${file}.softdev-${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify({ ...config, projects }, null, 2), { mode: 0o600 })
  renameSync(temporary, file)
}

/** MCP servers and plugins a session could load, for the pickers in Configuration. */
export function launchOptions(env: Record<string, string | undefined> = process.env): { mcp: string[]; plugins: string[] } {
  const places = [...(env.CLAUDE_CONFIG_DIR ? [join(env.CLAUDE_CONFIG_DIR, '.claude.json')] : []), join(homedir(), '.claude.json')]
  const mcp = new Set<string>()
  for (const file of places) {
    const servers = readJsonFile(file)?.mcpServers
    if (servers !== null && typeof servers === 'object') for (const name of Object.keys(servers as Record<string, unknown>)) mcp.add(name)
  }
  return { mcp: [...mcp].sort(), plugins: readEnabledPlugins(env.CLAUDE_CONFIG_DIR).sort() }
}

/** The PM/advisor sessions' launch scope, from the factory's pm.json (`mcp`, `disablePlugins`). */
function readPmLaunch(root: string, project?: string): { mcp?: string[]; disablePlugins: string[] } {
  const global = readJsonFile(join(root, 'pm.json'))
  const projects = readJsonFile(join(root, 'factory.json'))?.projects
  const own = Array.isArray(projects)
    ? ((projects as Record<string, unknown>[]).find((entry) => project !== undefined && String(entry.id) === project)?.pm as Record<string, unknown> | undefined)
    : undefined
  // A project's own loads win over the factory-wide ones.
  const settings = { ...global, ...(own?.mcp !== undefined ? { mcp: own.mcp } : {}), ...(own?.disablePlugins !== undefined ? { disablePlugins: own.disablePlugins } : {}) }
  const names = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '') : undefined
  const mcp = names(settings?.mcp)
  return { ...(mcp !== undefined ? { mcp } : {}), disablePlugins: names(settings?.disablePlugins) ?? [] }
}

function readJsonFile(file: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** Plugin ids switched on in the user's Claude settings (`name@marketplace`). */
export function readEnabledPlugins(configDir: string | undefined): string[] {
  const files = [...(configDir ? [join(configDir, 'settings.json')] : []), join(homedir(), '.claude', 'settings.json')]
  for (const file of files) {
    const plugins = readJsonFile(file)?.enabledPlugins
    if (plugins !== null && typeof plugins === 'object') return Object.keys(plugins as Record<string, unknown>)
  }
  return []
}

/**
 * Copies the named MCP servers from the user's Claude configuration so a stage can load
 * only those. A name that is not configured is an error: running the stage without a
 * server it asked for would fail later and less clearly.
 */
function readMcpServers(env: Record<string, string>, names: string[], stage: string): Record<string, unknown> {
  const found: Record<string, unknown> = {}
  const places = [...(env.CLAUDE_CONFIG_DIR ? [join(env.CLAUDE_CONFIG_DIR, '.claude.json')] : []), join(homedir(), '.claude.json')]
  for (const file of places) {
    const servers = existsSync(file) ? readJsonFile(file)?.mcpServers : undefined
    if (servers === null || typeof servers !== 'object') continue
    for (const name of names) {
      if (!(name in found) && name in (servers as Record<string, unknown>)) found[name] = (servers as Record<string, unknown>)[name]
    }
  }
  const missing = names.filter((name) => !(name in found))
  if (missing.length > 0) {
    throw new Error(`stage ${stage} loads the MCP server ${missing.join(', ')}, which is not configured in ${places.join(' or ')}`)
  }
  return found
}
