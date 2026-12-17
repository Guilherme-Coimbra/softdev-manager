import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { RunResult, TokenUsage } from './status'

/**
 * Google's agent harness (`agy`, Antigravity CLI) as a second way to run a session, next to Claude Code. A profile
 * with `"harness": "agy"` runs its sessions with it; its models are agy's (`agy models`: Gemini, and the Claude and
 * open models a Google subscription offers).
 *
 * How it differs, and what the app does about it:
 * - agy runs one prompt per process in print mode (`-p`, `--output-format stream-json`): a stage session is one run;
 *   a worker session is one turn, and a reply resumes the conversation (`--conversation <id>`) with the reply as the
 *   next prompt. The conversation id comes from the stream's `init` event.
 * - It has no per-session MCP file: its servers are global (`~/.gemini/config/mcp_config.json`). The app adds its own
 *   two there once (`ensureAgyMcp`), and each server learns which worker or meeting it serves from the session's
 *   environment (`SOFTDEV_WORKER`, `SOFTDEV_LOOK`, `SOFTDEV_MEETING`…), which agy passes on. Without one, they offer
 *   no tools, so a person's own agy sessions are not affected. Notion and Figma are the person's agy plugins.
 * - Usage comes from the stream (`usage` on each turn); a Google subscription reports no cost, so the price book
 *   prices it (or it counts as tokens only).
 */
export const AGY_FULL_AUTO = [
  'You are running unattended: nobody watches this terminal. Never ask for confirmation, offer choices or wait for a reply here; decide and act within your role.',
  'Who may do what (merge, close, label, decide) is in the rules of the repository you work in, not here. When you need something you cannot do or decide, take the waiting path those rules describe.',
  'Finish when your task is done; do not poll or wait for other sessions. Report what you did and any blocker in your last message.',
].join(' ')

export interface AgyArgs {
  prompt: string
  model?: string
  effort?: string
  /** Continue this conversation (its id from an earlier run's stream). */
  conversation?: string
  /** Where agy logs; it carries the app's session id, so the process can be found by it. */
  logFile: string
}

export function agyArgv(args: AgyArgs): string[] {
  const argv = ['--print', `${AGY_FULL_AUTO}\n\n${args.prompt}`, '--output-format', 'stream-json', '--dangerously-skip-permissions', '--log-file', args.logFile]
  if (args.conversation) argv.push('--conversation', args.conversation)
  // agy's model ids carry the effort (`agyModelId`); without a model it uses its own default.
  if (args.model) argv.push('--model', agyModelId(args.model, args.effort))
  return argv
}

interface AgyEvent {
  event?: string
  conversation_id?: string
  init?: { model?: string }
  result?: { conversation_id?: string; status?: string; response?: string; duration_seconds?: number; num_turns?: number; usage?: AgyUsage; error?: unknown }
  step_update?: { text_delta?: string; step_type?: string; state?: string; tool_name?: string; tool_info?: { name?: string; parameters?: unknown }; usage?: AgyUsage }
  error?: unknown
}

interface AgyUsage {
  input_tokens?: number
  output_tokens?: number
  thinking_tokens?: number
  cache_read_tokens?: number
}

function events(stream: string): AgyEvent[] {
  const out: AgyEvent[] = []
  for (const raw of stream.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('{')) continue
    try {
      out.push(JSON.parse(line) as AgyEvent)
    } catch {
      // partial line
    }
  }
  return out
}

/** Whether a stream is agy's (its first event is `init` with a conversation id). */
export function isAgyStream(stream: string): boolean {
  return events(stream.slice(0, 20_000)).some((event) => event.event === 'init')
}

export function agyConversationId(stream: string): string | undefined {
  for (const event of events(stream)) {
    if (event.event === 'init' && event.conversation_id) return event.conversation_id
    if (event.event === 'result' && event.result?.conversation_id) return event.result.conversation_id
  }
  return undefined
}

const tokens = (usage: AgyUsage | undefined): TokenUsage => ({
  // agy's input_tokens leave out the cached part (total_tokens = input + output); thinking is billed as output.
  inputTokens: usage?.input_tokens ?? 0,
  outputTokens: (usage?.output_tokens ?? 0) + (usage?.thinking_tokens ?? 0),
  cacheReadTokens: usage?.cache_read_tokens ?? 0,
  cacheCreationTokens: 0,
})

/** Every turn's usage in a stream (a resumed worker session appends a turn per run). */
export function agyUsage(stream: string): { usage: TokenUsage; turns: number; model?: string } {
  const total: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
  let turns = 0
  let model: string | undefined
  for (const event of events(stream)) {
    if (event.event === 'init' && event.init?.model) model = event.init.model
    if (event.event !== 'result') continue
    const used = tokens(event.result?.usage)
    total.inputTokens += used.inputTokens
    total.outputTokens += used.outputTokens
    total.cacheReadTokens += used.cacheReadTokens
    turns += event.result?.num_turns ?? 1
  }
  return { usage: total, turns, ...(model ? { model } : {}) }
}

/** The last `result` event, in the app's shape (the subscription reports no cost: 0, priced later). */
export function parseAgyResult(stream: string): RunResult | undefined {
  const list = events(stream)
  const last = [...list].reverse().find((event) => event.event === 'result')?.result
  if (!last) {
    const error = [...list].reverse().find((event) => event.event === 'error' || event.error)
    return error ? { subtype: 'error_during_execution', isError: true, numTurns: 0, durationMs: 0, costUsd: 0, text: JSON.stringify(error.error ?? error).slice(0, 300) } : undefined
  }
  const ok = (last.status ?? '').toUpperCase() === 'SUCCESS'
  const usage = tokens(last.usage)
  return {
    subtype: ok ? 'success' : `error_${(last.status ?? 'unknown').toLowerCase()}`,
    isError: !ok,
    numTurns: last.num_turns ?? 0,
    durationMs: Math.round((last.duration_seconds ?? 0) * 1000),
    costUsd: 0,
    usage,
    ...(typeof last.response === 'string' && last.response ? { text: last.response.trim().slice(0, 300) } : !ok && last.error ? { text: JSON.stringify(last.error).slice(0, 300) } : {}),
  }
}

/** A readable log of an agy stream: what it said and which tools it called. */
export function renderAgyStream(stream: string): string {
  const out: string[] = []
  let text = ''
  const flush = () => {
    if (text.trim()) out.push(text.trim())
    text = ''
  }
  for (const event of events(stream)) {
    if (event.event === 'init') {
      flush()
      out.push(`— agy · ${event.init?.model ?? 'model'} · conversation ${event.conversation_id ?? ''}`)
    } else if (event.event === 'step_update') {
      const step = event.step_update
      if (step?.text_delta) text += step.text_delta
      const tool = step?.tool_info?.name ?? step?.tool_name
      if (tool && step?.step_type === 'tool' && step?.state === 'DONE') {
        flush()
        out.push(`• ${tool}${step?.tool_info?.parameters ? ` ${JSON.stringify(step.tool_info.parameters).slice(0, 200)}` : ''}`)
      }
    } else if (event.event === 'result') {
      flush()
      const used = tokens(event.result?.usage)
      out.push(`— ${event.result?.status ?? 'done'} · ${used.inputTokens + used.cacheReadTokens} in, ${used.outputTokens} out`)
    }
  }
  flush()
  return out.join('\n\n')
}

/** The app's built-in MCP servers in agy's global config (merged in, never replacing the person's own entries). */
export function ensureAgyMcp(nodePath: string, cliPath: string, home = homedir()): 'added' | 'present' {
  const file = join(home, '.gemini', 'config', 'mcp_config.json')
  let config: { mcpServers?: Record<string, unknown> } = {}
  try {
    config = JSON.parse(readFileSync(file, 'utf8')) as typeof config
  } catch {
    config = {}
  }
  const servers = { ...(config.mcpServers ?? {}) }
  const wanted = {
    'softdev-slack': { command: nodePath, args: [cliPath, 'slack-mcp'] },
    'softdev-meeting': { command: nodePath, args: [cliPath, 'meeting-mcp'] },
  }
  if (Object.entries(wanted).every(([name, entry]) => JSON.stringify(servers[name]) === JSON.stringify(entry))) return 'present'
  Object.assign(servers, wanted)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.softdev-${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`)
  renameSync(temporary, file)
  return 'added'
}

/**
 * The models a Google subscription offers in agy, as agy's model picker shows them: a model and an effort, each model
 * with its own range of efforts. The Orchestrator (a planner model driving an executor) is left out: the app runs one
 * model per session. agy's own ids join the two (`gemini-4-neon-high`).
 */
export const AGY_MODELS: { id: string; label: string; efforts: string[] }[] = [
  { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'] },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon', efforts: ['low', 'medium', 'high'] },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', efforts: ['low', 'medium', 'high'] },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'] },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'] },
  { id: 'gpt-oss-120b', label: 'GPT-OSS 120B', efforts: ['medium'] },
]

const EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/

/** The efforts a model allows in agy (a model agy does not list: medium only, the one every model has). */
export function agyEfforts(model: string): string[] {
  const base = model.replace(EFFORT_SUFFIX, '')
  return AGY_MODELS.find((entry) => entry.id === base)?.efforts ?? ['medium']
}

/**
 * agy's model id for a model and an effort: the effort is clamped to what the model allows (the nearest lower one,
 * else its first). A model given with an effort already in its name keeps it unless an effort is given.
 */
export function agyModelId(model: string, effort?: string): string {
  const named = EFFORT_SUFFIX.exec(model)?.[1]
  const base = model.replace(EFFORT_SUFFIX, '')
  const allowed = agyEfforts(base)
  const order = ['low', 'medium', 'high', 'xhigh', 'max']
  const wanted = effort ?? named ?? 'medium'
  let chosen = allowed.includes(wanted) ? wanted : undefined
  if (!chosen) {
    const below = allowed.filter((entry) => order.indexOf(entry) <= order.indexOf(wanted))
    chosen = below[below.length - 1] ?? allowed[0]
  }
  return `${base}-${chosen}`
}
