import { mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseTeamSettings, readFactory, saveProject, saveTeam } from '../src/core/factory'
import { readSlackStatus, readSlackToken, slackTokenPath, writeSlackStatus, writeSlackToken } from '../src/core/slackConfig'

const saved = { config: process.env.SOFTDEV_MANAGER_CONFIG, token: process.env.SOFTDEV_SLACK_APP_TOKEN }
let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sdm-slackcfg-'))
  mkdirSync(join(dir, 'cfg'), { recursive: true })
  process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'cfg', 'config.json')
  delete process.env.SOFTDEV_SLACK_APP_TOKEN
})

afterEach(() => {
  if (saved.config === undefined) delete process.env.SOFTDEV_MANAGER_CONFIG
  else process.env.SOFTDEV_MANAGER_CONFIG = saved.config
  if (saved.token === undefined) delete process.env.SOFTDEV_SLACK_APP_TOKEN
  else process.env.SOFTDEV_SLACK_APP_TOKEN = saved.token
})

describe('slack configuration', () => {
  it('SC1 keeps the app token in its own private file, never in the factory', () => {
    expect(readSlackToken()).toBeUndefined()
    writeSlackToken('xapp-1-AAA-111-bbb')
    expect(readSlackToken()).toBe('xapp-1-AAA-111-bbb')
    expect(slackTokenPath()).toBe(join(dir, 'cfg', 'slack.env'))
    expect(statSync(slackTokenPath()).mode & 0o777).toBe(0o600)
    writeSlackToken(undefined)
    expect(readSlackToken()).toBeUndefined()
  })

  it('SC2 refuses anything that is not an app-level token', () => {
    expect(() => writeSlackToken('xoxb-bot-token')).toThrow(/xapp-/)
    expect(() => writeSlackToken("xapp-1'; rm -rf")).toThrow(/one line/)
    expect(() => writeSlackToken('')).toThrow(/xapp-/)
  })

  it('SC3 lets an environment variable win over the file', () => {
    writeSlackToken('xapp-from-file')
    process.env.SOFTDEV_SLACK_APP_TOKEN = 'xapp-from-env'
    expect(readSlackToken()).toBe('xapp-from-env')
  })

  it('SC4 shares the connection status between the owner and the console without the token', () => {
    const root = join(dir, 'journal')
    expect(readSlackStatus(root)).toEqual({ state: 'idle' })
    writeSlackStatus(root, { state: 'connected', lastEventAt: '2026-11-20T10:00:00.000Z' })
    expect(readSlackStatus(root)).toMatchObject({ state: 'connected' })
    expect(readFileSync(join(root, 'connectors', 'slack-status.json'), 'utf8')).not.toContain('xapp')
  })

  it('SC5 stores a channel id on a team (settings) and on a project, and rejects a name', async () => {
    expect(parseTeamSettings({ slackChannel: 'C0123456789' }).slackChannel).toBe('C0123456789')
    expect(parseTeamSettings({ slackChannel: '' }).slackChannel).toBeUndefined()
    expect(() => parseTeamSettings({ slackChannel: '#software-team' })).toThrow(/channel id/)
    const root = join(dir, 'journal')
    await saveProject(root, { name: 'Acme', owner: 'o', slackChannel: 'C0AAAAAAAAA' })
    expect((await readFactory(root)).projects[0].slackChannel).toBe('C0AAAAAAAAA')
    await saveProject(root, { name: 'Acme', owner: 'o' })
    expect((await readFactory(root)).projects[0].slackChannel).toBe('C0AAAAAAAAA')
    await saveProject(root, { name: 'Acme', owner: 'o', slackChannel: '' })
    expect((await readFactory(root)).projects[0].slackChannel).toBeUndefined()
    await expect(saveProject(root, { name: 'Acme', owner: 'o', slackChannel: 'general' })).rejects.toThrow(/channel id/)
    await saveTeam(root, 'acme', { name: 'Development' })
  })
})

describe('slack bot token', () => {
  it('SC6 keeps the bot token beside the app token without losing either', async () => {
    const { readSlackBotToken, writeSlackBotToken } = await import('../src/core/slackConfig')
    delete process.env.SOFTDEV_SLACK_BOT_TOKEN
    writeSlackToken('xapp-app-token')
    writeSlackBotToken('xoxb-bot-token')
    expect(readSlackToken()).toBe('xapp-app-token')
    expect(readSlackBotToken()).toBe('xoxb-bot-token')
    writeSlackToken('xapp-changed')
    expect(readSlackBotToken()).toBe('xoxb-bot-token')
    writeSlackBotToken(undefined)
    expect(readSlackBotToken()).toBeUndefined()
    expect(readSlackToken()).toBe('xapp-changed')
    expect(() => writeSlackBotToken('xapp-wrong')).toThrow(/xoxb-/)
  })
})

describe('slack settings', () => {
  it('SC7 keeps the member id to invite, and refuses something that is not one', async () => {
    const { readSlackSettings, writeSlackSettings } = await import('../src/core/slackConfig')
    expect(readSlackSettings()).toEqual({})
    writeSlackSettings({ inviteUserId: 'U0123ABCDEF' })
    expect(readSlackSettings()).toEqual({ inviteUserId: 'U0123ABCDEF' })
    expect(() => writeSlackSettings({ inviteUserId: 'alex' })).toThrow(/member id/)
    writeSlackSettings({ inviteUserId: '' })
    expect(readSlackSettings()).toEqual({})
  })
})
