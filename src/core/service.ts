import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { dirname, join, sep } from 'node:path'

export const OWNER_UNIT = 'softdev-owner.service'
export const CONSOLE_UNIT = 'softdev-console.service'
const CONSOLE_ARGS = ['console', '--host', '127.0.0.1', '--port', '4319']

export interface CommandResult {
  code: number
  stdout: string
  stderr: string
}

export type ServiceRunner = (command: string, args: string[]) => Promise<CommandResult>

/** Runs a command and reports its exit code; `systemctl is-active` exits 3 when inactive. */
const runCommand: ServiceRunner = (command, args) =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: 15_000, env: process.env }, (error, stdout, stderr) => {
      const code = error === null ? 0 : typeof error.code === 'number' ? error.code : 1
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })

export interface ServiceOptions {
  /** The journal root; logs and the installed `bin/softdev` wrapper live here. */
  root: string
  /** Absolute path to `dist/cli.js` of the running app. */
  entry: string
  /** The Node binary running this process. */
  execPath: string
  /** `~/.config` unless XDG_CONFIG_HOME is set. */
  configHome?: string
  pathEnv?: string
  user?: string
  run?: ServiceRunner
}

export function defaultConfigHome(): string {
  return process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config')
}

export function unitDir(configHome = defaultConfigHome()): string {
  return join(configHome, 'systemd', 'user')
}

function unitValue(value: string): string {
  return value.replace(/%/g, '%%').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function unitArg(value: string): string {
  return /^[A-Za-z0-9_@+=:,./-]+$/.test(value) ? value : `"${unitValue(value)}"`
}

function servicePath(options: ServiceOptions): string {
  const parts = [
    dirname(options.execPath),
    join(homedir(), '.local', 'bin'),
    ...(options.pathEnv ?? process.env.PATH ?? '').split(':'),
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ]
  return [...new Set(parts.filter((part) => part !== ''))].join(':')
}

/** The installed wrapper keeps working if the Node path changes; a source run uses Node directly. */
function execCommand(options: ServiceOptions): { command: string; args: string[] } {
  const wrapper = join(options.root, 'bin', 'softdev')
  const installed = options.entry.startsWith(join(options.root, 'app') + sep)
  if (installed && existsSync(wrapper)) return { command: wrapper, args: [] }
  return { command: options.execPath, args: [options.entry] }
}

function unitText(options: ServiceOptions, description: string, args: string[], logName: string): string {
  const exec = execCommand(options)
  const command = [...exec.args, ...args].map(unitArg).join(' ')
  const log = join(options.root, 'logs', logName)
  return `[Unit]
Description=${description}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${options.root}
Environment="PATH=${unitValue(servicePath(options))}"
ExecStart=${unitArg(exec.command)} ${command}
Restart=always
RestartSec=5
KillMode=process
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`
}

export function buildUnits(options: ServiceOptions): { owner: string; console: string } {
  return {
    owner: unitText(options, 'SoftDev factory owner', ['serve'], 'serve.log'),
    console: unitText(options, 'SoftDev factory console', CONSOLE_ARGS, 'console.log'),
  }
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? ''
}

async function must(run: ServiceRunner, command: string, args: string[]): Promise<void> {
  const result = await run(command, args)
  if (result.code !== 0) {
    const detail = firstLine(result.stderr) || `exit ${result.code}`
    throw new Error(`${command} ${args.join(' ')} failed: ${detail}`)
  }
}

export async function installService(options: ServiceOptions): Promise<string> {
  const run = options.run ?? runCommand
  const dir = unitDir(options.configHome)
  await mkdir(dir, { recursive: true })
  await mkdir(join(options.root, 'logs'), { recursive: true })
  const units = buildUnits(options)
  await writeFile(join(dir, OWNER_UNIT), units.owner)
  await writeFile(join(dir, CONSOLE_UNIT), units.console)
  await must(run, 'systemctl', ['--user', 'daemon-reload'])
  await must(run, 'systemctl', ['--user', 'enable', OWNER_UNIT, CONSOLE_UNIT])
  const linger = await run('loginctl', ['enable-linger'])
  const user = options.user ?? process.env.USER ?? userInfo().username
  const lingerLine =
    linger.code === 0
      ? 'Linger: enabled (the units keep running without a terminal)'
      : `Linger: not enabled — run \`sudo loginctl enable-linger ${user}\` yourself (${firstLine(linger.stderr) || `exit ${linger.code}`})`
  return [
    `Installed systemd user units in ${dir}:`,
    `  ${OWNER_UNIT}`,
    `  ${CONSOLE_UNIT}`,
    `Enabled: ${OWNER_UNIT}, ${CONSOLE_UNIT}`,
    lingerLine,
    'Next: stop any owner/console started by hand, then run:',
    `  systemctl --user start ${OWNER_UNIT} ${CONSOLE_UNIT}`,
  ].join('\n')
}

function stateOf(result: CommandResult): string {
  const text = firstLine(result.stdout)
  if (text !== '') return text
  return result.code === 0 ? 'unknown' : 'unavailable'
}

export async function serviceStatus(options: ServiceOptions): Promise<string> {
  const run = options.run ?? runCommand
  const user = options.user ?? process.env.USER ?? userInfo().username
  const rows: string[] = []
  for (const unit of [OWNER_UNIT, CONSOLE_UNIT]) {
    const active = stateOf(await run('systemctl', ['--user', 'is-active', unit]))
    const enabled = stateOf(await run('systemctl', ['--user', 'is-enabled', unit]))
    rows.push(`${unit.padEnd(24)} ${active.padEnd(9)} ${enabled}`)
  }
  const linger = await run('loginctl', ['show-user', user, '-p', 'Linger'])
  const lingerValue = linger.stdout.trim().replace(/^Linger=/, '') || 'unknown'
  rows.push(`${'linger'.padEnd(24)} ${lingerValue}`)
  rows.push(`${'units'.padEnd(24)} ${unitDir(options.configHome)}`)
  return rows.join('\n')
}

export async function uninstallService(options: ServiceOptions): Promise<string> {
  const run = options.run ?? runCommand
  const dir = unitDir(options.configHome)
  await run('systemctl', ['--user', 'disable', '--now', OWNER_UNIT, CONSOLE_UNIT])
  await rm(join(dir, OWNER_UNIT), { force: true })
  await rm(join(dir, CONSOLE_UNIT), { force: true })
  await run('systemctl', ['--user', 'daemon-reload'])
  return `Removed ${OWNER_UNIT} and ${CONSOLE_UNIT} from ${dir}. Linger is unchanged.`
}
