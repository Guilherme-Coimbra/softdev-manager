import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildUnits,
  CONSOLE_UNIT,
  installService,
  OWNER_UNIT,
  serviceStatus,
  uninstallService,
  unitDir,
  type CommandResult,
  type ServiceOptions,
  type ServiceRunner,
} from '../src/core/service'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace(): string {
  const path = mkdtempSync(join(tmpdir(), 'sdm-service-'))
  roots.push(path)
  return path
}

function options(root: string, overrides: Partial<ServiceOptions> = {}): ServiceOptions {
  return {
    root,
    entry: join(root, 'app', 'dist', 'cli.js'),
    execPath: '/usr/bin/node',
    configHome: join(root, 'config'),
    pathEnv: '/usr/local/bin:/usr/bin:/bin',
    user: 'me',
    ...overrides,
  }
}

function fakeRun(outputs: Record<string, CommandResult> = {}): { run: ServiceRunner; calls: string[] } {
  const calls: string[] = []
  const run: ServiceRunner = async (command, args) => {
    const call = [command, ...args].join(' ')
    calls.push(call)
    return outputs[call] ?? { code: 0, stdout: '', stderr: '' }
  }
  return { run, calls }
}

describe('service units', () => {
  it('writes restarting units with the owner and console commands', () => {
    const root = workspace()
    const units = buildUnits(options(root))
    expect(units.owner).toContain('[Service]')
    expect(units.owner).toContain('ExecStart=/usr/bin/node ')
    expect(units.owner).toContain(`${join(root, 'app', 'dist', 'cli.js')} serve`)
    expect(units.owner).toContain('Restart=always')
    expect(units.owner).toContain('RestartSec=5')
    expect(units.owner).toContain('KillMode=process')
    expect(units.owner).toContain(`WorkingDirectory=${root}`)
    expect(units.owner).toContain(`StandardOutput=append:${join(root, 'logs', 'serve.log')}`)
    expect(units.owner).toContain('WantedBy=default.target')
    expect(units.console).toContain('console --host 127.0.0.1 --port 4319')
    expect(units.console).toContain(`StandardOutput=append:${join(root, 'logs', 'console.log')}`)
  })

  it('uses the installed wrapper and escapes a percent in PATH', () => {
    const root = workspace()
    mkdirSync(join(root, 'bin'), { recursive: true })
    writeFileSync(join(root, 'bin', 'softdev'), '#!/bin/sh\n')
    const units = buildUnits(options(root, { pathEnv: '/opt/100%node/bin:/usr/bin' }))
    expect(units.owner).toContain(`ExecStart=${join(root, 'bin', 'softdev')} serve`)
    expect(units.owner).not.toContain('/usr/bin/node ')
    expect(units.owner).toContain('/opt/100%%node/bin')
    expect(units.owner).not.toContain('/opt/100%node/bin')
  })

  it('falls back to Node when the entry is outside the installed app', () => {
    const root = workspace()
    mkdirSync(join(root, 'bin'), { recursive: true })
    writeFileSync(join(root, 'bin', 'softdev'), '#!/bin/sh\n')
    const units = buildUnits(options(root, { entry: '/repo/dist/cli.js' }))
    expect(units.owner).toContain('ExecStart=/usr/bin/node /repo/dist/cli.js serve')
  })
})

describe('service install', () => {
  it('writes both units, reloads, enables them and turns on linger', async () => {
    const root = workspace()
    const { run, calls } = fakeRun()
    const output = await installService(options(root, { run }))
    const dir = unitDir(join(root, 'config'))
    expect(existsSync(join(dir, OWNER_UNIT))).toBe(true)
    expect(existsSync(join(dir, CONSOLE_UNIT))).toBe(true)
    expect(readFileSync(join(dir, CONSOLE_UNIT), 'utf8')).toContain('Restart=always')
    expect(calls).toEqual([
      'systemctl --user daemon-reload',
      `systemctl --user enable ${OWNER_UNIT} ${CONSOLE_UNIT}`,
      'loginctl enable-linger',
    ])
    expect(output).toContain('Linger: enabled')
    expect(output).toContain(`systemctl --user start ${OWNER_UNIT} ${CONSOLE_UNIT}`)
  })

  it('reports a linger failure without failing the install', async () => {
    const root = workspace()
    const { run } = fakeRun({
      'loginctl enable-linger': { code: 1, stdout: '', stderr: 'Interactive authentication required\n' },
    })
    const output = await installService(options(root, { run }))
    expect(output).toContain('Linger: not enabled')
    expect(output).toContain('loginctl enable-linger')
  })

  it('fails when systemd cannot enable the units', async () => {
    const root = workspace()
    const { run } = fakeRun({
      [`systemctl --user enable ${OWNER_UNIT} ${CONSOLE_UNIT}`]: {
        code: 1,
        stdout: '',
        stderr: 'Failed to connect to bus: No such file or directory\n',
      },
    })
    await expect(installService(options(root, { run }))).rejects.toThrow('Failed to connect to bus')
  })
})

describe('service status and uninstall', () => {
  it('shows active, enabled and linger state', async () => {
    const root = workspace()
    const { run } = fakeRun({
      [`systemctl --user is-active ${OWNER_UNIT}`]: { code: 0, stdout: 'active\n', stderr: '' },
      [`systemctl --user is-enabled ${OWNER_UNIT}`]: { code: 0, stdout: 'enabled\n', stderr: '' },
      [`systemctl --user is-active ${CONSOLE_UNIT}`]: { code: 3, stdout: 'inactive\n', stderr: '' },
      [`systemctl --user is-enabled ${CONSOLE_UNIT}`]: { code: 0, stdout: 'enabled\n', stderr: '' },
      'loginctl show-user me -p Linger': { code: 0, stdout: 'Linger=yes\n', stderr: '' },
    })
    const output = await serviceStatus(options(root, { run }))
    expect(output).toContain(`${OWNER_UNIT.padEnd(24)} active    enabled`)
    expect(output).toContain(`${CONSOLE_UNIT.padEnd(24)} inactive  enabled`)
    expect(output).toContain('linger                   yes')
    expect(output).toContain(unitDir(join(root, 'config')))
  })

  it('shows unavailable when systemd does not answer', async () => {
    const root = workspace()
    const missing = { code: 1, stdout: '', stderr: 'Failed to connect to bus\n' }
    const { run } = fakeRun({
      [`systemctl --user is-active ${OWNER_UNIT}`]: missing,
      [`systemctl --user is-enabled ${OWNER_UNIT}`]: missing,
      [`systemctl --user is-active ${CONSOLE_UNIT}`]: missing,
      [`systemctl --user is-enabled ${CONSOLE_UNIT}`]: missing,
      'loginctl show-user me -p Linger': { code: 1, stdout: '', stderr: 'no bus\n' },
    })
    const output = await serviceStatus(options(root, { run }))
    expect(output).toContain('unavailable')
    expect(output).toContain('linger                   unknown')
  })

  it('disables, removes and reloads both units', async () => {
    const root = workspace()
    const dir = unitDir(join(root, 'config'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, OWNER_UNIT), 'owner')
    writeFileSync(join(dir, CONSOLE_UNIT), 'console')
    const { run, calls } = fakeRun()
    const output = await uninstallService(options(root, { run }))
    expect(calls).toEqual([
      `systemctl --user disable --now ${OWNER_UNIT} ${CONSOLE_UNIT}`,
      'systemctl --user daemon-reload',
    ])
    expect(existsSync(join(dir, OWNER_UNIT))).toBe(false)
    expect(existsSync(join(dir, CONSOLE_UNIT))).toBe(false)
    expect(output).toContain(`Removed ${OWNER_UNIT} and ${CONSOLE_UNIT}`)
  })
})
