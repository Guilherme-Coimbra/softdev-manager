import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** A validation error that names the offending file and key. */
export class ConfigError extends Error {
  readonly file: string
  readonly key: string

  constructor(file: string, key: string, detail: string) {
    super(`${file ? `${file}: ` : ''}${key ? `${key}: ` : ''}${detail}`)
    this.name = 'ConfigError'
    this.file = file
    this.key = key
  }
}

export const PLACEHOLDERS = ['owner', 'repo', 'number', 'stage'] as const

export const HANDOFF_VERDICTS = ['done', 'passed', 'failed', 'waiting', 'needs human action'] as const
export type Verdict = (typeof HANDOFF_VERDICTS)[number]

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export interface Stage {
  name: string
  label: string
  prompt: string
  /** Who runs it (the holder's role brief), put before whichever prompt the run uses; set at run time, never in config. */
  brief?: string
  interactive: boolean
  entersColumn?: string
  /** GitHub issue types this stage applies to; empty/absent means every type. */
  types?: string[]
  /** MCP servers this stage loads (names from the user's Claude configuration); `[]` loads none. Absent: the pipeline default, else everything configured. */
  mcp?: string[]
  /** Installed plugins to switch off for this stage (`name` or `name@marketplace`). Absent: the pipeline default. */
  disablePlugins?: string[]
  /**
   * The stages whose work this stage reviews: it never runs as whoever did them (the company's "a reviewer other than
   * the author"); see `reviewers.ts`.
   */
  reviews?: string[]
}

export interface WipConfig {
  org: string
  project: number
  statusField: string
  limitsVariable: string
  /** Names of the project's Scope and Priority fields, when they are not called that. */
  scopeField?: string
  priorityField?: string
}

export interface Pipeline {
  version: 1
  labels: {
    done: string
    /** Any of these means the issue is waiting for a person. */
    waiting: string[]
    /** A subset of `waiting` that a PM session may handle; other waits are notification-only. */
    pmWaiting: string[]
    /** Label the tool adds when it repairs a session that died without a handoff. */
    repairWaiting: string
  }
  permissionMode: string
  /** Defaults for stages that do not set their own `mcp` / `disablePlugins`. */
  mcp?: string[]
  disablePlugins?: string[]
  stages: Stage[]
  wip?: WipConfig
}

export interface Profile {
  env: Record<string, string>
  envFile?: string
  /** Parsed `envFile` values; used only for `${VAR}` substitution. */
  envFileValues?: Record<string, string>
  model?: string
  effort?: string
  /** Models offered for this profile when choosing a stage's model. */
  models?: string[]
  /** Profile name, set when loaded from the user config; keys the active-account state. */
  name?: string
  /** Named credential sets (e.g. subscriptions); the active one's `env` overrides the profile's `env`. */
  accounts?: Record<string, { env: Record<string, string> }>
  /** Switch to another account on its own when a stage reports a usage limit (default true). */
  autoSwitch?: boolean
  /** What runs the sessions: Claude Code (default) or Google's agent harness (`agy`, `agy.ts`). */
  harness?: 'claude' | 'agy'
  /** The harness executable, when not on PATH (`agy` for the agy harness). */
  command?: string
  /** A fixed-price subscription with the provider's limits, or pay-as-you-go (the app's budget applies). Default: by provider (`limits.ts`). */
  billing?: 'subscription' | 'payg'
}

/**
 * A model to continue on when another is out of quota (and no other account of its provider has room): by model, so
 * Sonnet can go to one model and Opus to another. `from.model` empty matches any model of that provider.
 */
export interface ModelFallback {
  from: { profile: string; model?: string }
  to: { profile: string; model: string; effort?: string }
}

export interface StageDefaults {
  profile?: string
  model?: string
  effort?: string
}

export interface RepoConfig {
  path: string
  pipeline?: string
}

export interface UserConfig {
  repos: RepoConfig[]
  profiles: Record<string, Profile>
  defaultProfile?: string
  stages: Record<string, StageDefaults>
  pollSeconds: number
  quietMinutes: number
  /**
   * Accepted for old configs but not enforced by the owner. A stage's retry or
   * waiting behaviour belongs to the pipeline/worker prompt, which asks for a
   * person by adding a waiting label.
   */
  maxRunsPerStage: number
  claudePath: string
  ghPath: string
  tmuxPath: string
  /** Interactive and generic sessions start with Remote Control (default true). */
  remoteControl: boolean
  /** Resume a session whose process ended mid-turn without being asked to (default true). */
  autoResume: boolean
  /** After a restart (a reboot, say), continue a stage session that was running instead of repairing the stage (default false). */
  resumeAfterRestart: boolean
  /**
   * A small decision model asked in shadow (`decisions.ts`): its answer is logged next to the app's own rule and never
   * acted on. Absent: only the rule's choices are logged.
   */
  deciderUrl?: string
  /**
   * Whether the decision model picks the tier of a job (a Slack request, a Team Manager's attention): `shadow` (the
   * default) only logs its choice; `use` starts a job it calls small as a look on the worker's small model (which hands
   * real work over), and one it calls real work straight on the normal model. It abstains when unsure: the rule stands.
   */
  tierDecider?: 'shadow' | 'use'
  /** Where a model goes when it is out of quota (`ModelFallback`), first match wins. */
  fallbacks?: ModelFallback[]
}

export interface RunSettings {
  profile: string | undefined
  model: string | undefined
  effort: string | undefined
}

type Json = Record<string, unknown>

function readJson(file: string): Json {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    throw new ConfigError(file, '', 'cannot be read')
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (err) {
    throw new ConfigError(file, '', `is not valid JSON (${(err as Error).message})`)
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigError(file, '', 'must be a JSON object')
  }
  return value as Json
}

function isObject(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function checkKeys(file: string, key: string, obj: Json, allowed: readonly string[]): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new ConfigError(file, key ? `${key}.${k}` : k, 'unknown key')
  }
}

function needString(file: string, key: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw new ConfigError(file, key, 'must be a non-empty string')
  return value
}

function optionalString(file: string, key: string, value: unknown): string | undefined {
  if (value === undefined) return undefined
  return needString(file, key, value)
}

function optionalNumber(file: string, key: string, value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ConfigError(file, key, 'must be a positive number')
  }
  return value
}

export function expandHome(path: string, home: string = homedir()): string {
  if (path === '~') return home
  if (path.startsWith('~/')) return join(home, path.slice(2))
  return path
}

function parseStage(file: string, index: number, raw: unknown): Stage {
  const key = `stages[${index}]`
  if (!isObject(raw)) throw new ConfigError(file, key, 'must be an object')
  checkKeys(file, key, raw, ['name', 'label', 'prompt', 'interactive', 'entersColumn', 'types', 'mcp', 'disablePlugins', 'reviews'])
  const name = needString(file, `${key}.name`, raw.name)
  const label = needString(file, `${key}.label`, raw.label)
  const prompt = needString(file, `${key}.prompt`, raw.prompt)
  for (const match of prompt.matchAll(/\{([^}]*)\}/g)) {
    if (!(PLACEHOLDERS as readonly string[]).includes(match[1])) {
      throw new ConfigError(file, `${key}.prompt`, `unknown placeholder {${match[1]}}`)
    }
  }
  if (raw.interactive !== undefined && typeof raw.interactive !== 'boolean') {
    throw new ConfigError(file, `${key}.interactive`, 'must be a boolean')
  }
  const stage: Stage = {
    name,
    label,
    prompt,
    interactive: raw.interactive === true,
  }
  const entersColumn = optionalString(file, `${key}.entersColumn`, raw.entersColumn)
  if (entersColumn !== undefined) stage.entersColumn = entersColumn
  if (raw.types !== undefined) {
    if (!Array.isArray(raw.types) || raw.types.some((type) => typeof type !== 'string' || !type.trim())) {
      throw new ConfigError(file, `${key}.types`, 'must be an array of issue type names')
    }
    stage.types = [...new Set((raw.types as string[]).map((type) => type.trim()))]
  }
  const mcp = optionalNameList(file, `${key}.mcp`, raw.mcp)
  if (mcp !== undefined) stage.mcp = mcp
  const disablePlugins = optionalNameList(file, `${key}.disablePlugins`, raw.disablePlugins)
  if (disablePlugins !== undefined) stage.disablePlugins = disablePlugins
  const reviews = optionalNameList(file, `${key}.reviews`, raw.reviews)
  if (reviews !== undefined) stage.reviews = reviews
  return stage
}

function optionalNameList(file: string, key: string, value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !entry.trim())) {
    throw new ConfigError(file, key, 'must be an array of names')
  }
  return [...new Set((value as string[]).map((entry) => entry.trim()))]
}

/** What a stage loads at launch: its own setting, else the pipeline default, else everything (the CLI default). */
export function launchScope(pipeline: Pipeline, stage: Stage): { mcp?: string[]; disablePlugins: string[] } {
  const mcp = stage.mcp ?? pipeline.mcp
  return { ...(mcp !== undefined ? { mcp } : {}), disablePlugins: stage.disablePlugins ?? pipeline.disablePlugins ?? [] }
}

function parseWip(file: string, raw: unknown): WipConfig {
  if (!isObject(raw)) throw new ConfigError(file, 'wip', 'must be an object')
  checkKeys(file, 'wip', raw, ['org', 'project', 'statusField', 'limitsVariable', 'scopeField', 'priorityField'])
  const org = needString(file, 'wip.org', raw.org)
  if (typeof raw.project !== 'number' || !Number.isInteger(raw.project) || raw.project <= 0) {
    throw new ConfigError(file, 'wip.project', 'must be a positive integer')
  }
  return {
    org,
    project: raw.project,
    statusField: needString(file, 'wip.statusField', raw.statusField),
    limitsVariable: needString(file, 'wip.limitsVariable', raw.limitsVariable),
    ...(raw.scopeField !== undefined ? { scopeField: needString(file, 'wip.scopeField', raw.scopeField) } : {}),
    ...(raw.priorityField !== undefined ? { priorityField: needString(file, 'wip.priorityField', raw.priorityField) } : {}),
  }
}

export function loadPipeline(file: string): Pipeline {
  const json = readJson(file)
  checkKeys(file, '', json, ['version', 'labels', 'permissionMode', 'mcp', 'disablePlugins', 'stages', 'wip'])
  if (json.version !== 1) throw new ConfigError(file, 'version', 'must be 1')

  const labels = json.labels
  if (!isObject(labels)) throw new ConfigError(file, 'labels', 'must be an object')
  checkKeys(file, 'labels', labels, ['needsHuman', 'waiting', 'pmWaiting', 'repairWaiting', 'done'])
  const labelList = (value: unknown, key: string): string[] => {
    if (value === undefined) return []
    if (typeof value === 'string' && value.trim()) return [value.trim()]
    if (Array.isArray(value) && value.every((label) => typeof label === 'string' && label.trim())) {
      return [...new Set((value as string[]).map((label) => label.trim()))]
    }
    throw new ConfigError(file, `labels.${key}`, 'must be a label or an array of labels')
  }
  const waiting = [...new Set([...labelList(labels.needsHuman, 'needsHuman'), ...labelList(labels.waiting, 'waiting')])]
  if (waiting.length === 0) throw new ConfigError(file, 'labels.waiting', 'needs at least one waiting label')
  const pmWaiting = labelList(labels.pmWaiting, 'pmWaiting')
  const notWaiting = pmWaiting.filter((label) => !waiting.includes(label))
  if (notWaiting.length > 0) {
    throw new ConfigError(file, 'labels.pmWaiting', `must be a subset of labels.waiting: ${notWaiting.join(', ')}`)
  }
  const repairWaiting =
    optionalString(file, 'labels.repairWaiting', labels.repairWaiting) ??
    (waiting.includes('waiting:human') ? 'waiting:human' : waiting[0])
  const pipeline: Pipeline = {
    version: 1,
    labels: {
      done: needString(file, 'labels.done', labels.done),
      waiting,
      pmWaiting,
      repairWaiting,
    },
    permissionMode: optionalString(file, 'permissionMode', json.permissionMode) ?? 'auto',
    stages: [],
  }
  const defaultMcp = optionalNameList(file, 'mcp', json.mcp)
  if (defaultMcp !== undefined) pipeline.mcp = defaultMcp
  const defaultPlugins = optionalNameList(file, 'disablePlugins', json.disablePlugins)
  if (defaultPlugins !== undefined) pipeline.disablePlugins = defaultPlugins

  if (!Array.isArray(json.stages)) throw new ConfigError(file, 'stages', 'must be an array')
  const names = new Set<string>()
  const labelsSeen = new Set<string>()
  json.stages.forEach((raw, index) => {
    const stage = parseStage(file, index, raw)
    const nameKey = stage.name.toLowerCase()
    if (names.has(nameKey)) throw new ConfigError(file, `stages[${index}].name`, `duplicate stage name ${stage.name}`)
    if (labelsSeen.has(stage.label)) throw new ConfigError(file, `stages[${index}].label`, `duplicate stage label ${stage.label}`)
    names.add(nameKey)
    labelsSeen.add(stage.label)
    pipeline.stages.push(stage)
  })

  pipeline.stages.forEach((stage, index) => {
    for (const reviewed of stage.reviews ?? []) {
      if (!names.has(reviewed.toLowerCase())) throw new ConfigError(file, `stages[${index}].reviews`, `unknown stage ${reviewed}`)
      if (reviewed.toLowerCase() === stage.name.toLowerCase()) throw new ConfigError(file, `stages[${index}].reviews`, 'a stage cannot review itself')
    }
  })
  if (json.wip !== undefined) pipeline.wip = parseWip(file, json.wip)
  return pipeline
}

function parseProfile(file: string, name: string, raw: unknown, home: string): Profile {
  const key = `profiles.${name}`
  if (!isObject(raw)) throw new ConfigError(file, key, 'must be an object')
  checkKeys(file, key, raw, ['env', 'envFile', 'model', 'effort', 'models', 'accounts', 'autoSwitch', 'harness', 'command', 'billing'])
  const env: Record<string, string> = {}
  if (raw.env !== undefined) {
    if (!isObject(raw.env)) throw new ConfigError(file, `${key}.env`, 'must be an object')
    for (const [k, v] of Object.entries(raw.env)) {
      if (typeof v !== 'string') throw new ConfigError(file, `${key}.env.${k}`, 'must be a string')
      env[k] = v
    }
  }
  const profile: Profile = { env, name }
  const envFile = optionalString(file, `${key}.envFile`, raw.envFile)
  if (envFile !== undefined) profile.envFile = expandHome(envFile, home)
  const model = optionalString(file, `${key}.model`, raw.model)
  if (model !== undefined) profile.model = model
  const effort = optionalString(file, `${key}.effort`, raw.effort)
  if (effort !== undefined) profile.effort = effort
  if (raw.models !== undefined) {
    if (!Array.isArray(raw.models) || raw.models.some((m) => typeof m !== 'string' || m === '')) {
      throw new ConfigError(file, `${key}.models`, 'must be an array of model names')
    }
    profile.models = raw.models as string[]
  }
  if (raw.autoSwitch !== undefined) {
    if (typeof raw.autoSwitch !== 'boolean') throw new ConfigError(file, `${key}.autoSwitch`, 'must be true or false')
    profile.autoSwitch = raw.autoSwitch
  }
  if (raw.harness !== undefined) {
    if (raw.harness !== 'claude' && raw.harness !== 'agy') throw new ConfigError(file, `${key}.harness`, 'must be "claude" or "agy"')
    profile.harness = raw.harness
  }
  if (raw.billing !== undefined) {
    if (raw.billing !== 'subscription' && raw.billing !== 'payg') throw new ConfigError(file, `${key}.billing`, 'must be "subscription" or "payg"')
    profile.billing = raw.billing
  }
  const command = optionalString(file, `${key}.command`, raw.command)
  if (command !== undefined) profile.command = expandHome(command, home)

  if (raw.accounts !== undefined) {
    if (!isObject(raw.accounts)) throw new ConfigError(file, `${key}.accounts`, 'must be an object')
    const accounts: Record<string, { env: Record<string, string> }> = {}
    for (const [accountName, account] of Object.entries(raw.accounts)) {
      const accountKey = `${key}.accounts.${accountName}`
      if (!isObject(account)) throw new ConfigError(file, accountKey, 'must be an object')
      checkKeys(file, accountKey, account, ['env'])
      const accountEnv: Record<string, string> = {}
      if (account.env !== undefined) {
        if (!isObject(account.env)) throw new ConfigError(file, `${accountKey}.env`, 'must be an object')
        for (const [k, v] of Object.entries(account.env)) {
          if (typeof v !== 'string') throw new ConfigError(file, `${accountKey}.env.${k}`, 'must be a string')
          accountEnv[k] = v
        }
      }
      accounts[accountName] = { env: accountEnv }
    }
    if (Object.keys(accounts).length > 0) profile.accounts = accounts
  }
  return profile
}

export interface LoadUserConfigOptions {
  home?: string
}

export function loadUserConfig(file: string, opts: LoadUserConfigOptions = {}): UserConfig {
  const home = opts.home ?? homedir()
  const json = readJson(file)
  checkKeys(file, '', json, [
    'repos',
    'profiles',
    'defaultProfile',
    'stages',
    'pollSeconds',
    'quietMinutes',
    'maxRunsPerStage',
    'claudePath',
    'ghPath',
    'tmuxPath',
    'remoteControl',
    'autoResume',
    'resumeAfterRestart',
    'deciderUrl',
    'tierDecider',
    'fallbacks',
  ])

  if (!Array.isArray(json.repos)) throw new ConfigError(file, 'repos', 'must be an array')
  const repos: RepoConfig[] = json.repos.map((raw, index) => {
    const key = `repos[${index}]`
    if (!isObject(raw)) throw new ConfigError(file, key, 'must be an object')
    checkKeys(file, key, raw, ['path', 'pipeline'])
    const repo: RepoConfig = { path: expandHome(needString(file, `${key}.path`, raw.path), home) }
    const pipeline = optionalString(file, `${key}.pipeline`, raw.pipeline)
    if (pipeline !== undefined) repo.pipeline = expandHome(pipeline, home)
    return repo
  })

  if (!isObject(json.profiles)) throw new ConfigError(file, 'profiles', 'must be an object')
  const profiles: Record<string, Profile> = {}
  for (const [name, raw] of Object.entries(json.profiles)) {
    profiles[name] = parseProfile(file, name, raw, home)
  }

  const defaultProfile = optionalString(file, 'defaultProfile', json.defaultProfile)
  if (defaultProfile !== undefined && !(defaultProfile in profiles)) {
    throw new ConfigError(file, 'defaultProfile', `names no profile: ${defaultProfile}`)
  }

  const stages: Record<string, StageDefaults> = {}
  if (json.stages !== undefined) {
    if (!isObject(json.stages)) throw new ConfigError(file, 'stages', 'must be an object')
    for (const [name, raw] of Object.entries(json.stages)) {
      const key = `stages.${name}`
      if (!isObject(raw)) throw new ConfigError(file, key, 'must be an object')
      checkKeys(file, key, raw, ['profile', 'model', 'effort'])
      const defaults: StageDefaults = {}
      const profile = optionalString(file, `${key}.profile`, raw.profile)
      if (profile !== undefined) defaults.profile = profile
      const model = optionalString(file, `${key}.model`, raw.model)
      if (model !== undefined) defaults.model = model
      const effort = optionalString(file, `${key}.effort`, raw.effort)
      if (effort !== undefined) defaults.effort = effort
      stages[name] = defaults
    }
  }

  const config: UserConfig = {
    repos,
    profiles,
    stages,
    pollSeconds: optionalNumber(file, 'pollSeconds', json.pollSeconds, 30),
    quietMinutes: optionalNumber(file, 'quietMinutes', json.quietMinutes, 10),
    maxRunsPerStage: optionalNumber(file, 'maxRunsPerStage', json.maxRunsPerStage, 3),
    claudePath: optionalString(file, 'claudePath', json.claudePath) ?? 'claude',
    ghPath: optionalString(file, 'ghPath', json.ghPath) ?? 'gh',
    tmuxPath: optionalString(file, 'tmuxPath', json.tmuxPath) ?? 'tmux',
    remoteControl: json.remoteControl === undefined ? true : json.remoteControl === true,
    autoResume: json.autoResume === undefined ? true : json.autoResume === true,
    resumeAfterRestart: json.resumeAfterRestart === true,
  }
  if (json.autoResume !== undefined && typeof json.autoResume !== 'boolean') {
    throw new ConfigError(file, 'autoResume', 'must be true or false')
  }
  if (json.resumeAfterRestart !== undefined && typeof json.resumeAfterRestart !== 'boolean') {
    throw new ConfigError(file, 'resumeAfterRestart', 'must be true or false')
  }
  if (json.remoteControl !== undefined && typeof json.remoteControl !== 'boolean') {
    throw new ConfigError(file, 'remoteControl', 'must be true or false')
  }
  if (defaultProfile !== undefined) config.defaultProfile = defaultProfile
  const deciderUrl = optionalString(file, 'deciderUrl', json.deciderUrl)
  if (deciderUrl) config.deciderUrl = deciderUrl
  if (json.fallbacks !== undefined) {
    if (!Array.isArray(json.fallbacks)) throw new ConfigError(file, 'fallbacks', 'must be a list')
    config.fallbacks = json.fallbacks.map((raw, index) => {
      const entry = raw as { from?: Record<string, unknown>; to?: Record<string, unknown> }
      const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
      if (!entry || !isObject(entry.from) || !isObject(entry.to) || !text(entry.from.profile) || !text(entry.to.profile) || !text(entry.to.model)) {
        throw new ConfigError(file, `fallbacks[${index}]`, 'needs from.profile, to.profile and to.model')
      }
      return {
        from: { profile: text(entry.from.profile), ...(text(entry.from.model) ? { model: text(entry.from.model) } : {}) },
        to: { profile: text(entry.to.profile), model: text(entry.to.model), ...(text(entry.to.effort) ? { effort: text(entry.to.effort) } : {}) },
      }
    })
  }
  if (json.tierDecider !== undefined) {
    if (json.tierDecider !== 'shadow' && json.tierDecider !== 'use') throw new ConfigError(file, 'tierDecider', 'must be "shadow" or "use"')
    config.tierDecider = json.tierDecider
  }
  try {
    loadedMtime.set(config, statSync(file).mtimeMs)
  } catch {
    // reloadUserConfig then treats its first look as the baseline
  }
  return config
}

export interface ResolveConfigPathOptions {
  explicit?: string | undefined
  env?: Record<string, string | undefined>
  home?: string
}

/** `$SOFTDEV_MANAGER_CONFIG` → explicit path (the VS Code setting) → `$XDG_CONFIG_HOME` → `~/.config`. */
export function resolveConfigPath(opts: ResolveConfigPathOptions = {}): string {
  const env = opts.env ?? process.env
  const home = opts.home ?? homedir()
  if (env.SOFTDEV_MANAGER_CONFIG) return env.SOFTDEV_MANAGER_CONFIG
  if (opts.explicit) return opts.explicit
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, 'softdev-manager', 'config.json')
  return join(home, '.config', 'softdev-manager', 'config.json')
}

/**
 * Parses a `KEY=VALUE` file: optional leading `export `, optional single or
 * double quotes, blank lines and `#` comments. It is parsed, never executed.
 */
export function parseEnvFile(text: string, file = ''): Record<string, string> {
  const values: Record<string, string> = {}
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim()
    if (raw === '' || raw.startsWith('#')) continue
    const line = raw.startsWith('export ') ? raw.slice('export '.length).trim() : raw
    const eq = line.indexOf('=')
    if (eq <= 0) throw new ConfigError(file, `line ${i + 1}`, 'expected KEY=VALUE')
    const key = line.slice(0, eq).trim()
    if (key === '') throw new ConfigError(file, `line ${i + 1}`, 'expected KEY=VALUE')
    let value = line.slice(eq + 1).trim()
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1)
    }
    values[key] = value
  }
  return values
}

export function loadEnvFile(path: string): Record<string, string> {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    throw new ConfigError(path, '', 'cannot be read')
  }
  return parseEnvFile(text, path)
}

function substitute(raw: string, variable: string, envFileValues: Record<string, string>, baseEnv: Record<string, string | undefined>): string {
  return raw.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    const value = envFileValues[name] ?? baseEnv[name]
    if (value === undefined) {
      throw new Error(`unresolved variable \${${name}} in the environment value of ${variable}`)
    }
    return value
  })
}

/** True when the base URL is Ollama Cloud itself rather than the local Ollama daemon. */
export function isOllamaCloudUrl(url: string | undefined): boolean {
  try {
    return new URL(url ?? '').host === 'ollama.com'
  } catch {
    return false
  }
}

const CLOUD_TAG = /:cloud(?=\[|$)/

/**
 * Ollama Cloud names models without the `:cloud` tag that the local daemon needs, so a
 * name saved from a local-daemon session (a run, a worker, an override) is rewritten
 * for a profile that talks to ollama.com. Other providers are left alone.
 */
export function modelFor(profile: Profile | undefined, model: string): string {
  return isOllamaCloudUrl(profile?.env.ANTHROPIC_BASE_URL) ? model.replace(CLOUD_TAG, '') : model
}

/**
 * The session environment: the tool's own environment without every
 * `ANTHROPIC_*` and `CLAUDE_CODE_*` variable and without `CLAUDECODE`, plus the
 * profile's `env` with `${VAR}` taken from the env file first, then the tool.
 */
export function buildEnv(
  profile: Profile | undefined,
  baseEnv: Record<string, string | undefined>,
  envFileValues: Record<string, string> = profile?.envFileValues ?? {},
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue
    if (key.startsWith('ANTHROPIC_') || key.startsWith('CLAUDE_CODE_') || key === 'CLAUDECODE') continue
    env[key] = value
  }
  if (profile) {
    for (const [key, raw] of Object.entries(profile.env)) {
      env[key] = substitute(raw, key, envFileValues, baseEnv)
    }
    if (isOllamaCloudUrl(env.ANTHROPIC_BASE_URL)) {
      for (const key of Object.keys(env)) if (/MODEL$/.test(key)) env[key] = env[key]!.replace(CLOUD_TAG, '')
    }
  }
  return env
}

/** Per-issue override → `stages.<name>` → `defaultProfile`; model and effort fall back to the profile. */
export function resolveRunSettings(
  stageName: string,
  issueOverrides: StageDefaults | undefined,
  userConfig: UserConfig,
  /** The holding collaborator's own pipeline step: it wins over the stage defaults, not over this issue's override. */
  stepDefaults?: StageDefaults,
): RunSettings {
  const stageDefaults = userConfig.stages[stageName] ?? {}
  const profile = issueOverrides?.profile ?? stepDefaults?.profile ?? stageDefaults.profile ?? userConfig.defaultProfile
  const profileConfig = profile !== undefined ? userConfig.profiles[profile] : undefined
  return {
    profile,
    model: issueOverrides?.model ?? stepDefaults?.model ?? stageDefaults.model ?? profileConfig?.model,
    effort: issueOverrides?.effort ?? stepDefaults?.effort ?? stageDefaults.effort ?? profileConfig?.effort,
  }
}

const loadedMtime = new WeakMap<UserConfig, number>()

/**
 * Applies edits to the user config file to a config object a long-running process
 * already holds, in place, so profiles, stage defaults, the default profile and the
 * timing values reach the next session without a restart. Repositories and
 * executable paths are resolved once at start and need a restart. An unreadable or
 * invalid file keeps the old values and reports the problem once per change.
 */
export function reloadUserConfig(target: UserConfig, file: string = resolveConfigPath()): { reloaded: boolean; error?: string } {
  let mtime: number
  try {
    mtime = statSync(file).mtimeMs
  } catch {
    return { reloaded: false }
  }
  const known = loadedMtime.get(target)
  loadedMtime.set(target, mtime)
  if (known === undefined || known === mtime) return { reloaded: false }
  try {
    const fresh = loadUserConfig(file)
    target.profiles = fresh.profiles
    target.stages = fresh.stages
    target.pollSeconds = fresh.pollSeconds
    target.quietMinutes = fresh.quietMinutes
    target.maxRunsPerStage = fresh.maxRunsPerStage
    target.autoResume = fresh.autoResume
    target.resumeAfterRestart = fresh.resumeAfterRestart
    if (fresh.deciderUrl === undefined) delete target.deciderUrl
    else target.deciderUrl = fresh.deciderUrl
    if (fresh.tierDecider === undefined) delete target.tierDecider
    else target.tierDecider = fresh.tierDecider
    if (fresh.fallbacks === undefined) delete target.fallbacks
    else target.fallbacks = fresh.fallbacks
    if (fresh.defaultProfile === undefined) delete target.defaultProfile
    else target.defaultProfile = fresh.defaultProfile
    return { reloaded: true }
  } catch (err) {
    return { reloaded: false, error: (err as Error).message }
  }
}

/** Where the chosen account per profile is kept: next to the user config, never in it. */
export function accountStatePath(): string {
  return join(dirname(resolveConfigPath()), 'accounts.json')
}

function readAccountState(): Record<string, string> {
  try {
    const json = JSON.parse(readFileSync(accountStatePath(), 'utf8')) as unknown
    return isObject(json) ? (json as Record<string, string>) : {}
  } catch {
    return {}
  }
}

/** The chosen account of a profile, else its first one; undefined when the profile has none. */
export function activeAccount(profile: Profile | undefined): string | undefined {
  const names = Object.keys(profile?.accounts ?? {})
  if (!profile || names.length === 0) return undefined
  const chosen = profile.name ? readAccountState()[profile.name] : undefined
  return chosen !== undefined && names.includes(chosen) ? chosen : names[0]
}

export function setActiveAccount(profile: Profile, account: string): void {
  if (!profile.name) throw new Error('profile has no name')
  if (!profile.accounts?.[account]) throw new Error(`profile ${profile.name} has no account "${account}"`)
  const file = accountStatePath()
  mkdirSync(dirname(file), { recursive: true })
  const next = { ...readAccountState(), [profile.name]: account }
  writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
}

/** The profile with its active account's env laid over its own; read at spawn time so a switch applies to the next session. */
export function withActiveAccount(profile: Profile | undefined): Profile | undefined {
  const account = activeAccount(profile)
  if (!profile || account === undefined) return profile
  return { ...profile, env: { ...profile.env, ...profile.accounts![account]!.env } }
}

export function stageByName(pipeline: Pipeline, name: string): Stage | undefined {
  return pipeline.stages.find((s) => s.name.toLowerCase() === name.toLowerCase())
}

export function stageByLabel(pipeline: Pipeline, label: string): Stage | undefined {
  return pipeline.stages.find((s) => s.label === label)
}

export function stageLabels(pipeline: Pipeline): string[] {
  return pipeline.stages.map((s) => s.label)
}

export function renderPrompt(
  prompt: string,
  vars: { owner: string; repo: string; number: number; stage: string },
): string {
  return prompt
    .replace(/\{owner\}/g, vars.owner)
    .replace(/\{repo\}/g, vars.repo)
    .replace(/\{number\}/g, String(vars.number))
    .replace(/\{stage\}/g, vars.stage)
}
