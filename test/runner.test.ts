import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Journal } from '../src/core/journal'
import { findSessionPid, FULL_AUTO_SYSTEM_PROMPT, runProcessAlive, Runner } from '../src/core/runner'
import type { IssueRef } from '../src/core/journal'
import type { RunMeta } from '../src/core/status'
import { loadUserConfig, setActiveAccount, type Stage } from '../src/core/config'
import { FAKE_TMUX, makeWorld, waitUntil, type World } from './helpers'

const ref: IssueRef = { owner: 'o', repo: 'r', number: 42 }

let world: World
let journal: Journal
let runner: Runner

function setup(): void {
  world = makeWorld()
  journal = new Journal(world.journalRoot)
  runner = new Runner({ claudePath: world.claudePath, journal })
}

function stageOf(name: string): Stage {
  const stage = world.pipeline().stages.find((s) => s.name === name)
  if (!stage) throw new Error(`no stage ${name}`)
  return stage
}

async function waitForExit(meta: { pid?: number; sessionId: string }): Promise<void> {
  await waitUntil(async () => !(await runner.isAlive({ ...meta, runId: 'x', kind: 'headless', cwd: '', name: '', startedAt: '' })))
}

afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.ANTHROPIC_MODEL
  delete process.env.MISSING_VAR
  world?.cleanup()
})

describe('S5.0 session-id liveness', () => {
  it('finds an interactive session by id when the run has no pid', async () => {
    const sessionId = `sdm-test-${Date.now()}-${Math.random()}`
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)', sessionId], { stdio: 'ignore' })
    try {
      await waitUntil(async () => (await findSessionPid(sessionId)) !== undefined)
      expect(await runProcessAlive({ sessionId })).toBe(true)
    } finally {
      child.kill('SIGKILL')
    }
    await waitUntil(async () => (await findSessionPid(sessionId)) === undefined)
    expect(await runProcessAlive({ sessionId })).toBe(false)
  })
})

describe('S5.0 login environment', () => {
  it('uses the login PATH while keeping explicit process overrides', () => {
    world = makeWorld()
    const isolated = new Runner({
      claudePath: world.claudePath,
      journal: new Journal(world.journalRoot),
      baseEnv: { PATH: '/minimal', XDG_DATA_HOME: '/test-data', CUSTOM: 'base' },
      loginEnv: { PATH: '/login/bin:/usr/bin', LOGIN_ONLY: 'yes', CUSTOM: 'login' },
    })
    const env = isolated.sessionEnv(undefined)
    expect(env.PATH).toBe('/login/bin:/usr/bin')
    expect(env.LOGIN_ONLY).toBe('yes')
    expect(env.XDG_DATA_HOME).toBe('/test-data')
    expect(env.CUSTOM).toBe('base')
  })
})

describe('resuming with another account', () => {
  it('a resumed session runs with the key of the account chosen now', () => {
    world = makeWorld()
    const dir = join(world.journalRoot, 'resume-config')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'config.json')
    const secrets = join(dir, 'secrets')
    writeFileSync(secrets, "export K_MAIN='key-main'\nexport K_SECOND='key-second'\n")
    writeFileSync(
      file,
      JSON.stringify({
        repos: [],
        profiles: {
          ollama: {
            envFile: secrets,
            accounts: { main: { env: { ANTHROPIC_AUTH_TOKEN: '${K_MAIN}' } }, second: { env: { ANTHROPIC_AUTH_TOKEN: '${K_SECOND}' } } },
          },
        },
      }),
    )
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = file
    try {
      const profile = loadUserConfig(file).profiles.ollama!
      const meta = { sessionId: 'abc', cwd: dir } as RunMeta
      const token = (): string | undefined => new Runner({
        claudePath: world!.claudePath,
        journal: new Journal(world!.journalRoot),
        baseEnv: {},
        loginEnv: {},
      }).resumeCommand(meta, profile).env.ANTHROPIC_AUTH_TOKEN
      expect(token()).toBe('key-main')
      setActiveAccount(profile, 'second')
      expect(token()).toBe('key-second')
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })
})

describe('launch scope (what a stage loads)', () => {
  it('LS1 adds nothing unless the pipeline asks for it', () => {
    setup()
    const command = runner.interactiveCommand('sid', { ref, repoPath: world.repoPath, pipeline: world.pipeline(), stage: stageOf('Test'), profile: { env: {} } })
    expect(command.argv).not.toContain('--strict-mcp-config')
    expect(command.argv).not.toContain('--settings')
  })

  it('LS2 mcp [] loads no servers and disablePlugins writes a settings override', () => {
    setup()
    const pipeline = { ...world.pipeline(), mcp: [], disablePlugins: ['figma'] }
    const configDir = join(world.journalRoot, 'claude-config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'figma@market': true, 'other@market': true } }))
    const command = runner.interactiveCommand('sid', { ref, repoPath: world.repoPath, pipeline, stage: stageOf('Test'), profile: { env: { CLAUDE_CONFIG_DIR: configDir } } })
    expect(command.argv).toContain('--strict-mcp-config')
    expect(command.argv).not.toContain('--mcp-config')
    const settings = command.argv[command.argv.indexOf('--settings') + 1]
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({ enabledPlugins: { 'figma@market': false } })
  })

  it('LS3 a stage can load one named server, copied from the Claude configuration', () => {
    setup()
    const configDir = join(world.journalRoot, 'claude-config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(join(configDir, '.claude.json'), JSON.stringify({ mcpServers: { notion: { type: 'http', url: 'https://x' }, figma: { type: 'http', url: 'https://y' } } }))
    const stage = { ...stageOf('Test'), mcp: ['notion'] }
    const command = runner.interactiveCommand('sid', { ref, repoPath: world.repoPath, pipeline: world.pipeline(), stage, profile: { env: { CLAUDE_CONFIG_DIR: configDir } } })
    const file = command.argv[command.argv.indexOf('--mcp-config') + 1]
    expect(command.argv).toContain('--strict-mcp-config')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ mcpServers: { notion: { type: 'http', url: 'https://x' } } })
  })

  it('LS5 PM/advisor sessions follow the factory pm.json launch scope', () => {
    setup()
    const generic = () => runner.genericCommand('sid', { cwd: world.repoPath, name: 'PM', profile: { env: {} } })
    expect(generic().argv).not.toContain('--strict-mcp-config')
    mkdirSync(world.journalRoot, { recursive: true })
    writeFileSync(join(world.journalRoot, 'pm.json'), JSON.stringify({ version: 1, mcp: [], disablePlugins: ['figma@market'] }))
    const argv = generic().argv
    expect(argv).toContain('--strict-mcp-config')
    expect(JSON.parse(readFileSync(argv[argv.indexOf('--settings') + 1], 'utf8'))).toEqual({ enabledPlugins: { 'figma@market': false } })
  })

  it('LS6 an Advisor session has no built-in tools, no Slack and no MCP server but the meeting', () => {
    setup()
    mkdirSync(world.journalRoot, { recursive: true })
    writeFileSync(join(world.journalRoot, 'pm.json'), JSON.stringify({ version: 1, mcp: ['notion'] }))
    const argv = runner.genericCommand('sid', { cwd: world.repoPath, name: 'Meeting', profile: { env: {} }, launch: { worker: 'acme-advisor-mary', meeting: { id: 'm-1', participant: 'acme-advisor-mary' }, isolated: true } }).argv
    expect(argv[argv.indexOf('--tools') + 1]).toBe('')
    // the list-taking flags (--tools, --mcp-config) end before the prompt, or they would read it as theirs
    const withPrompt = runner.genericCommand('sid', { cwd: world.repoPath, name: 'Meeting', profile: { env: {} }, prompt: 'Hello', launch: { meeting: { id: 'm-1', participant: 'x' }, isolated: true } }).argv
    expect(withPrompt.slice(-2)).toEqual(['--', 'Hello'])
    const web = runner.genericCommand('sid', { cwd: world.repoPath, name: 'Meeting', profile: { env: {} }, launch: { meeting: { id: 'm-1', participant: 'x' }, isolated: true, web: true } }).argv
    expect(web[web.indexOf('--tools') + 1]).toBe('WebSearch,WebFetch')
    expect(argv).toContain('--strict-mcp-config')
    expect(Object.keys(JSON.parse(readFileSync(argv[argv.indexOf('--mcp-config') + 1], 'utf8')).mcpServers)).toEqual(['softdev-meeting'])
  })

  it('LS7 sessions start without the Claude Code memory a person keeps for the same folder', () => {
    setup()
    expect(runner.genericCommand('sid', { cwd: world.repoPath, name: 'PM', profile: { env: {} } }).env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1')
    expect(runner.sessionEnv({ env: {} }).CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1')
  })

  it('LS4 a server that is not configured stops the launch with a clear message', () => {
    setup()
    const configDir = join(world.journalRoot, 'claude-config-empty')
    mkdirSync(configDir, { recursive: true })
    const stage = { ...stageOf('Test'), mcp: ['no-such-server-xyz'] }
    expect(() =>
      runner.interactiveCommand('sid', { ref, repoPath: world.repoPath, pipeline: world.pipeline(), stage, profile: { env: { CLAUDE_CONFIG_DIR: configDir } } }),
    ).toThrow(/no-such-server-xyz.*not configured/)
  })
})

describe('S5.1 startHeadless argv', () => {
  it('S5.1 spawns exactly the argv of SPEC §7.2, in the repo folder, with stdin closed', async () => {
    setup()
    world.setScenario({ steps: [] })
    const meta = await runner.startHeadless({
      ref,
      repoPath: world.repoPath,
      pipeline: world.pipeline(),
      stage: stageOf('Test'),
      profileName: 'claude',
      profile: { env: {} },
      model: 'sonnet',
      effort: 'high',
    })
    await waitUntil(() => world.records().length === 1)
    const record = world.records()[0]
    expect(record.argv).toEqual([
      '-p',
      'Test r#42 following docs/agents/pipeline.md',
      '--output-format',
      'stream-json',
      '--verbose',
      '--session-id',
      meta.sessionId,
      '--permission-mode',
      'auto',
      '--permission-prompts',
      'none',
      '-n',
      'r#42 Test',
      '--model',
      'sonnet',
      '--effort',
      'high',
    ])
    expect(record.cwd).toBe(world.repoPath)
    expect(record.stdin).toBe('eof')
    await waitForExit(meta)
  })

  it('S5.1 omits --model and --effort when they are unset', async () => {
    setup()
    world.setScenario({ steps: [] })
    const meta = await runner.startHeadless({
      ref,
      repoPath: world.repoPath,
      pipeline: world.pipeline(),
      stage: stageOf('Test'),
      profileName: 'claude',
      profile: { env: {} },
    })
    await waitUntil(() => world.records().length === 1)
    const argv = world.records()[0].argv
    expect(argv).not.toContain('--model')
    expect(argv).not.toContain('--effort')
    await waitForExit(meta)
  })
})

describe('S5.2 session environment', () => {
  it('S5.2 the profile environment is used and ANTHROPIC_* of the tool does not leak', async () => {
    setup()
    process.env.ANTHROPIC_API_KEY = 'leaked-token'
    process.env.ANTHROPIC_MODEL = 'leaked-model'
    world.setScenario({ steps: [] })
    const meta = await runner.startHeadless({
      ref,
      repoPath: world.repoPath,
      pipeline: world.pipeline(),
      stage: stageOf('Test'),
      profileName: 'deepseek',
      profile: world.config().profiles.deepseek,
    })
    await waitUntil(() => world.records().length === 1)
    const env = world.records()[0].env
    expect(env.ANTHROPIC_BASE_URL).toBe('https://api.deepseek.com/anthropic')
    expect(env.ANTHROPIC_MODEL).toBe('deepseek-flash[1m]')
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    await waitForExit(meta)
  })
})

describe('S5.3/S5.4 finishing a run', () => {
  it('S5.3 writes the stream verbatim and fills pid, endedAt, exitCode, result and denials', async () => {
    setup()
    const longInput = { command: 'x'.repeat(1000) }
    world.setScenario({
      steps: [{ removeLabel: 'agent:ready-to-test' }, { addLabel: 'agent:ready-to-test-review' }],
      result: {
        costUsd: 0.12,
        usage: {
          input_tokens: 1200,
          output_tokens: 300,
          cache_read_input_tokens: 4000,
          cache_creation_input_tokens: 500,
        },
        modelUsage: {
          'model-a': {
            inputTokens: 1200,
            outputTokens: 300,
            cacheReadInputTokens: 4000,
            cacheCreationInputTokens: 500,
            costUSD: 0.12,
          },
        },
        permissionDenials: [{ tool_name: 'Bash', tool_use_id: 't1', tool_input: longInput }],
      },
    })
    const meta = await runner.startHeadless({
      ref,
      repoPath: world.repoPath,
      pipeline: world.pipeline(),
      stage: stageOf('Test'),
      profileName: 'claude',
      profile: { env: {} },
    })
    expect(meta.pid).toBeGreaterThan(0)
    await waitForExit(meta)

    const stream = await journal.readStream(ref, meta.runId)
    const lines = stream.trim().split('\n')
    expect(lines).toHaveLength(4)
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow()
    expect(JSON.parse(lines[0])).toMatchObject({ type: 'system', subtype: 'init', session_id: meta.sessionId })
    expect(JSON.parse(lines[3])).toMatchObject({ type: 'result', subtype: 'success' })

    const finished = await runner.finish(meta, ref)
    expect(finished.endedAt).toBeDefined()
    expect(finished.exitCode).toBe(0)
    expect(finished.result).toEqual({
      subtype: 'success',
      isError: false,
      numTurns: 1,
      durationMs: 100,
      costUsd: 0.12,
      usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 4000, cacheCreationTokens: 500 },
      modelUsage: {
        'model-a': {
          inputTokens: 1200,
          outputTokens: 300,
          cacheReadTokens: 4000,
          cacheCreationTokens: 500,
          costUsd: 0.12,
        },
      },
      text: 'done',
    })
    expect(finished.permissionDenials).toHaveLength(1)
    expect(finished.permissionDenials?.[0].tool).toBe('Bash')
    expect(finished.permissionDenials?.[0].input).toHaveLength(500)
  })

  it('S5.4 no result line and exit code 1 leaves result undefined', async () => {
    setup()
    world.setScenario({ result: null, exitCode: 1 })
    const meta = await runner.startHeadless({
      ref,
      repoPath: world.repoPath,
      pipeline: world.pipeline(),
      stage: stageOf('Test'),
      profileName: 'claude',
      profile: { env: {} },
    })
    await waitForExit(meta)
    const finished = await runner.finish(meta, ref)
    expect(finished.result).toBeUndefined()
    expect(finished.exitCode).toBe(1)
  })
})

describe('S5.5 isAlive', () => {
  it('S5.5 true while the process lives, false after it is killed, false without the session id', async () => {
    setup()
    world.setScenario({ hang: true })
    const meta = await runner.startHeadless({
      ref,
      repoPath: world.repoPath,
      pipeline: world.pipeline(),
      stage: stageOf('Test'),
      profileName: 'claude',
      profile: { env: {} },
    })
    await waitUntil(() => runner.isAlive(meta))
    expect(await runner.isAlive(meta)).toBe(true)

    expect(await runner.isAlive({ ...meta, pid: process.pid })).toBe(false)

    process.kill(meta.pid as number, 'SIGTERM')
    await waitUntil(async () => !(await runner.isAlive(meta)))
    expect(await runner.isAlive(meta)).toBe(false)
  })
})

describe('S5.6 stop', () => {
  it('S5.6 sends SIGTERM, sets stoppedByUser and the run finishes', async () => {
    setup()
    world.setScenario({ hang: true })
    const meta = await runner.startHeadless({
      ref,
      repoPath: world.repoPath,
      pipeline: world.pipeline(),
      stage: stageOf('Test'),
      profileName: 'claude',
      profile: { env: {} },
    })
    await waitUntil(() => runner.isAlive(meta))
    const stopped = await runner.stop(meta, ref)
    expect(stopped.stoppedByUser).toBe(true)
    await waitUntil(async () => !(await runner.isAlive(meta)))
    const finished = await runner.finish(meta, ref)
    expect(finished.endedAt).toBeDefined()
    expect(finished.stoppedByUser).toBe(true)
  })
})

describe('S5.7 interactive, generic and resume commands', () => {
  it('S5.7 interactiveCommand has no -p and no --permission-prompts', () => {
    setup()
    const command = runner.interactiveCommand('sid-1', {
      ref,
      repoPath: world.repoPath,
      pipeline: world.pipeline(),
      stage: stageOf('Prepare'),
      profileName: 'deepseek',
      profile: { env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic' } },
      model: 'm',
      effort: 'high',
    })
    expect(command.argv).toEqual([
      '--session-id',
      'sid-1',
      '--permission-mode',
      'auto',
      '-n',
      'r#42 Prepare',
      '--model',
      'm',
      '--effort',
      'high',
      '--',
      'Prepare r#42 following docs/agents/prepare.md',
    ])
    expect(command.argv).not.toContain('-p')
    expect(command.argv).not.toContain('--permission-prompts')
    expect(command.cwd).toBe(world.repoPath)
    expect(command.env.ANTHROPIC_BASE_URL).toBe('https://api.deepseek.com/anthropic')
  })

  it('S5.7 genericCommand has no stage, prompt or permission mode', () => {
    setup()
    const command = runner.genericCommand('sid-2', {
      cwd: '/some/folder',
      name: 'adr discussion',
      profileName: 'claude',
      profile: { env: {} },
    })
    expect(command.argv).toEqual(['--session-id', 'sid-2', '-n', 'adr discussion'])
    expect(command.argv).not.toContain('--permission-mode')
    expect(command.argv).not.toContain('--append-system-prompt')
    expect(command.argv).not.toContain('--disallowedTools')
    expect(command.cwd).toBe('/some/folder')
  })

  it('S5.7 full-auto genericCommand cannot stop on a question', () => {
    setup()
    const command = runner.genericCommand('sid-2', {
      cwd: '/some/folder',
      name: 'PM · r#42',
      profileName: 'claude',
      profile: { env: {} },
      permissionMode: 'bypassPermissions',
    })
    expect(command.argv).toContain('--permission-mode')
    expect(command.argv).toContain('bypassPermissions')
    expect(command.argv).toContain('--append-system-prompt')
    expect(command.argv).toContain(FULL_AUTO_SYSTEM_PROMPT)
    expect(FULL_AUTO_SYSTEM_PROMPT).toContain('Never ask for confirmation')
    expect(FULL_AUTO_SYSTEM_PROMPT).toContain('rules of the repository')
    expect(command.argv).toContain('--disallowedTools')
    expect(command.argv).toContain('AskUserQuestion')
  })

  it('S5.7 resumeCommand reopens the session in the run cwd with its profile environment', () => {
    setup()
    const command = runner.resumeCommand(
      {
        runId: '20261111T093000Z-test',
        kind: 'headless',
        stage: 'Test',
        sessionId: 'sid-3',
        cwd: '/repo',
        name: 'r#42 Test',
        startedAt: '2026-11-11T09:30:00.000Z',
        profile: 'deepseek',
      },
      { env: { ANTHROPIC_MODEL: 'model-x' } },
    )
    expect(command.argv).toEqual(['--resume', 'sid-3'])
    expect(command.cwd).toBe('/repo')
    expect(command.env.ANTHROPIC_MODEL).toBe('model-x')
  })
})

describe('S5.8 unresolved environment variables', () => {
  it('S5.8 spawns nothing, leaves no run directory and names the variable', async () => {
    setup()
    world.setScenario({ steps: [] })
    await expect(
      runner.startHeadless({
        ref,
        repoPath: world.repoPath,
        pipeline: world.pipeline(),
        stage: stageOf('Test'),
        profileName: 'broken',
        profile: { env: { ANTHROPIC_AUTH_TOKEN: '${MISSING_VAR}' } },
      }),
    ).rejects.toThrow(/MISSING_VAR/)
    const { runs } = await journal.listRuns(ref)
    expect(runs).toEqual([])
    expect(world.records()).toEqual([])
  })
})

describe('D1 detached interactive sessions', () => {
  it('D1 starts Prepare in tmux with Remote Control, its environment and a live pid', async () => {
    setup()
    world.setScenario({ hang: true })
    const detached = new Runner({ claudePath: world.claudePath, tmuxPath: FAKE_TMUX, journal, remoteControl: true })
    let pid: number | undefined
    try {
      const { meta } = await detached.startDetachedInteractive({
        ref,
        repoPath: world.repoPath,
        pipeline: world.pipeline(),
        stage: stageOf('Prepare'),
        profileName: 'claude',
        profile: { env: { ANTHROPIC_MODEL: 'profile-model' } },
        model: 'opus',
        effort: 'medium',
      })
      pid = meta.pid
      expect(pid).toBeGreaterThan(0)
      await waitUntil(() => world.records().length === 1)
      expect(world.records()[0]).toMatchObject({
        cwd: world.repoPath,
        env: { ANTHROPIC_MODEL: 'profile-model' },
      })
      expect(world.records()[0].argv).toEqual([
        '--session-id', meta.sessionId,
        '--permission-mode', 'auto',
        '-n', 'r#42 Prepare',
        '--model', 'opus',
        '--effort', 'medium',
        '--remote-control', 'r#42 Prepare',
        '--', 'Prepare r#42 following docs/agents/prepare.md',
      ])
      expect(await detached.isAlive(meta)).toBe(true)
    } finally {
      if (pid !== undefined) {
        try { process.kill(pid, 'SIGTERM') } catch { /* already ended */ }
      }
    }
  })
})

describe('R3 a session that cannot be spawned', () => {
  it('R3 rejects naming the executable and leaves the run ended', async () => {
    setup()
    const broken = new Runner({ claudePath: '/nonexistent/claude', journal, baseEnv: {} })
    await expect(
      broken.startHeadless({ ref, repoPath: world.repoPath, pipeline: world.pipeline(), stage: stageOf('Test') }),
    ).rejects.toThrow(/nonexistent\/claude/)
    const { runs } = await journal.listRuns(ref)
    expect(runs).toHaveLength(1)
    expect(runs[0].endedAt).toBeDefined()
  })
})

describe('R7 Remote Control', () => {
  const request = (profile: { env: Record<string, string> }) => ({
    ref,
    repoPath: '/repo',
    pipeline: world.pipeline(),
    stage: stageOf('Prepare'),
    profile,
  })

  it('R7 interactive and generic sessions get --remote-control with their name on the claude.ai login', () => {
    setup()
    const remote = new Runner({ claudePath: world.claudePath, journal, remoteControl: true })
    const interactive = remote.interactiveCommand('sid', request({ env: {} })).argv
    expect(interactive[interactive.indexOf('--remote-control') + 1]).toBe('r#42 Prepare')
    expect(interactive[interactive.length - 1]).toBe('Prepare r#42 following docs/agents/prepare.md')
    expect(remote.genericCommand('sid', { cwd: '/x', name: 'adr talk', profile: { env: {} } }).argv).toEqual([
      '--session-id', 'sid', '-n', 'adr talk', '--remote-control', 'adr talk',
    ])
  })

  it('R7 a profile on another API, or remoteControl off, gets none', () => {
    setup()
    const remote = new Runner({ claudePath: world.claudePath, journal, remoteControl: true })
    expect(remote.interactiveCommand('sid', request({ env: { ANTHROPIC_BASE_URL: 'https://x' } })).argv).not.toContain('--remote-control')
    expect(runner.interactiveCommand('sid', request({ env: {} })).argv).not.toContain('--remote-control')
  })
})

describe('agy profiles (Google agent harness)', () => {
  const FAKE_AGY = new URL('./fakes/agy.mjs', import.meta.url).pathname
  const records = (): { argv: string[]; cwd: string; env: Record<string, string> }[] => {
    try {
      return JSON.parse(readFileSync(process.env.FAKE_AGY_RECORD as string, 'utf8'))
    } catch {
      return []
    }
  }
  const agy = { env: {}, harness: 'agy' as const, command: FAKE_AGY }

  it('runs a stage with agy in print mode, reads its result and conversation, and resumes it', async () => {
    setup()
    process.env.FAKE_AGY_RECORD = join(world.root, 'agy-record.json')
    const meta = await runner.startHeadless({ ref, repoPath: world.repoPath, pipeline: world.pipeline(), stage: stageOf('Test'), profileName: 'google', profile: agy, model: 'gemini-4-argon-medium' })
    expect(meta.harness).toBe('agy')
    await waitUntil(() => records().length === 1)
    const [first] = records()
    expect(first.argv.slice(0, 1)).toEqual(['--print'])
    expect(first.argv[1]).toContain('Test r#42 following docs/agents/pipeline.md')
    expect(first.argv).toContain('--dangerously-skip-permissions')
    expect(first.argv[first.argv.indexOf('--model') + 1]).toBe('gemini-4-argon-medium')
    expect(first.argv[first.argv.indexOf('--log-file') + 1]).toContain(meta.sessionId)
    expect(first.cwd).toBe(world.repoPath)
    await waitForExit(meta)
    const done = await runner.finish(meta, ref)
    expect(done).toMatchObject({ conversationId: 'conv-1', result: { subtype: 'success', numTurns: 2, usage: { inputTokens: 1000, outputTokens: 60, cacheReadTokens: 9000 } } })
    const again = await runner.startHeadless({ ref, repoPath: world.repoPath, pipeline: world.pipeline(), stage: stageOf('Test'), profileName: 'google', profile: agy, resume: { runId: meta.runId, sessionId: meta.sessionId } })
    await waitUntil(() => records().length === 2)
    expect(records()[1].argv[records()[1].argv.indexOf('--conversation') + 1]).toBe('conv-1')
    await waitForExit(again)
    delete process.env.FAKE_AGY_RECORD
  })

  it('runs a worker session as one agy turn in tmux, telling the app tools which worker it is', async () => {
    setup()
    process.env.FAKE_AGY_RECORD = join(world.root, 'agy-record.json')
    const detached = new Runner({ claudePath: world.claudePath, tmuxPath: FAKE_TMUX, journal })
    const { meta } = await detached.startDetachedGeneric({ cwd: world.repoPath, name: 'TM · request', profileName: 'google', profile: agy, model: 'gemini-3.8-flash-low', launch: { worker: 'acme-manager', look: 'abc123' }, prompt: 'Look at o/r#42' })
    expect(meta.harness).toBe('agy')
    await waitUntil(() => records().length === 1)
    expect(records()[0].env).toMatchObject({ SOFTDEV_WORKER: 'acme-manager', SOFTDEV_LOOK: 'abc123' })
    await waitUntil(() => readFileSync(detached.agyStreamPath(meta.runId), 'utf8').includes('"event":"result"'))
    const { meta: next } = await detached.startDetachedGeneric({ cwd: world.repoPath, name: 'TM · request', profileName: 'google', profile: agy, launch: { worker: 'acme-manager' }, resume: { runId: meta.runId, sessionId: meta.sessionId, message: 'Ray replied: yes' } })
    await waitUntil(() => records().length === 2)
    expect(next.conversationId).toBe('conv-1')
    expect(records()[1].argv[1]).toContain('Ray replied: yes')
    // An Advisor on agy runs in its own folder with the meeting and Notion tools, and no worker identity (no Slack).
    mkdirSync(join(world.root, 'advisors', 'acme'), { recursive: true })
    const advisor = await detached.startDetachedGeneric({ cwd: join(world.root, 'advisors', 'acme'), name: 'Advisor', profileName: 'google', profile: agy, launch: { isolated: true, meeting: { id: 'm', participant: 'a' } } })
    await waitUntil(() => records().length === 3)
    expect(records()[2].env).toMatchObject({ SOFTDEV_MEETING: 'm', SOFTDEV_PARTICIPANT: 'a' })
    expect(records()[2].env.SOFTDEV_WORKER).toBeUndefined()
    expect(advisor.meta.cwd).toBe(join(world.root, 'advisors', 'acme'))
    delete process.env.FAKE_AGY_RECORD
  })
})
