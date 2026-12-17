import { describe, expect, it } from 'vitest'
import { archiveSlackChannel, createSlackChannel, inviteToSlackChannel, slackChannelInfo, slackChannelName } from '../src/core/slackChannels'

const reply = (body: unknown) => async (_url: string | URL | Request, init?: RequestInit) => {
  calls.push({ url: String(_url), init })
  return new Response(JSON.stringify(body), { status: 200 })
}
let calls: { url: string; init?: RequestInit }[] = []

describe('slack channels', () => {
  it('SCH1 builds a channel name Slack accepts', () => {
    expect(slackChannelName('acme', 'development')).toBe('acme-development')
    expect(slackChannelName('Acme App', 'Front End!')).toBe('acme-app-front-end')
    expect(slackChannelName('x'.repeat(60), 'y'.repeat(60)).length).toBeLessThanOrEqual(80)
    expect(slackChannelName('--', '')).toBe('softdev')
  })

  it('SCH2 creates a public channel with the bot token and returns its id', async () => {
    calls = []
    const id = await createSlackChannel('xoxb-secret', 'acme-development', reply({ ok: true, channel: { id: 'C0NEW00001' } }) as never)
    expect(id).toBe('C0NEW00001')
    expect(calls[0].url).toBe('https://slack.com/api/conversations.create')
    expect(JSON.parse(calls[0].init?.body as string)).toEqual({ name: 'acme-development', is_private: false })
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe('Bearer xoxb-secret')
  })

  it('SCH3 explains the errors a person can fix, without the token', async () => {
    const fail = (error: string) => createSlackChannel('xoxb-secret', 'n', reply({ ok: false, error }) as never)
    await expect(fail('name_taken')).rejects.toThrow(/already exists.*paste its id/s)
    await expect(fail('missing_scope')).rejects.toThrow(/channels:manage/)
    await expect(fail('invalid_auth')).rejects.toThrow(/bot token is not valid/)
    await expect(fail('something_else')).rejects.toThrow(/something_else/)
    await expect(fail('name_taken')).rejects.not.toThrow(/xoxb-secret/)
  })

  it('SCH4 archives a channel and reports why it could not', async () => {
    calls = []
    await archiveSlackChannel('xoxb-secret', 'C0NEW00001', reply({ ok: true }) as never)
    expect(calls[0].url).toBe('https://slack.com/api/conversations.archive')
    await expect(archiveSlackChannel('xoxb-secret', 'C0NEW00001', reply({ ok: false, error: 'already_archived' }) as never)).rejects.toThrow(/already_archived/)
  })

  it('SCH5 invites people, treating "already in the channel" as done', async () => {
    calls = []
    await inviteToSlackChannel('xoxb-secret', 'C1', ['U1', 'U2'], reply({ ok: true }) as never)
    expect(JSON.parse(calls[0].init?.body as string)).toEqual({ channel: 'C1', users: 'U1,U2' })
    await inviteToSlackChannel('xoxb-secret', 'C1', ['U1'], reply({ ok: false, error: 'already_in_channel' }) as never)
    await expect(inviteToSlackChannel('xoxb-secret', 'C1', ['U9'], reply({ ok: false, error: 'user_not_found' }) as never)).rejects.toThrow(/member id/)
  })

  it('SCH6 reads a channel with a form body (Slack refuses JSON there) and says what it found', async () => {
    calls = []
    const info = await slackChannelInfo('xoxb-secret', 'C1', reply({ ok: true, channel: { name: 'widget-dev-team', is_member: true, is_archived: false } }) as never)
    expect(info).toEqual({ name: 'widget-dev-team', isMember: true, isArchived: false })
    expect((calls[0].init?.headers as Record<string, string>)['content-type']).toContain('x-www-form-urlencoded')
    expect(String(calls[0].init?.body)).toBe('channel=C1')
    await expect(slackChannelInfo('xoxb-secret', 'C9', reply({ ok: false, error: 'channel_not_found' }) as never)).rejects.toThrow(/channel id/)
  })
})
