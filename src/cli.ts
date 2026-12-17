import { readMemory } from './core/memoryGuard'
import { localFreeGb, localUsedGb, windowsFreeGb, wslDiskFileGb, wslRoomGb } from './core/diskGuard'
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import {
  EFFORTS,
  loadPipeline,
  loadUserConfig,
  resolveConfigPath,
  resolveRunSettings,
  stageByName,
  type StageDefaults,
  type UserConfig,
} from './core/config'
import { evaluateBudget, hasBudgetLimit, readBudget } from './core/budget'
import { createConsoleServer, ensureConsoleToken } from './core/console'
import {
  defaultTeamId,
  deleteProject,
  deleteTeam,
  findProject,
  readFactory,
  saveProject,
  saveTeam,
  type FactoryProject,
} from './core/factory'
import { GhGitHub } from './core/github'
import { runHousekeeping } from './core/housekeeping'
import { installService, serviceStatus, uninstallService } from './core/service'
import { Journal, resolveJournalRoot, type IssueEntry, type IssueRef } from './core/journal'
import { decisionReadiness, readDecisions, summarizeDecisions } from './core/decisions'
import { readNotifications } from './core/notifications'
import { Orchestrator, type OrchestratorEvent, type ResolvedRepo } from './core/orchestrator'
import { Runner, parseResultLine } from './core/runner'
import {
  clearOwner,
  handleRequest,
  processRequests,
  readOwner,
  submitRequest,
  writeOwner,
  type GenericSessionRequest,
  type RequestAction,
} from './core/requests'
import { buildTimeline, deriveStatus, type IssueStatus } from './core/status'
import { renderTranscript } from './core/transcript'
import { readPriceBook } from './core/pricing'
import { formatUsage, subscriptionOf, summarizeUsage } from './core/usage'
import { collectUsageRuns } from './core/usageSources'
import { collectRunMetrics } from './core/runMetrics'
import { stageSettingsRows, statusDescription } from './core/view'
import { WipChecker } from './core/wip'
import { runSlackMcpServer } from './core/slackMcpServer'
import { runMeetingMcpServer } from './core/meetingMcp'
import { cloneWorker, createWorker, listWorkers, pauseWorker, restartRunningWorkers, restartWorker, startWorker, startWorkersAtOwnerStart, stopWorker, workerSupervisor, workerEvents, workerStates, workerStatus } from './core/worker'
import { runWorker } from './core/workerRuntime'
import { ensureTeamManagers, migrateToTeams } from './core/teams'
import { isWsl } from './core/platform'

const USAGE = `softdev: drive softdev-manager from a terminal or an agent.

The softdev owner (\`softdev serve\`) runs the stages; these commands read its
state and ask it to act. Add --json to a read command for structured output.

Look:
  repos                         Configured repositories and their pipeline stages.
  profiles                      Provider profiles, their models, and the per-stage defaults.
  issues <repo>                 Open issues of a repository that are in the pipeline.
  list                          Every issue softdev-manager knows, with its status.
  show <ref>                    One issue: status, stage settings, history of runs.
  transcript <ref> [runId] [--tail N]
                                What a run's session did (default: the newest run).
  decisions [--json]            Choices the app made by a rule (which pipeline a Slack request
                                starts), and how often the decision model, asked in shadow
                                (deciderUrl in the config), agreed or abstained.
  usage [--json] [--backfill] [--runs [N]]
                                Tokens and cost recorded so far, per day/model/stage,
                                and the current daily/monthly budget status. --backfill
                                reads older runs' streams once to fill missing usage.
                                --runs lists the newest N sessions (default 20) with model
                                calls, context at the first and last call, and tokens.
  usage --ledger [--csv] [--since YYYY-MM-DD]
                                Every usage record, one line each (the audit): when,
                                worker, subscription, harness, model, session, tokens, cost.
  notifications [--all] [--json]
                                Unread human-action and budget notifications; --all
                                includes read ones.
  wait <ref> [--timeout SEC]    Wait until the issue needs someone or is finished, then show it.

Act:
  start <ref> --all P,M[,E] [--stage "Name=P,M[,E]"]...
                                Start driving an issue. P = profile, M = model, E = effort.
                                Every stage needs a profile and a model: give --all, or a
                                --stage for each one that the configuration leaves without.
  settings <ref> [--all ...] [--stage ...]
                                Change the settings of stages not yet run.
  open <ref>                    Open the waiting interactive stage in detached tmux with
                                Remote Control when eligible.
  generic [name] [--cwd PATH] [--profile P]
                                Start a generic session (default: current folder and profile).
  stop <ref>                    Stop the running session now (GitHub is not touched).
  pause <ref>                   Let the current run finish, then start no next stage.
  resume <ref>                  Continue the stopped or interrupted session.
  restart <ref>                 Run the interrupted stage again in a fresh session.
  continue <ref>                Let a paused or deferred issue go on.
  untrack <ref>                 Stop driving the issue.
  serve                         Run the owner: headless and interactive stages, plus the
                                request channel (tmux is needed for interactive/generic sessions).

Factory:
  project list [--json]         Projects, their repositories, teams and workers.
  project show <id|name> [--json]
  project create <name> --owner <github-owner> [--repos a,b] [--id id]
  project delete <id>
  team list <project> [--json]
  team create <project> <name> [--description text]
  team delete <project> <team>
  worker new <name> --project <id> [--team id] [--role issues|manager|pm|advisor]
                                [--profile P] [--model M] [--effort E] [--repos a,b]
                                [--max-active N] [--poll SEC]
                                Create a stopped worker in a project.
  worker list                   Every worker with its status and assignments.
  worker start <name>           Start the configured autonomous project worker.
  worker status <name>          Show worker state, active and last assignments.
  worker events <name> [--tail N] [--json]
                                Audit trail of planner and worker actions.
  worker pause <name>           Stop selecting new work; its stage sessions keep running.
  worker stop <name>            Stop the worker; its stage sessions keep running.
  worker restart <name>|--all   Restart the worker controller(s) on the installed build.
  worker clone <source> <name>  Copy a worker's config for a second worker; starts stopped.

Console:
  console [--host H] [--port N] [--open]
                                Serve the local factory audit UI (default 127.0.0.1:4319);
                                --open also opens it in the browser.

Ops:
  service [install|status|uninstall]
                                Install systemd user units that restart the owner and console
                                after a crash and start them at boot, show their state, or remove
                                them. Logs and the audit file rotate automatically.

<ref> is <owner>/<name>#<n>, or <name>#<n> when exactly one configured repo has that name.
Exit code of show/wait: 0 finished, 2 needs a person, 3 an interactive stage waits, 4 still working.
`

export interface Io {
  stdout: { write(text: string): unknown }
  stderr: { write(text: string): unknown }
}

interface Runtime {
  config: UserConfig
  repos: ResolvedRepo[]
  journal: Journal
  runner: Runner
  github: GhGitHub
}

function repoOf(runtime: Runtime, ref: IssueRef): ResolvedRepo {
  const repo = runtime.repos.find((candidate) => candidate.owner === ref.owner && candidate.name === ref.repo)
  if (!repo) throw new Error(`repository ${ref.owner}/${ref.repo} is not configured`)
  return repo
}

function projectText(
  project: FactoryProject,
  workers: { name: string; project: string; projectId?: string; teamId?: string; role?: string; status: string }[],
): string {
  const members = workers.filter(
    (worker) => (worker.projectId ?? worker.project).toLowerCase() === project.id.toLowerCase(),
  )
  const teams = project.teams.map((team) => {
    const names = members
      .filter((worker) => (worker.teamId ?? defaultTeamId(worker.role)) === team.id)
      .map((worker) => `${worker.name} (${worker.role ?? 'issues'}, ${worker.status})`)
    return `  ${team.name} [${team.id}]: ${names.length ? names.join(', ') : 'no workers'}`
  })
  return [
    `${project.name} [${project.id}]`,
    `  owner: ${project.owner}`,
    `  repositories: ${project.repos.length ? project.repos.join(', ') : 'none'}`,
    '  teams:',
    ...(teams.length ? teams : ['  none']),
    ...(members.length ? [] : ['  workers: none']),
  ].join('\n')
}

export function resolveRef(text: string, repos: ResolvedRepo[]): IssueRef {
  const match = /^(?:([^/#]+)\/)?([^/#]+)#(\d+)$/.exec(text.trim())
  if (!match) throw new Error(`invalid issue reference "${text}": expected <owner>/<name>#<n> or <name>#<n>`)
  const owner = match[1]
  const name = match[2]
  const matches = repos.filter((repo) => repo.name === name && (owner === undefined || repo.owner === owner))
  if (matches.length === 0) {
    throw new Error(`no configured repository is named ${owner ? `${owner}/${name}` : name}`)
  }
  if (matches.length > 1) {
    throw new Error(
      `the repository name ${name} is ambiguous: ${matches.map((repo) => `${repo.owner}/${repo.name}`).join(', ')}`,
    )
  }
  return { owner: matches[0].owner, repo: matches[0].name, number: Number(match[3]) }
}

async function buildRuntime(): Promise<Runtime> {
  const config = loadUserConfig(resolveConfigPath())
  const github = new GhGitHub(config.ghPath)
  const journal = new Journal(resolveJournalRoot())
  const runner = new Runner({
    claudePath: config.claudePath,
    tmuxPath: config.tmuxPath,
    journal,
    baseEnv: process.env,
    loginEnv: true,
    remoteControl: config.remoteControl,
    ensureAgyMcp: true,
  })
  const repos: ResolvedRepo[] = []
  for (const repo of config.repos) {
    const identity = await github.repoIdentity(repo.path)
    const [owner, name] = identity.split('/')
    if (!owner || !name) throw new Error(`${repo.path}: gh returned an unexpected identity ${identity}`)
    const pipelinePath = repo.pipeline ?? join(repo.path, '.softdev', 'pipeline.json')
    repos.push({ owner, name, path: repo.path, pipeline: loadPipeline(pipelinePath) })
  }
  return { config, repos, journal, runner, github }
}

async function cacheObserved(runtime: Runtime, ref: IssueRef): Promise<{ entry?: IssueEntry; snapshot: Awaited<ReturnType<GhGitHub['snapshot']>> }> {
  const snapshot = await runtime.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
  let entry = await runtime.journal.readIssue(ref.owner, ref.repo, ref.number)
  if (
    !entry ||
    entry.state !== snapshot.state ||
    entry.title !== (snapshot.title ?? entry.title) ||
    JSON.stringify(entry.labels ?? []) !== JSON.stringify(snapshot.labels)
  ) {
    entry = {
      ...(entry ?? { tracked: false, paused: false, title: '', overrides: {} }),
      state: snapshot.state,
      labels: [...snapshot.labels],
      title: snapshot.title ?? entry?.title ?? '',
    }
    await runtime.journal.writeIssue(ref.owner, ref.repo, ref.number, entry)
  }
  return { entry, snapshot }
}

async function liveRunIds(runtime: Runtime, ref: IssueRef): Promise<{ runs: Awaited<ReturnType<Journal['listRuns']>>['runs']; live: Set<string> }> {
  const { runs } = await runtime.journal.listRuns(ref)
  const live = new Set<string>()
  for (const run of runs) {
    if (run.endedAt === undefined && (await runtime.runner.isAlive(run))) live.add(run.runId)
  }
  return { runs, live }
}

async function statusCommand(refText: string, io: Io): Promise<number> {
  const runtime = await buildRuntime()
  const ref = resolveRef(refText, runtime.repos)
  const repo = repoOf(runtime, ref)
  const { entry, snapshot } = await cacheObserved(runtime, ref)
  const { runs, live } = await liveRunIds(runtime, ref)
  const status = deriveStatus(snapshot, repo.pipeline, runs, live, new Date(), runtime.config.quietMinutes, {
    paused: entry?.paused === true,
  })
  io.stdout.write(`${JSON.stringify(status, null, 2)}\n`)
  return 0
}

async function runsCommand(refText: string, io: Io): Promise<number> {
  const runtime = await buildRuntime()
  const ref = resolveRef(refText, runtime.repos)
  const repo = repoOf(runtime, ref)
  const snapshot = await runtime.github.snapshot({ owner: ref.owner, name: ref.repo }, ref.number)
  const { runs } = await runtime.journal.listRuns(ref)
  const timeline = buildTimeline(snapshot, runs, repo.pipeline)
  if (timeline.length === 0) {
    io.stdout.write('no history\n')
    return 0
  }
  for (const entry of timeline) {
    const when = entry.startedAt.replace('T', ' ').slice(0, 16)
    const what = entry.running === true ? 'running' : (entry.verdict ?? entry.outcome ?? 'unknown')
    const who = entry.byHand ? 'by hand' : (entry.profile ?? 'no profile')
    const duration = entry.byHand ? '' : ` ${entry.durationMinutes ?? 0} min`
    io.stdout.write(`${when}  ${entry.stage}  ${what}  ${who}${duration}\n`)
  }
  return 0
}

async function backfillUsage(journal: Journal): Promise<number> {
  let updated = 0
  for (const ref of await journal.listIssueRefs()) {
    const { runs: issueRuns } = await journal.listRuns(ref)
    for (const run of issueRuns) {
      if (run.kind !== 'headless' || !run.result || run.result.usage) continue
      const parsed = parseResultLine(await journal.readStream(ref, run.runId))
      if (!parsed.result?.usage && !parsed.result?.modelUsage) continue
      await journal.updateRun(ref, run.runId, {
        result: {
          ...run.result,
          ...(parsed.result.usage ? { usage: parsed.result.usage } : {}),
          ...(parsed.result.modelUsage ? { modelUsage: parsed.result.modelUsage } : {}),
          costUsd: parsed.result.costUsd || run.result.costUsd,
        },
      })
      updated += 1
    }
  }
  return updated
}

function tokensShort(value: number): string {
  return value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${Math.round(value / 1000)}k` : String(value)
}

async function usageRunsCommand(limit: number, jsonOutput: boolean, io: Io): Promise<number> {
  const runs = await collectRunMetrics(new Journal(resolveJournalRoot()), limit)
  if (jsonOutput) {
    io.stdout.write(`${JSON.stringify(runs, null, 2)}\n`)
    return 0
  }
  if (runs.length === 0) {
    io.stdout.write('No sessions with recorded model calls yet.\n')
    return 0
  }
  io.stdout.write('When (UTC)         Issue / session                         Stage             Calls  Context first→last (peak)   In    Out  Cache read  Cost\n')
  for (const run of runs) {
    const when = run.startedAt.slice(0, 16).replace('T', ' ')
    const cost = run.costUsd !== undefined ? `$${run.costUsd.toFixed(2)}` : '—'
    io.stdout.write(
      `${when}  ${run.issue.slice(0, 38).padEnd(38)}  ${(run.stage ?? run.kind).slice(0, 16).padEnd(16)}  ${String(run.calls).padStart(5)}  ` +
        `${`${tokensShort(run.startContext)}→${tokensShort(run.endContext)} (${tokensShort(run.peakContext)})`.padEnd(26)}  ` +
        `${tokensShort(run.inputTokens).padStart(5)} ${tokensShort(run.outputTokens).padStart(6)} ${tokensShort(run.cacheReadTokens).padStart(10)}  ${cost}\n`,
    )
  }
  return 0
}

async function usageCommand(jsonOutput: boolean, backfill: boolean, io: Io): Promise<number> {
  const journal = new Journal(resolveJournalRoot())
  const backfilled = backfill ? await backfillUsage(journal) : 0
  const summary = summarizeUsage(await collectUsageRuns(journal, await readPriceBook(journal.root)))
  const settings = await readBudget(journal.root)
  const budget = evaluateBudget(settings, summary.today, summary.month)
  if (jsonOutput) {
    io.stdout.write(`${JSON.stringify({ ...summary, budget, ...(backfill ? { backfilled } : {}) }, null, 2)}\n`)
    return 0
  }
  if (backfill) io.stdout.write(`Backfilled usage for ${backfilled} run(s) from their streams.\n`)
  io.stdout.write(`Today: ${formatUsage(summary.today)}\n`)
  io.stdout.write(`This month: ${formatUsage(summary.month)}\n`)
  io.stdout.write(`All time: ${formatUsage(summary.totals)}\n`)
  io.stdout.write(
    `Budget: ${budget.exceeded ? budget.reason : hasBudgetLimit(settings) ? 'within budget' : 'no limits configured'}\n`,
  )
  if (summary.totals.costUsd > 0) {
    io.stdout.write(
      summary.costBasis === 'priced'
        ? 'Cost is computed from pricing.json.\n'
        : summary.costBasis === 'mixed'
          ? 'Cost uses pricing.json where a model has rates; the rest is the cost reported by Claude Code.\n'
          : 'Cost is the estimate reported by Claude Code; add model rates to pricing.json to compute it from tokens.\n',
    )
  }
  if (summary.byDay.length > 0) {
    io.stdout.write('\nBy day (UTC):\n')
    for (const day of summary.byDay.slice(0, 14)) io.stdout.write(`  ${day.day}  ${formatUsage(day)}\n`)
  }
  if (summary.byModel.length > 0) {
    io.stdout.write('\nBy model:\n')
    for (const model of summary.byModel) {
      io.stdout.write(`  ${model.provider ? `${model.provider} · ` : ''}${model.model}  ${formatUsage(model)}\n`)
    }
  }
  if (summary.byStage.length > 0) {
    io.stdout.write('\nBy stage:\n')
    for (const stage of summary.byStage) io.stdout.write(`  ${stage.stage}  ${formatUsage(stage)}\n`)
  }
  if (summary.bySubscription.length > 0) {
    io.stdout.write('\nBy subscription (provider · account):\n')
    for (const entry of summary.bySubscription) io.stdout.write(`  ${entry.subscription}  ${formatUsage(entry)}\n`)
  }
  if (summary.byWorker.length > 0) {
    io.stdout.write('\nBy worker:\n')
    for (const entry of summary.byWorker) io.stdout.write(`  ${entry.worker}  ${formatUsage(entry)}\n`)
  }
  return 0
}

/** The audit: every usage record, oldest first, as a table or CSV (`usage --ledger`). */
async function usageLedgerCommand(csv: boolean, since: string | undefined, io: Io): Promise<number> {
  const journal = new Journal(resolveJournalRoot())
  const records = (await collectUsageRuns(journal, await readPriceBook(journal.root)))
    .filter((run) => !since || run.startedAt.slice(0, 10) >= since)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
  const columns = ['when', 'worker', 'subscription', 'harness', 'model', 'kind', 'session', 'input', 'output', 'cache_read', 'cache_write', 'total_tokens', 'cost_usd', 'reported_usd', 'run']
  const rows = records.map((run) => {
    const usage = run.usage ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
    return [
      run.startedAt,
      run.worker ?? 'not recorded',
      subscriptionOf(run),
      run.harness ?? 'claude',
      run.model ?? 'unknown',
      run.kind ?? '',
      run.name ?? run.issue ?? '',
      usage.inputTokens,
      usage.outputTokens,
      usage.cacheReadTokens,
      usage.cacheCreationTokens,
      usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens,
      (run.costUsd ?? 0).toFixed(4),
      (run.reportedCostUsd ?? 0).toFixed(4),
      run.runId ?? '',
    ]
  })
  if (csv) {
    const cell = (value: unknown) => (/[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value))
    io.stdout.write(`${columns.join(',')}\n`)
    for (const row of rows) io.stdout.write(`${row.map(cell).join(',')}\n`)
    return 0
  }
  if (!rows.length) {
    io.stdout.write('No usage recorded yet.\n')
    return 0
  }
  for (const row of rows) {
    io.stdout.write(`${String(row[0]).slice(0, 16).replace('T', ' ')}  ${String(row[1]).padEnd(22).slice(0, 22)}  ${String(row[2]).padEnd(16).slice(0, 16)}  ${String(row[4]).padEnd(26).slice(0, 26)}  ${tokensShort(Number(row[11])).padStart(6)}  $${row[12]}  ${String(row[6]).slice(0, 50)}\n`)
  }
  io.stdout.write(`${rows.length} records. --csv gives every column.\n`)
  return 0
}

async function notificationsCommand(jsonOutput: boolean, all: boolean, io: Io): Promise<number> {
  const store = await readNotifications(resolveJournalRoot(), all ? 500 : 100)
  const items = all ? store.items : store.items.filter((item) => !item.read)
  if (jsonOutput) {
    io.stdout.write(`${JSON.stringify({ items, unread: store.unread }, null, 2)}\n`)
    return 0
  }
  if (items.length === 0) {
    io.stdout.write(all ? 'no notifications\n' : 'no unread notifications\n')
    return 0
  }
  for (const item of items) {
    io.stdout.write(
      `${item.at.replace('T', ' ').slice(0, 16)}  ${item.kind}  ${item.issue ?? 'SoftDevry'}  ${item.message}${item.read ? '  (read)' : ''}\n`,
    )
  }
  return 0
}

function exitCodeFor(status: IssueStatus['status']): number | undefined {
  switch (status) {
    case 'human-review':
    case 'closed':
      return 0
    case 'blocked':
    case 'interrupted':
    case 'paused':
    case 'deferred':
    case 'invalid':
      return 2
    case 'awaiting-you':
      return 3
    default:
      return undefined
  }
}

function printInteractiveHint(runtime: Runtime, ref: IssueRef, status: IssueStatus, io: Io): void {
  const repo = repoOf(runtime, ref)
  if (!status.stage) return
  const stage = stageByName(repo.pipeline, status.stage)
  if (!stage) return
  const settings = resolveRunSettings(stage.name, undefined, runtime.config)
  const profile = settings.profile ? runtime.config.profiles[settings.profile] : undefined
  const command = runtime.runner.interactiveCommand(runtime.runner.newSessionId(), {
    ref,
    repoPath: repo.path,
    pipeline: repo.pipeline,
    stage,
    profileName: settings.profile,
    profile,
    model: settings.model,
    effort: settings.effort,
  })
  io.stdout.write(`Interactive stage ${stage.name} is waiting for you.\n`)
  io.stdout.write(`  cd ${command.cwd}\n`)
  io.stdout.write(`  ${[runtime.config.claudePath, ...command.argv].map(shellQuote).join(' ')}\n`)
}

async function runCommand(refText: string, once: boolean, io: Io): Promise<number> {
  const runtime = await buildRuntime()
  const ref = resolveRef(refText, runtime.repos)

  let settle: (code: number) => void = () => {}
  const finished = new Promise<number>((resolve) => {
    settle = resolve
  })
  let decided = false
  let oneRunEnded = false
  const finish = (code: number): void => {
    if (decided) return
    decided = true
    settle(code)
  }

  const onEvent = (event: OrchestratorEvent): void => {
    switch (event.type) {
      case 'status': {
        io.stdout.write(`${event.status.status}${event.status.stage ? `: ${event.status.stage}` : ''}\n`)
        const code = exitCodeFor(event.status.status)
        if (code !== undefined) {
          if (event.status.status === 'awaiting-you') printInteractiveHint(runtime, ref, event.status, io)
          finish(code)
        } else if (oneRunEnded) {
          finish(0)
        }
        break
      }
      case 'run-ended':
        if (once) {
          oneRunEnded = true
          orchestrator.stopStarting()
        }
        break
      case 'warning':
        io.stderr.write(`warning: ${event.message}\n`)
        break
      case 'error':
        io.stderr.write(`error: ${event.message}\n`)
        break
      default:
        break
    }
  }

  const checker = new WipChecker(runtime.github)
  const orchestrator = new Orchestrator({
    memory: process.env.VITEST ? undefined : () => readMemory(),
    healthHourUtc: process.env.VITEST ? undefined : 8,
    diskFree: process.env.VITEST ? undefined : async () => { const [windowsFree, diskFile, localUsed, localFree] = await Promise.all([windowsFreeGb(), wslDiskFileGb(), localUsedGb(), localFreeGb()]); return wslRoomGb({ windowsFree, diskFile, localUsed, localFree }) },
    repos: runtime.repos,
    github: runtime.github,
    journal: runtime.journal,
    runner: runtime.runner,
    config: runtime.config,
    pollMs: runtime.config.pollSeconds * 1000,
    livenessMs: 2000,
    preCheck: (request) => checker.check(request),
    onEvent,
  })
  await orchestrator.track(ref)

  const onInterrupt = (): void => {
    const runIds = orchestrator.liveRunIds(ref)
    io.stdout.write(
      runIds.length > 0
        ? `interrupted: run ${runIds.join(', ')} stays alive (it is detached)\n`
        : 'interrupted\n',
    )
    finish(0)
  }
  process.once('SIGINT', onInterrupt)

  await orchestrator.start()
  const code = await finished
  process.removeListener('SIGINT', onInterrupt)
  await orchestrator.stop()
  return code
}

// ---- commands for agents -------------------------------------------------

const flagValue = (args: string[], flag: string): string | undefined => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

const flagValues = (args: string[], flag: string): string[] =>
  args.flatMap((arg, index) => (arg === flag && args[index + 1] !== undefined ? [args[index + 1]] : []))

function print(io: Io, json: boolean, data: unknown, text: string): void {
  io.stdout.write(json ? `${JSON.stringify(data, null, 2)}\n` : `${text}\n`)
}

function resolveRepo(runtime: Runtime, text: string): ResolvedRepo {
  const matches = runtime.repos.filter((repo) => repo.name === text || `${repo.owner}/${repo.name}` === text)
  if (matches.length !== 1) {
    throw new Error(`no single configured repository is named ${text} (configured: ${runtime.repos.map((r) => r.name).join(', ')})`)
  }
  return matches[0]
}

function parseSetting(runtime: Runtime, text: string, where: string): StageDefaults {
  const [profile, model, effort] = text.split(',').map((part) => part.trim())
  if (!profile || !runtime.config.profiles[profile]) {
    throw new Error(`${where}: unknown profile "${profile ?? ''}" (profiles: ${Object.keys(runtime.config.profiles).join(', ')})`)
  }
  const settings: StageDefaults = { profile }
  if (model) settings.model = model
  if (effort) {
    if (!(EFFORTS as readonly string[]).includes(effort)) throw new Error(`${where}: effort must be one of ${EFFORTS.join(', ')}`)
    settings.effort = effort as StageDefaults['effort']
  }
  return settings
}

/** --all and --stage flags → per-stage overrides, on top of the issue's saved ones. */
function parseOverrides(
  runtime: Runtime,
  repo: ResolvedRepo,
  args: string[],
  saved: Record<string, StageDefaults>,
): Record<string, StageDefaults> {
  const overrides: Record<string, StageDefaults> = { ...saved }
  const all = flagValue(args, '--all')
  if (all !== undefined) {
    const settings = parseSetting(runtime, all, '--all')
    for (const stage of repo.pipeline.stages) overrides[stage.name] = { ...settings }
  }
  for (const text of flagValues(args, '--stage')) {
    const eq = text.indexOf('=')
    const stage = eq > 0 ? stageByName(repo.pipeline, text.slice(0, eq).trim()) : undefined
    if (!stage) {
      throw new Error(`--stage "${text}": expected "<Stage name>=profile,model[,effort]" (stages: ${repo.pipeline.stages.map((s) => s.name).join(', ')})`)
    }
    overrides[stage.name] = parseSetting(runtime, text.slice(eq + 1), `--stage ${stage.name}`)
  }
  return overrides
}

interface IssueReport {
  issue: string
  title: string
  url?: string
  tracked: boolean
  status: IssueStatus
  summary: string
  labels: string[]
  stages: { stage: string; interactive: boolean; profile?: string; model?: string; effort?: string }[]
  runs: {
    stage: string
    result: string
    by: string
    runId?: string
    startedAt: string
    minutes?: number
  }[]
  lastRun?: { runId: string; outcome?: string; error?: string; refused: string[]; sessionId: string }
}

async function report(runtime: Runtime, ref: IssueRef): Promise<IssueReport> {
  const repo = repoOf(runtime, ref)
  const { entry, snapshot } = await cacheObserved(runtime, ref)
  const { runs, live } = await liveRunIds(runtime, ref)
  const status = deriveStatus(snapshot, repo.pipeline, runs, live, new Date(), runtime.config.quietMinutes, {
    paused: entry?.paused === true,
  })
  const newest = [...runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
  const out: IssueReport = {
    issue: `${ref.owner}/${ref.repo}#${ref.number}`,
    title: snapshot.title ?? entry?.title ?? '',
    url: snapshot.url,
    tracked: entry?.tracked === true,
    status,
    summary: statusDescription(status),
    labels: snapshot.labels,
    stages: stageSettingsRows(repo.pipeline, entry?.overrides ?? {}, runtime.config).map((row) => ({
      stage: row.stage,
      interactive: row.interactive,
      profile: row.profile,
      model: row.model,
      effort: row.effort,
    })),
    runs: buildTimeline(snapshot, runs, repo.pipeline).map((item) => ({
      stage: item.stage,
      result: item.running === true ? 'running' : (item.verdict ?? item.outcome ?? 'unknown'),
      by: item.byHand ? 'by hand' : (item.profile ?? 'no profile'),
      runId: item.runId,
      startedAt: item.startedAt,
      minutes: item.byHand ? undefined : item.durationMinutes,
    })),
  }
  if (newest) {
    out.lastRun = {
      runId: newest.runId,
      outcome: newest.outcome,
      error: newest.result?.isError ? newest.result.text : undefined,
      refused: (newest.permissionDenials ?? []).map((denial) => `${denial.tool}: ${denial.input.slice(0, 200)}`),
      sessionId: newest.sessionId,
    }
  }
  return out
}

function reportText(r: IssueReport): string {
  const lines = [
    `${r.issue}  ${r.title}`,
    `status: ${r.summary}${r.tracked ? '' : '  (not tracked)'}`,
    `labels: ${r.labels.join(', ') || 'none'}`,
    r.url ? `url: ${r.url}` : '',
    '',
    'stage settings:',
    ...r.stages.map(
      (s) =>
        `  ${s.stage}: ${s.profile ?? 'NO PROFILE'}, ${s.model ?? 'NO MODEL'}, ${s.effort ?? 'default effort'}${s.interactive ? '  (interactive)' : ''}`,
    ),
    '',
    'history:',
    ...(r.runs.length === 0
      ? ['  none']
      : r.runs.map(
          (run) =>
            `  ${run.startedAt.replace('T', ' ').slice(0, 16)}  ${run.stage}  ${run.result}  ${run.by}${run.minutes !== undefined ? `  ${run.minutes} min` : ''}${run.runId ? `  [${run.runId}]` : ''}`,
        )),
  ]
  if (r.lastRun?.error) lines.push('', `last run error: ${r.lastRun.error}`)
  if (r.lastRun && r.lastRun.refused.length > 0) lines.push('', 'refused commands in the last run:', ...r.lastRun.refused.map((x) => `  ${x}`))
  return lines.filter((line, index) => line !== '' || lines[index - 1] !== '').join('\n')
}

/** 0 finished, 2 needs a person, 3 an interactive stage waits, 4 still working. */
function reportCode(status: IssueStatus['status']): number {
  return exitCodeFor(status) ?? 4
}

async function agentCommand(command: string, rest: string[], io: Io): Promise<number | undefined> {
  const json = rest.includes('--json')
  const positional = rest.filter((arg, index) => !arg.startsWith('--') && !['--all', '--stage', '--tail', '--timeout', '--cwd', '--profile'].includes(rest[index - 1] ?? ''))
  const root = resolveJournalRoot()
  const needRef = (runtime: Runtime): IssueRef => {
    if (!positional[0]) throw new Error(`${command} needs an issue reference, like widgets#28`)
    return resolveRef(positional[0], runtime.repos)
  }
  const ask = async (
    action: RequestAction,
    ref?: IssueRef,
    overrides?: Record<string, StageDefaults>,
    generic?: GenericSessionRequest,
  ): Promise<number> => {
    // A person waits longer than a worker, is told when the owner is busy, and a request still unanswered stays queued.
    const result = await submitRequest(root, { action, ref, overrides, generic }, {
      timeoutMs: 120_000,
      queueOnTimeout: true,
      onSlow: () => io.stderr.write('softdev-manager is busy; waiting for it (up to 2 minutes)…\n'),
    })
    ;(result.ok ? io.stdout : io.stderr).write(`${result.message}\n`)
    return result.ok ? 0 : 1
  }

  switch (command) {
    case 'repos': {
      const runtime = await buildRuntime()
      const data = runtime.repos.map((repo) => ({
        repo: `${repo.owner}/${repo.name}`,
        path: repo.path,
        stages: repo.pipeline.stages.map((stage) => ({ name: stage.name, label: stage.label, interactive: stage.interactive })),
      }))
      print(io, json, data, data.map((r) => `${r.repo}  ${r.path}\n  stages: ${r.stages.map((x) => x.name).join(', ')}`).join('\n'))
      return 0
    }
    case 'profiles': {
      const runtime = await buildRuntime()
      const data = {
        defaultProfile: runtime.config.defaultProfile,
        profiles: Object.entries(runtime.config.profiles).map(([name, profile]) => ({
          name,
          model: profile.model,
          models: profile.models ?? [],
          effort: profile.effort,
        })),
        stageDefaults: runtime.config.stages,
        efforts: EFFORTS,
      }
      print(
        io,
        json,
        data,
        [
          ...data.profiles.map(
            (profile) =>
              `${profile.name}${profile.name === data.defaultProfile ? ' (default)' : ''}: models ${[profile.model, ...profile.models].filter((m, i, a) => m && a.indexOf(m) === i).join(', ') || 'none listed'}${profile.effort ? `; effort ${profile.effort}` : ''}`,
          ),
          `efforts: ${EFFORTS.join(', ')}`,
        ].join('\n'),
      )
      return 0
    }
    case 'issues': {
      const runtime = await buildRuntime()
      if (!positional[0]) throw new Error('issues needs a repository name')
      const repo = resolveRepo(runtime, positional[0])
      const known = new Set([...repo.pipeline.stages.map((stage) => stage.label), ...repo.pipeline.labels.waiting, repo.pipeline.labels.done])
      const open = await runtime.github.listOpenIssues({ owner: repo.owner, name: repo.name })
      const data = open
        .filter((issue) => issue.labels.some((label) => known.has(label)))
        .map((issue) => ({ issue: `${repo.name}#${issue.number}`, title: issue.title, labels: issue.labels.filter((label) => known.has(label)) }))
      print(io, json, data, data.map((d) => `${d.issue}  [${d.labels.join(', ')}]  ${d.title}`).join('\n') || 'no issue is in the pipeline')
      return 0
    }
    case 'list': {
      const runtime = await buildRuntime()
      const reports: IssueReport[] = []
      for (const ref of await runtime.journal.listIssueRefs()) {
        if (runtime.repos.some((repo) => repo.owner === ref.owner && repo.name === ref.repo)) reports.push(await report(runtime, ref))
      }
      const owner = await readOwner(root)
      print(
        io,
        json,
        { running: owner ?? null, issues: reports },
        [
          owner ? `softdev-manager is running (${owner.kind}, pid ${owner.pid})` : 'softdev-manager is NOT running: start it with `softdev serve`',
          ...reports.map((r) => `${r.issue}  ${r.summary}${r.tracked ? '' : '  (not tracked)'}  ${r.title}`),
        ].join('\n'),
      )
      return 0
    }
    case 'show': {
      const runtime = await buildRuntime()
      const r = await report(runtime, needRef(runtime))
      print(io, json, r, reportText(r))
      return reportCode(r.status.status)
    }
    case 'wait': {
      const runtime = await buildRuntime()
      const ref = needRef(runtime)
      const deadline = Date.now() + Number(flagValue(rest, '--timeout') ?? 1800) * 1000
      const pauseMs = Number(process.env.SOFTDEV_WAIT_INTERVAL_MS ?? 10_000)
      for (;;) {
        const r = await report(runtime, ref)
        const code = reportCode(r.status.status)
        if (code !== 4 || Date.now() > deadline) {
          print(io, json, r, reportText(r))
          return code
        }
        await new Promise((resolve) => setTimeout(resolve, pauseMs))
      }
    }
    case 'transcript': {
      const runtime = await buildRuntime()
      const ref = needRef(runtime)
      const { runs } = await runtime.journal.listRuns(ref)
      const headless = runs.filter((run) => run.kind === 'headless')
      const run = positional[1] ? headless.find((candidate) => candidate.runId === positional[1]) : headless[headless.length - 1]
      if (!run) throw new Error(positional[1] ? `no headless run ${positional[1]}` : 'this issue has no headless run on this machine')
      const text = renderTranscript(await runtime.journal.readStream(ref, run.runId))
      const tail = flagValue(rest, '--tail')
      const lines = text.split('\n')
      io.stdout.write(`${(tail ? lines.slice(-Number(tail)) : lines).join('\n')}\n`)
      return 0
    }
    case 'generic': {
      const runtime = await buildRuntime()
      const profile = flagValue(rest, '--profile') ?? runtime.config.defaultProfile
      if (!profile || !runtime.config.profiles[profile]) {
        throw new Error(`generic needs a configured profile with --profile (profiles: ${Object.keys(runtime.config.profiles).join(', ')})`)
      }
      return ask('generic', undefined, undefined, {
        name: positional[0] ?? 'generic session',
        cwd: flagValue(rest, '--cwd') ?? process.cwd(),
        profile,
        ...(flagValue(rest, '--model') ? { model: flagValue(rest, '--model') } : {}),
        ...(flagValue(rest, '--effort') ? { effort: flagValue(rest, '--effort') } : {}),
      })
    }
    case 'start':
    case 'settings': {
      const runtime = await buildRuntime()
      const ref = needRef(runtime)
      const repo = repoOf(runtime, ref)
      const entry = await runtime.journal.readIssue(ref.owner, ref.repo, ref.number)
      const overrides = parseOverrides(runtime, repo, rest, entry?.overrides ?? {})
      const missing = stageSettingsRows(repo.pipeline, overrides, runtime.config).filter((row) => !row.profile || !row.model)
      if (missing.length > 0) {
        throw new Error(
          `every stage needs a profile and a model; missing for: ${missing.map((row) => row.stage).join(', ')}. ` +
            `Give --all profile,model[,effort] or --stage "<Stage>=profile,model[,effort]" (see \`softdev profiles\`).`,
        )
      }
      return ask(command, ref, overrides)
    }
    case 'open':
    case 'stop':
    case 'pause':
    case 'resume':
    case 'restart':
    case 'continue':
    case 'untrack': {
      const runtime = await buildRuntime()
      return ask(command, needRef(runtime))
    }
    case 'serve': {
      const runtime = await buildRuntime()
      const owner = await readOwner(root)
      if (owner) throw new Error(`softdev-manager is already running (${owner.kind}, pid ${owner.pid})`)
      const checker = new WipChecker(runtime.github)
      const orchestrator = new Orchestrator({
        memory: process.env.VITEST ? undefined : () => readMemory(),
        healthHourUtc: process.env.VITEST ? undefined : 8,
        diskFree: process.env.VITEST ? undefined : async () => { const [windowsFree, diskFile, localUsed, localFree] = await Promise.all([windowsFreeGb(), wslDiskFileGb(), localUsedGb(), localFreeGb()]); return wslRoomGb({ windowsFree, diskFile, localUsed, localFree }) },
        repos: runtime.repos,
        github: runtime.github,
        journal: runtime.journal,
        runner: runtime.runner,
        config: runtime.config,
        pollMs: runtime.config.pollSeconds * 1000,
        livenessMs: 2000,
        preCheck: (request) => checker.check(request),
        onEvent: (event) => {
          if (event.type === 'status') io.stdout.write(`${event.ref.repo}#${event.ref.number} ${statusDescription(event.status)}\n`)
          if (event.type === 'warning' || event.type === 'error') io.stderr.write(`${event.type}: ${event.message}\n`)
        },
      })
      await writeOwner(root, 'serve')
      const entry = process.argv[1] ?? join(process.cwd(), 'dist', 'cli.js')
      let timer: NodeJS.Timeout | undefined
      let supervisorTimer: NodeJS.Timeout | undefined
      // Requests and worker controllers start once the journal is reconciled, not after the first full poll: after a
      // boot that poll can take many minutes.
      await orchestrator.start(async () => {
        timer = setInterval(() => void processRequests(root, (request) => handleRequest(orchestrator, request)), 500)
        // One worker holding several issues becomes a Team Manager plus one collaborator per slot (once, idempotent).
        await migrateToTeams({ entry }).catch((error: unknown) => {
          io.stderr.write(`team migration failed: ${(error as Error).message}\n`)
        })
        // Every team has a Team Manager, also the teams made before that rule.
        await ensureTeamManagers().catch(() => undefined)
        // After a boot every controller is gone: start the ones that should run now, not after the supervisor's grace.
        for (const line of await startWorkersAtOwnerStart(entry).catch(() => [] as string[])) io.stdout.write(`${line}\n`)
        // A worker controller is not a service of its own; the owner keeps it alive.
        const superviseWorkers = workerSupervisor(entry)
        supervisorTimer = setInterval(() => void superviseWorkers().catch(() => undefined), 30_000)
      })
      const housekeeping = (): void => {
        void runHousekeeping(root).catch((error: unknown) => {
          io.stderr.write(`housekeeping failed: ${(error as Error).message}\n`)
        })
      }
      housekeeping()
      const housekeepingTimer = setInterval(housekeeping, 60 * 60_000)
      io.stdout.write('softdev-manager is serving; Ctrl-C stops it (running sessions keep going)\n')
      await new Promise<void>((resolve) => {
        process.once('SIGINT', resolve)
        process.once('SIGTERM', resolve)
      })
      clearInterval(timer)
      clearInterval(supervisorTimer)
      clearInterval(housekeepingTimer)
      await orchestrator.stop()
      await clearOwner(root)
      return 0
    }
    default:
      return undefined
  }
}


export async function main(argv: string[], io: Io = { stdout: process.stdout, stderr: process.stderr }): Promise<number> {
  const [command, ...rest] = argv
  if (!command) {
    io.stderr.write(USAGE)
    return 1
  }
  try {
    switch (command) {
      case 'meeting-mcp': {
        // The meeting tool for a participant's session: MCP on stdin/stdout only.
        await runMeetingMcpServer()
        return 0
      }
      case 'slack-mcp': {
        // The Slack tool for sessions: speaks MCP on stdin/stdout, nothing else may be written there.
        await runSlackMcpServer()
        return 0
      }
      case 'status': {
        if (!rest[0]) throw new Error('status needs an issue reference')
        return await statusCommand(rest[0], io)
      }
      case 'runs': {
        if (!rest[0]) throw new Error('runs needs an issue reference')
        return await runsCommand(rest[0], io)
      }
      case 'usage': {
        const runsAt = rest.indexOf('--runs')
        if (runsAt >= 0) {
          const next = Number(rest[runsAt + 1])
          return await usageRunsCommand(Number.isInteger(next) && next > 0 ? next : 20, rest.includes('--json'), io)
        }
        if (rest.includes('--ledger')) {
          const sinceAt = rest.indexOf('--since')
          return await usageLedgerCommand(rest.includes('--csv'), sinceAt >= 0 ? rest[sinceAt + 1] : undefined, io)
        }
        return await usageCommand(rest.includes('--json'), rest.includes('--backfill'), io)
      }
      case 'decisions': {
        const summary = summarizeDecisions(await readDecisions(resolveJournalRoot()))
        if (rest.includes('--json')) {
          io.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
          return 0
        }
        if (!summary.length) io.stdout.write('No decisions logged yet.\n')
        for (const entry of summary) {
          const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '-')
          io.stdout.write(`${entry.kind}: ${entry.total} decisions; the model was asked ${entry.asked} times, chose ${entry.answered} (${pct(entry.answered, entry.asked)}, the rest it was unsure), and agreed with the rule ${entry.agreed} times (${pct(entry.agreed, entry.answered)}).\n`)
          for (const miss of entry.disagreements) io.stdout.write(`  ${miss.at.slice(0, 16)} rule ${miss.rule}, model ${miss.model}: ${miss.text}\n`)
          if (entry.outcomes) {
            const learnt = entry.outcomes
            io.stdout.write(`  learnt afterwards for ${learnt.known}: the rule was right ${learnt.ruleRight} times (${pct(learnt.ruleRight, learnt.known)}); the model chose ${learnt.modelAnswered} times and was right ${learnt.modelRight} (${pct(learnt.modelRight, learnt.modelAnswered)}).\n`)
            for (const miss of learnt.wrong) io.stdout.write(`  ${miss.at.slice(0, 16)} model ${miss.model}, it was ${miss.outcome} (${miss.how}): ${miss.text}\n`)
          }
          const readiness = decisionReadiness(entry)
          io.stdout.write(readiness.ready ? '  Ready: it may be used.\n' : `  Not ready yet: ${readiness.missing.join('; ')}.\n`)
        }
        return 0
      }
      case 'notifications': {
        return await notificationsCommand(rest.includes('--json'), rest.includes('--all'), io)
      }
      case 'run': {
        const once = rest.includes('--once')
        const refText = rest.find((arg) => !arg.startsWith('--'))
        if (!refText) throw new Error('run needs an issue reference')
        return await runCommand(refText, once, io)
      }
      case 'project': {
        const root = resolveJournalRoot()
        const [action, reference] = rest
        const factory = await readFactory(root)
        const workers = await workerStates(root)
        if (action === 'list') {
          if (rest.includes('--json')) {
            io.stdout.write(`${JSON.stringify(factory, null, 2)}\n`)
            return 0
          }
          io.stdout.write(`${factory.projects.length ? factory.projects.map((project) => projectText(project, workers)).join('\n\n') : 'no projects'}\n`)
          return 0
        }
        if (action === 'show') {
          if (!reference) throw new Error('project show needs a project id or name')
          const project = findProject(factory, reference)
          if (!project) throw new Error(`unknown project ${reference}`)
          io.stdout.write(`${rest.includes('--json') ? JSON.stringify(project, null, 2) : projectText(project, workers)}\n`)
          return 0
        }
        if (action === 'create') {
          if (!reference) throw new Error('project create needs a name')
          const reposText = flagValue(rest, '--repos')
          const project = await saveProject(root, {
            ...(flagValue(rest, '--id') ? { id: flagValue(rest, '--id') } : {}),
            name: reference,
            owner: flagValue(rest, '--owner') ?? reference,
            ...(reposText ? { repos: reposText.split(',').map((repo) => repo.trim()).filter(Boolean) } : {}),
          })
          io.stdout.write(`${projectText(project, workers)}\n`)
          return 0
        }
        if (action === 'delete') {
          if (!reference) throw new Error('project delete needs a project id')
          io.stdout.write(`${await deleteProject(root, reference)}\n`)
          return 0
        }
        throw new Error('project needs list, show, create or delete')
      }
      case 'team': {
        const root = resolveJournalRoot()
        const [action, projectRef, name] = rest
        const factory = await readFactory(root)
        const project = projectRef ? findProject(factory, projectRef) : undefined
        if (action === 'list') {
          if (!project) throw new Error('team list needs a project id or name')
          io.stdout.write(`${rest.includes('--json') ? JSON.stringify(project.teams, null, 2) : project.teams.length ? project.teams.map((team) => `${team.name} [${team.id}]${team.description ? ` — ${team.description}` : ''}`).join('\n') : 'no teams'}\n`)
          return 0
        }
        if (!project) throw new Error(`team ${action ?? ''} needs a known project id or name`)
        if (action === 'create') {
          if (!name) throw new Error('team create needs a team name')
          const team = await saveTeam(root, project.id, {
            name,
            ...(flagValue(rest, '--description') ? { description: flagValue(rest, '--description') } : {}),
          })
          io.stdout.write(`${team.name} [${team.id}] created in ${project.id}\n`)
          return 0
        }
        if (action === 'delete') {
          if (!name) throw new Error('team delete needs a team id')
          io.stdout.write(`${await deleteTeam(root, project.id, name)}\n`)
          return 0
        }
        throw new Error('team needs list, create or delete')
      }
      case 'worker': {
        const [action, name, extra] = rest
        if (action === 'list') {
          io.stdout.write(`${await listWorkers(rest.includes('--json'))}\n`)
          return 0
        }
        if (!action) throw new Error('worker needs new, list, start, status, events, pause, stop, clone or run')
        if (action === 'new') {
          if (!name) throw new Error('worker new needs a worker name')
          const user = loadUserConfig(resolveConfigPath())
          const factory = await readFactory(resolveJournalRoot())
          const projectRef = flagValue(rest, '--project')
          if (!projectRef) throw new Error('worker new needs --project')
          const project = findProject(factory, projectRef)
          if (!project) throw new Error(`unknown project ${projectRef}`)
          const role = flagValue(rest, '--role') ?? 'issues'
          if (role !== 'issues') throw new Error('workers are issues-only; use a PM session for advice/planning')
          const profileName = flagValue(rest, '--profile') ?? user.defaultProfile ?? Object.keys(user.profiles)[0]
          const profile = profileName ? user.profiles[profileName] : undefined
          if (!profileName || !profile) throw new Error('worker new needs a configured --profile')
          const model = flagValue(rest, '--model') ?? profile.model ?? profile.models?.[0]
          if (!model) throw new Error('worker new needs --model (the profile has no default model)')
          const effort = flagValue(rest, '--effort')
          if (effort !== undefined && !(EFFORTS as readonly string[]).includes(effort)) {
            throw new Error(`--effort must be one of ${EFFORTS.join(', ')}`)
          }
          const repos = (flagValue(rest, '--repos') ?? project.repos.join(','))
            .split(',')
            .map((repo) => repo.trim())
            .filter(Boolean)
          if (repos.length === 0) throw new Error('worker new needs at least one repository in the project catalog')
          const teamId = flagValue(rest, '--team') ?? 'development'
          const maxActive = Number(flagValue(rest, '--max-active') ?? '1')
          const pollSeconds = Number(flagValue(rest, '--poll') ?? String(user.pollSeconds))
          const config = {
            version: 1,
            role,
            projectId: project.id,
            teamId,
            project: project.name,
            repos,
            profile: profileName,
            model,
            ...(effort ? { effort } : {}),
            maxActive,
            pollSeconds,
          }
          io.stdout.write(`${await createWorker(name, config)}\n`)
          return 0
        }
        if (action === 'clone') {
          if (!name || !extra) throw new Error('worker clone needs a source and a new name')
          io.stdout.write(`${await cloneWorker(name, extra)}\n`)
          return 0
        }
        if (action === 'restart' && name === '--all') {
          const lines = await restartRunningWorkers(process.argv[1])
          io.stdout.write(`${lines.length ? lines.join('\n') : 'no worker was running'}\n`)
          return 0
        }
        if (!name) throw new Error(`worker ${action} needs a worker name`)
        if (action === 'run') return await runWorker(name, await buildRuntime())
        if (action === 'start') io.stdout.write(`${await startWorker(name, process.argv[1])}\n`)
        else if (action === 'pause') io.stdout.write(`${await pauseWorker(name)}\n`)
        else if (action === 'stop') io.stdout.write(`${await stopWorker(name)}\n`)
        else if (action === 'restart') io.stdout.write(`${await restartWorker(name, process.argv[1])}\n`)
        else if (action === 'status') io.stdout.write(`${await workerStatus(name, rest.includes('--json'))}\n`)
        else if (action === 'events') {
          const tailText = flagValue(rest, '--tail')
          const tail = tailText !== undefined ? Number(tailText) : undefined
          if (tail !== undefined && (!Number.isInteger(tail) || tail <= 0)) throw new Error('--tail must be a positive integer')
          io.stdout.write(`${await workerEvents(name, tail, rest.includes('--json'))}\n`)
        }
        else throw new Error(`unknown worker action ${action}`)
        return 0
      }
      case 'console': {
        const root = resolveJournalRoot()
        const token = await ensureConsoleToken(root)
        const host = flagValue(rest, '--host') ?? '127.0.0.1'
        const portText = flagValue(rest, '--port') ?? '4319'
        const open = rest.includes('--open')
        const port = Number(portText)
        if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be an integer from 0 to 65535')
        if (open) {
          const existing = host === '0.0.0.0' ? '127.0.0.1' : host
          try {
            const response = await fetch(`http://${existing}:${port}/`, { signal: AbortSignal.timeout(750) })
            if (response.ok) {
              openInBrowser(`http://${existing}:${port}/#token=${token}`)
              io.stdout.write(`softdev factory console is already running at http://${existing}:${port}/\n`)
              return 0
            }
          } catch {
            // start a new server below
          }
        }
        let ghPath = 'gh'
        let tmuxPath = 'tmux'
        let claudePath = 'claude'
        try {
          const userConfig = loadUserConfig(resolveConfigPath())
          ghPath = userConfig.ghPath
          tmuxPath = userConfig.tmuxPath
          claudePath = userConfig.claudePath
        } catch {
          // The console can still serve journal data when the user config is unreadable.
        }
        const server = createConsoleServer({
          root,
          token,
          entry: process.argv[1],
          assetRoot: join(dirname(process.argv[1] ?? join(process.cwd(), 'dist', 'cli.js')), '..', 'resources'),
          ghPath,
          tmuxPath,
          claudePath,
        })
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(port, host, resolve)
        })
        const address = server.address()
        const actualPort = typeof address === 'object' && address !== null ? address.port : port
        const url = `http://${host}:${actualPort}/#token=${token}`
        io.stdout.write(`softdev factory console: ${url}\n`)
        if (open) openInBrowser(url)
        if (host !== '127.0.0.1' && host !== 'localhost') {
          io.stdout.write('Remote access is enabled: anyone with this token and network access can control workers. Use a private network such as Tailscale.\n')
        }
        await new Promise<void>((resolve) => {
          process.once('SIGINT', resolve)
          process.once('SIGTERM', resolve)
        })
        await new Promise<void>((resolve) => server.close(() => resolve()))
        return 0
      }
      case 'service': {
        const action = rest[0] ?? 'status'
        const root = resolveJournalRoot()
        const options = {
          root,
          entry: resolve(process.argv[1] ?? join(process.cwd(), 'dist', 'cli.js')),
          execPath: process.execPath,
        }
        if (action === 'install') io.stdout.write(`${await installService(options)}\n`)
        else if (action === 'status') io.stdout.write(`${await serviceStatus(options)}\n`)
        else if (action === 'uninstall') io.stdout.write(`${await uninstallService(options)}\n`)
        else throw new Error(`unknown service action ${action}`)
        return 0
      }
      default: {
        const code = await agentCommand(command, rest, io)
        if (code !== undefined) return code
        io.stderr.write(USAGE)
        return 1
      }
    }
  } catch (err) {
    io.stderr.write(`${(err as Error).message}\n`)
    return 1
  }
}

const entry = process.argv[1] ?? ''
if (/(^|[\\/])cli\.(js|cjs)$/.test(entry)) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}

function openInBrowser(url: string): void {
  if (isWsl()) {
    const escaped = url.replace(/'/g, "''")
    const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    const script = [
      `$u='${escaped}'`,
      `try { Start-Process -FilePath '${chrome}' -ArgumentList ('--app='+$u) -ErrorAction Stop } catch { Start-Process $u }`,
    ].join('\n')
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', script], { detached: true, stdio: 'ignore' })
    child.on('error', () => {
      // The URL is already printed; the user can open it manually.
    })
    child.unref()
    return
  }
  const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' })
  child.on('error', () => {
    // The URL is already printed; the user can open it manually.
  })
  child.unref()
}

function shellQuote(word: string): string {
  return /^[A-Za-z0-9_\/.:=@-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`
}
