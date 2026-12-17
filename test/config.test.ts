import { describe, expect, it } from 'vitest'
import { makeWorld } from './helpers'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ConfigError,
  activeAccount,
  buildEnv,
  setActiveAccount,
  withActiveAccount,
  launchScope,
  loadPipeline,
  loadUserConfig,
  modelFor,
  parseEnvFile,
  reloadUserConfig,
  renderPrompt,
  resolveConfigPath,
  resolveRunSettings,
  type UserConfig,
} from '../src/core/config'

const ACME = new URL('../examples/acme.pipeline.json', import.meta.url).pathname

function tempFile(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'sdm-config-'))
  const file = join(dir, name)
  writeFileSync(file, content)
  return file
}

function acmeJson(): Record<string, unknown> {
  return JSON.parse(readFileSync(ACME, 'utf8')) as Record<string, unknown>
}

function writePipeline(mutate: (p: any) => void): string {
  const p = acmeJson()
  mutate(p)
  return tempFile('pipeline.json', JSON.stringify(p, null, 2))
}

function catchConfig(fn: () => unknown): ConfigError {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError)
    return err as ConfigError
  }
  throw new Error('expected a ConfigError')
}

describe('S2.1 load the example pipeline', () => {
  it('S2.1 loads examples/acme.pipeline.json', () => {
    const pipeline = loadPipeline(ACME)
    expect(pipeline.version).toBe(1)
    expect(pipeline.labels).toEqual({
      done: 'ready-for-human-review',
      waiting: ['needs-human-action'],
      pmWaiting: [],
      repairWaiting: 'needs-human-action',
    })
    expect(pipeline.permissionMode).toBe('auto')
    expect(pipeline.stages.map((s) => s.name)).toEqual([
      'Prepare',
      'Test',
      'Test review',
      'Implement',
      'Implementation review',
      'Final review',
      'Investigate',
    ])
    expect(pipeline.stages.map((s) => s.label)).toEqual([
      'agent:ready-to-prepare',
      'agent:ready-to-test',
      'agent:ready-to-test-review',
      'agent:ready-to-implement',
      'agent:ready-to-implement-review',
      'agent:ready-to-final-review',
      'agent:ready-to-investigate',
    ])
    expect(pipeline.stages[0].interactive).toBe(true)
    expect(pipeline.stages.filter((s) => s.interactive).map((s) => s.name)).toEqual(['Prepare'])
    expect(pipeline.stages.map((s) => s.entersColumn)).toEqual([
      'Ready',
      'In progress',
      undefined,
      'In progress',
      undefined,
      'In review',
      'In progress',
    ])
    expect(pipeline.wip).toEqual({
      org: 'acme-org',
      project: 1,
      statusField: 'Status',
      limitsVariable: 'WIP_LIMITS',
    })
  })

  it('S2.1c loads the v2 labels and waiting set', () => {
    const v2 = loadPipeline(new URL('../examples/acme.pipeline.v2.json', import.meta.url).pathname)
    expect(v2.labels).toEqual({
      done: 'ready-for-review',
      waiting: ['waiting'],
      pmWaiting: ['waiting'],
      repairWaiting: 'waiting',
    })
    expect(v2.stages.map((stage) => stage.label)).toEqual([
      'stage:prepare',
      'stage:test',
      'stage:test-review',
      'stage:implement',
      'stage:implement-review',
      'stage:investigate',
      'stage:final-review',
    ])
  })

  it('S2.1b reads optional per-type stage applicability', () => {
    const file = writePipeline((p) => {
      p.stages[6].types = ['Task', 'Task', ' Feature ']
    })
    const pipeline = loadPipeline(file)
    expect(pipeline.stages[6].types).toEqual(['Task', 'Feature'])
    const bad = writePipeline((p) => {
      p.stages[0].types = 'Feature'
    })
    expect(catchConfig(() => loadPipeline(bad)).key).toBe('stages[0].types')
  })

  it('S2.1c reads launch scope: pipeline defaults and per-stage overrides', () => {
    const file = writePipeline((p) => {
      p.mcp = []
      p.disablePlugins = ['figma']
      p.stages[1].mcp = ['notion-local', 'notion-local']
    })
    const pipeline = loadPipeline(file)
    expect(launchScope(pipeline, pipeline.stages[0])).toEqual({ mcp: [], disablePlugins: ['figma'] })
    expect(launchScope(pipeline, pipeline.stages[1])).toEqual({ mcp: ['notion-local'], disablePlugins: ['figma'] })
    const plain = loadPipeline(writePipeline(() => {}))
    expect(launchScope(plain, plain.stages[0])).toEqual({ disablePlugins: [] })
    const bad = writePipeline((p) => {
      p.stages[0].mcp = 'notion'
    })
    expect(catchConfig(() => loadPipeline(bad)).key).toBe('stages[0].mcp')
  })
})

describe('S2.2 pipeline validation errors', () => {
  it('S2.2 rejects version other than 1', () => {
    const file = writePipeline((p) => {
      p.version = 2
    })
    const err = catchConfig(() => loadPipeline(file))
    expect(err.file).toBe(file)
    expect(err.key).toBe('version')
    expect(err.message).toContain(file)
    expect(err.message).toContain('version')
  })

  it('S2.2 rejects a missing labels.done', () => {
    const file = writePipeline((p) => {
      delete p.labels.done
    })
    const err = catchConfig(() => loadPipeline(file))
    expect(err.file).toBe(file)
    expect(err.key).toBe('labels.done')
  })

  it('S2.2 rejects a duplicate stage name', () => {
    const file = writePipeline((p) => {
      p.stages[1].name = 'Prepare'
    })
    const err = catchConfig(() => loadPipeline(file))
    expect(err.key).toBe('stages[1].name')
    expect(err.message).toContain('duplicate')
  })

  it('S2.2 rejects a duplicate stage label', () => {
    const file = writePipeline((p) => {
      p.stages[1].label = 'agent:ready-to-prepare'
    })
    const err = catchConfig(() => loadPipeline(file))
    expect(err.key).toBe('stages[1].label')
    expect(err.message).toContain('duplicate')
  })

  it('S2.2 rejects an unknown key', () => {
    const file = writePipeline((p) => {
      p.stages[0].colour = 'green'
    })
    const err = catchConfig(() => loadPipeline(file))
    expect(err.file).toBe(file)
    expect(err.key).toBe('stages[0].colour')
    expect(err.message).toContain('unknown key')
  })

  it('S2.2 rejects an unknown placeholder in a prompt', () => {
    const file = writePipeline((p) => {
      p.stages[0].prompt = 'Prepare {foo} following docs/agents/prepare.md'
    })
    const err = catchConfig(() => loadPipeline(file))
    expect(err.file).toBe(file)
    expect(err.key).toBe('stages[0].prompt')
    expect(err.message).toContain('{foo}')
  })
})

describe('S2.3 renderPrompt', () => {
  it('S2.3 fills owner, repo, number and stage', () => {
    expect(
      renderPrompt('{stage} {owner}/{repo}#{number} twice {repo}', {
        owner: 'o',
        repo: 'r',
        number: 42,
        stage: 'Test review',
      }),
    ).toBe('Test review o/r#42 twice r')
  })
})

describe('S2.4 user config', () => {
  function writeConfig(obj: unknown): string {
    return tempFile('config.json', JSON.stringify(obj, null, 2))
  }

  it('S2.4 applies defaults', () => {
    const file = writeConfig({ repos: [{ path: '/tmp/repo' }], profiles: { claude: {} } })
    const cfg = loadUserConfig(file)
    expect(cfg.pollSeconds).toBe(30)
    expect(cfg.quietMinutes).toBe(10)
    expect(cfg.maxRunsPerStage).toBe(3)
    expect(cfg.claudePath).toBe('claude')
    expect(cfg.ghPath).toBe('gh')
    expect(cfg.tmuxPath).toBe('tmux')
    expect(cfg.repos[0].path).toBe('/tmp/repo')
    expect(cfg.profiles.claude.env).toEqual({})
    expect(cfg.stages).toEqual({})
    expect(cfg.defaultProfile).toBeUndefined()
  })

  it('S2.4 expands ~ in repos[].path, repos[].pipeline and envFile', () => {
    const file = writeConfig({
      repos: [{ path: '~/dev/acme', pipeline: '~/pipelines/acme.pipeline.json' }],
      profiles: { deepseek: { envFile: '~/.config/claude-profiles/secrets' } },
    })
    const cfg = loadUserConfig(file, { home: '/home/me' })
    expect(cfg.repos[0].path).toBe('/home/me/dev/acme')
    expect(cfg.repos[0].pipeline).toBe('/home/me/pipelines/acme.pipeline.json')
    expect(cfg.profiles.deepseek.envFile).toBe('/home/me/.config/claude-profiles/secrets')
  })

  it('S2.4 rejects a defaultProfile that names no profile', () => {
    const file = writeConfig({ repos: [{ path: '/tmp/repo' }], profiles: { claude: {} }, defaultProfile: 'nope' })
    const err = catchConfig(() => loadUserConfig(file))
    expect(err.key).toBe('defaultProfile')
    expect(err.file).toBe(file)
  })

  it('S2.4 rejects an unknown key', () => {
    const file = writeConfig({ repos: [{ path: '/tmp/repo' }], profiles: { claude: {} }, foo: 1 })
    const err = catchConfig(() => loadUserConfig(file))
    expect(err.key).toBe('foo')
  })
})

describe('S2.5 config path resolution', () => {
  it('S2.5 SOFTDEV_MANAGER_CONFIG beats an explicit path', () => {
    expect(
      resolveConfigPath({ explicit: '/explicit/config.json', env: { SOFTDEV_MANAGER_CONFIG: '/env/config.json' }, home: '/home/me' }),
    ).toBe('/env/config.json')
  })

  it('S2.5 an explicit path beats XDG_CONFIG_HOME', () => {
    expect(
      resolveConfigPath({ explicit: '/explicit/config.json', env: { XDG_CONFIG_HOME: '/xdg' }, home: '/home/me' }),
    ).toBe('/explicit/config.json')
  })

  it('S2.5 XDG_CONFIG_HOME beats ~/.config', () => {
    expect(resolveConfigPath({ env: { XDG_CONFIG_HOME: '/xdg' }, home: '/home/me' })).toBe(
      '/xdg/softdev-manager/config.json',
    )
  })

  it('S2.5 falls back to ~/.config', () => {
    expect(resolveConfigPath({ env: {}, home: '/home/me' })).toBe('/home/me/.config/softdev-manager/config.json')
  })
})

describe('S2.6 parseEnvFile', () => {
  it('S2.6 parses plain, exported, quoted, blank and comment lines', () => {
    const parsed = parseEnvFile(
      ['A=1', 'export B=2', 'C="x y"', "D='z'", '', '   # a comment', 'E='].join('\n'),
    )
    expect(parsed).toEqual({ A: '1', B: '2', C: 'x y', D: 'z', E: '' })
  })

  it('S2.6 rejects a line without = naming the line number, not its content', () => {
    const err = catchConfig(() => parseEnvFile('A=1\nB=2\nthis line has no equals\n'))
    expect(err.key).toBe('line 3')
    expect(err.message).toContain('3')
    expect(err.message).not.toContain('this line')
  })
})

describe('S2.7 resolveRunSettings', () => {
  const cfg: UserConfig = {
    repos: [],
    profiles: {
      claude: { env: {}, effort: 'low' },
      deepseek: { env: {}, model: 'deepseek-flash', effort: 'medium' },
    },
    defaultProfile: 'claude',
    stages: { Implement: { profile: 'deepseek', effort: 'high' } },
    pollSeconds: 30,
    quietMinutes: 10,
    maxRunsPerStage: 3,
    claudePath: 'claude',
    ghPath: 'gh',
    tmuxPath: 'tmux',
    remoteControl: true,
    autoResume: true,
    resumeAfterRestart: false,
  }

  it('S2.7 picks stages.<name> over defaultProfile', () => {
    expect(resolveRunSettings('Implement', undefined, cfg)).toEqual({
      profile: 'deepseek',
      model: 'deepseek-flash',
      effort: 'high',
    })
  })

  it('S2.7 falls back to defaultProfile and its model and effort', () => {
    expect(resolveRunSettings('Test', undefined, cfg)).toEqual({ profile: 'claude', model: undefined, effort: 'low' })
  })

  it('S2.7 an issue override beats stages.<name>', () => {
    expect(resolveRunSettings('Implement', { profile: 'claude' }, cfg)).toEqual({
      profile: 'claude',
      model: undefined,
      effort: 'high',
    })
  })

  it('S2.7 model and effort fall back to the profile and are then omitted', () => {
    const noDefaults: UserConfig = { ...cfg, defaultProfile: undefined, stages: {} }
    expect(resolveRunSettings('Test', undefined, noDefaults)).toEqual({
      profile: undefined,
      model: undefined,
      effort: undefined,
    })
  })
})

describe('S2.8 buildEnv', () => {
  const baseEnv = {
    HOME: '/home/me',
    PATH: '/bin',
    ANTHROPIC_API_KEY: 'leak',
    ANTHROPIC_BASE_URL: 'leak',
    CLAUDE_CODE_SSE_PORT: '1',
    CLAUDECODE: '1',
    SECRET: 'from-base',
  }

  it('S2.8 removes provider variables and adds the resolved profile env', () => {
    const env = buildEnv(
      {
        env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', TOKEN: '${SECRET}' },
        envFileValues: { SECRET: 'from-file', UNUSED: 'x' },
      },
      baseEnv,
    )
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.CLAUDE_CODE_SSE_PORT).toBeUndefined()
    expect(env.CLAUDECODE).toBeUndefined()
    expect(env.ANTHROPIC_BASE_URL).toBe('https://api.deepseek.com/anthropic')
    expect(env.TOKEN).toBe('from-file')
    expect(env.HOME).toBe('/home/me')
    expect(env.SECRET).toBe('from-base')
    expect(env.UNUSED).toBeUndefined()
  })

  it('S2.8 takes an unresolved ${VAR} from the tool environment when the env file has none', () => {
    const env = buildEnv({ env: { TOKEN: '${SECRET}' } }, baseEnv)
    expect(env.TOKEN).toBe('from-base')
  })

  it('S2.8 throws an error naming an unresolved variable', () => {
    expect(() => buildEnv({ env: { TOKEN: '${MISSING_VAR}' } }, baseEnv)).toThrowError(/MISSING_VAR/)
  })

  it('S2.8 works without a profile', () => {
    const env = buildEnv(undefined, baseEnv)
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.HOME).toBe('/home/me')
  })
})

describe('R8 profile models and remoteControl', () => {
  it('R8 reads profiles.<name>.models, defaults remoteControl to true, and rejects bad values', () => {
    const w = makeWorld({
      configPatch: (config) => {
        config.profiles.claude = { models: ['fable', 'opus'] }
      },
    })
    try {
      const config = loadUserConfig(w.configPath)
      expect(config.profiles.claude.models).toEqual(['fable', 'opus'])
      expect(config.remoteControl).toBe(true)
    } finally {
      w.cleanup()
    }
    const off = makeWorld({ configPatch: (config) => void (config.remoteControl = false) })
    try {
      expect(loadUserConfig(off.configPath).remoteControl).toBe(false)
    } finally {
      off.cleanup()
    }
    const bad = makeWorld({ configPatch: (config) => void (config.profiles.claude = { models: 'fable' }) })
    try {
      expect(() => loadUserConfig(bad.configPath)).toThrow(/models/)
    } finally {
      bad.cleanup()
    }
  })
})

describe('profile accounts', () => {
  const user = (accounts: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), 'sdm-accounts-'))
    const file = join(dir, 'config.json')
    writeFileSync(
      file,
      JSON.stringify({
        repos: [],
        profiles: { ollama: { env: { ANTHROPIC_AUTH_TOKEN: 'base', KEEP: 'yes' }, accounts } },
      }),
    )
    return { dir, file }
  }
  const twoAccounts = {
    main: { env: { ANTHROPIC_AUTH_TOKEN: '${OLLAMA_KEY_MAIN}' } },
    second: { env: { ANTHROPIC_AUTH_TOKEN: '${OLLAMA_KEY_SECOND}' } },
  }

  it('defaults to the first account and applies the chosen one over the profile env', () => {
    const { dir, file } = user(twoAccounts)
    const previous = process.env.SOFTDEV_MANAGER_CONFIG
    process.env.SOFTDEV_MANAGER_CONFIG = file
    try {
      const profile = loadUserConfig(file).profiles.ollama!
      expect(activeAccount(profile)).toBe('main')
      const values = { OLLAMA_KEY_MAIN: 'k1', OLLAMA_KEY_SECOND: 'k2' }
      expect(buildEnv(withActiveAccount(profile), {}, values)).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'k1', KEEP: 'yes' })
      setActiveAccount(profile, 'second')
      expect(JSON.parse(readFileSync(join(dir, 'accounts.json'), 'utf8'))).toEqual({ ollama: 'second' })
      expect(buildEnv(withActiveAccount(profile), {}, values).ANTHROPIC_AUTH_TOKEN).toBe('k2')
      expect(() => setActiveAccount(profile, 'nope')).toThrow(/no account/)
    } finally {
      if (previous === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
      else process.env.SOFTDEV_MANAGER_CONFIG = previous
    }
  })

  it('rejects malformed accounts', () => {
    expect(() => loadUserConfig(user([]).file)).toThrow(ConfigError)
    expect(() => loadUserConfig(user({ a: { env: { X: 1 } } }).file)).toThrow(/must be a string/)
  })
})

describe('hot reload of the user config', () => {
  const write = (file: string, token: string, poll: number): void =>
    writeFileSync(file, JSON.stringify({ repos: [], pollSeconds: poll, profiles: { p: { env: { ANTHROPIC_AUTH_TOKEN: token } } }, defaultProfile: 'p' }))

  it('applies edits in place, keeps the old values on an invalid file and reports it once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sdm-reload-'))
    const file = join(dir, 'config.json')
    write(file, 'one', 30)
    const config = loadUserConfig(file)
    const held = config.profiles
    expect(reloadUserConfig(config, file)).toEqual({ reloaded: false })

    await new Promise((resolve) => setTimeout(resolve, 20))
    write(file, 'two', 5)
    expect(reloadUserConfig(config, file)).toEqual({ reloaded: true })
    expect(config.profiles.p!.env.ANTHROPIC_AUTH_TOKEN).toBe('two')
    expect(config.pollSeconds).toBe(5)
    expect(held).not.toBe(config.profiles)

    await new Promise((resolve) => setTimeout(resolve, 20))
    writeFileSync(file, '{ not json')
    expect(reloadUserConfig(config, file).error).toBeTruthy()
    expect(config.profiles.p!.env.ANTHROPIC_AUTH_TOKEN).toBe('two')
    expect(reloadUserConfig(config, file)).toEqual({ reloaded: false })
  })
})

describe('Ollama Cloud model names', () => {
  const cloud = { env: { ANTHROPIC_BASE_URL: 'https://ollama.com', ANTHROPIC_MODEL: 'glm-5.3-flash:cloud[1m]' } }
  const local = { env: { ANTHROPIC_BASE_URL: 'http://localhost:11434', ANTHROPIC_MODEL: 'glm-5.3-flash:cloud[1m]' } }

  it('drops the local-daemon :cloud tag only for ollama.com', () => {
    expect(modelFor(cloud, 'deepseek-v4.1-flash:cloud[1m]')).toBe('deepseek-v4.1-flash[1m]')
    expect(modelFor(cloud, 'kimi-k3.1-pro:cloud')).toBe('kimi-k3.1-pro')
    expect(modelFor(cloud, 'gpt-oss:120b')).toBe('gpt-oss:120b')
    expect(modelFor(local, 'deepseek-v4.1-flash:cloud[1m]')).toBe('deepseek-v4.1-flash:cloud[1m]')
    expect(modelFor(undefined, 'opus')).toBe('opus')
  })

  it('rewrites the model variables of the session environment the same way', () => {
    expect(buildEnv(cloud, {}).ANTHROPIC_MODEL).toBe('glm-5.3-flash[1m]')
    expect(buildEnv(local, {}).ANTHROPIC_MODEL).toBe('glm-5.3-flash:cloud[1m]')
  })

  it('accepts autoSwitch only as a boolean', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sdm-auto-'))
    const file = join(dir, 'config.json')
    writeFileSync(file, JSON.stringify({ repos: [], profiles: { p: { autoSwitch: false } } }))
    expect(loadUserConfig(file).profiles.p!.autoSwitch).toBe(false)
    writeFileSync(file, JSON.stringify({ repos: [], profiles: { p: { autoSwitch: 'no' } } }))
    expect(() => loadUserConfig(file)).toThrow(/true or false/)
  })
})

