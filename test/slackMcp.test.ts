import { describe, expect, it } from 'vitest'
import { escalationAskProblem, SlackMcp, type SlackMcpContext } from '../src/core/slackMcp'

const OK_ASK = 'Cut the Pi\'s power and watch the panel (5 min).\n1. Pull the plug, wait 5 s, plug it back in.\n2. Watch the screen: the code screen opens within 2 minutes.\nReply pass, or fail with a photo.'

const context = (patch: Partial<SlackMcpContext> = {}): SlackMcpContext => ({
  worker: 'acme-manager',
  persona: { name: 'TM - Paul', handle: 'paul', aliases: [], icon: ':brain:' },
  channels: { team: 'CTEAM00001', project: 'CPROJ00001' },
  botToken: 'xoxb-secret',
  ...patch,
})

const call = (mcp: SlackMcp, id: number, method: string, params?: Record<string, unknown>) => mcp.handle({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })

function slack(replies: Record<string, unknown>) {
  const calls: { method: string; body: Record<string, unknown>; auth: string }[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const method = String(url).split('/').pop() as string
    const headers = init.headers as Record<string, string>
    const raw = init.body as string
    // reading methods are sent as a form, writing ones as JSON (Slack refuses a JSON body on the former)
    const body = headers['content-type'].includes('x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(raw)) : JSON.parse(raw)
    calls.push({ method, body, auth: headers.authorization })
    return new Response(JSON.stringify(replies[method] ?? { ok: true }))
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

describe('softdev slack MCP', () => {
  it('M1 speaks MCP: initialize, then lists exactly its three tools', async () => {
    const mcp = new SlackMcp(context(), fetch)
    const init = await call(mcp, 1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'claude', version: '1' } })
    expect(init).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'softdev-slack' } } })
    expect(await mcp.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined()
    const list = (await call(mcp, 2, 'tools/list')) as { result: { tools: { name: string; inputSchema: { required?: string[] } }[] } }
    expect(list.result.tools.map((tool) => tool.name)).toEqual(['slack_post', 'slack_read_channel', 'slack_read_thread'])
    expect(list.result.tools[0].inputSchema.required).toEqual(['text'])
    expect(await call(mcp, 3, 'nope')).toMatchObject({ error: { code: -32601 } })
  })

  it('M1b in a look reads and hands over, and cannot post', async () => {
    const handed: string[] = []
    const { calls, fetchImpl } = slack({})
    const mcp = new SlackMcp(context({ look: { handOver: async (what) => (handed.push(what), 'Handed over. Stop here.') } }), fetchImpl)
    const list = (await call(mcp, 1, 'tools/list')) as { result: { tools: { name: string }[] } }
    expect(list.result.tools.map((tool) => tool.name)).toEqual(['slack_read_channel', 'slack_read_thread', 'hand_over'])
    expect(await call(mcp, 2, 'tools/call', { name: 'slack_post', arguments: { text: 'hi' } })).toMatchObject({ result: { isError: true } })
    expect(calls).toHaveLength(0)
    expect(await call(mcp, 3, 'tools/call', { name: 'hand_over', arguments: { what: 'Escalate Sprint 2' } })).toMatchObject({ result: { content: [{ text: 'Handed over. Stop here.' }] } })
    expect(handed).toEqual(['Escalate Sprint 2'])
    expect(await call(mcp, 4, 'tools/call', { name: 'hand_over', arguments: {} })).toMatchObject({ result: { isError: true } })
  })

  it('M2 posts as the worker\'s persona in the team channel, addressed with the contributing format', async () => {
    const { calls, fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '100.5', channel: 'CTEAM00001' } })
    const mcp = new SlackMcp(context(), fetchImpl)
    const result = (await call(mcp, 1, 'tools/call', { name: 'slack_post', arguments: { to: 'david', issue: 'org/repo#42', text: 'Split it in two PRs.', thread_ts: '99.1' } })) as { result: { content: { text: string }[]; isError?: boolean } }
    expect(result.result.isError).toBeUndefined()
    expect(calls[0]).toEqual({
      method: 'chat.postMessage',
      auth: 'Bearer xoxb-secret',
      body: { channel: 'CTEAM00001', text: '@david org/repo#42 Split it in two PRs.', thread_ts: '99.1', username: 'TM - Paul', icon_emoji: ':brain:' },
    })
    expect(JSON.parse(result.result.content[0].text)).toEqual({ ok: true, channel: 'CTEAM00001', ts: '100.5', thread_ts: '99.1' })
  })

  it('M2b mentions a Founder by name in the escalations channel, with or without an issue', async () => {
    const { calls, fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '300.1', channel: 'CESC000001' } })
    const people = [{ name: 'Alex Doe', slackUserId: 'U0ALEXDOE', role: 'Founder' }, { name: 'Sam', slackUserId: 'U0SAMDOE001', role: 'Founder' }]
    const mcp = new SlackMcp(context({ channels: { team: 'CTEAM00001', escalations: 'CESC000001' }, people }), fetchImpl)
    await call(mcp, 1, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', to: 'Alex', text: OK_ASK } })
    expect(calls[0].body).toMatchObject({ channel: 'CESC000001', text: `<@U0ALEXDOE> ${OK_ASK}` })
    await call(mcp, 2, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', to: 'Founders', issue: 'org/r#9', text: OK_ASK } })
    expect(calls[1].body).toMatchObject({ text: `<@U0ALEXDOE> <@U0SAMDOE001> org/r#9 ${OK_ASK}` })
  })

  it('M2c refuses the escalations channel to a role below the Project Manager, and points to the Project Manager', async () => {
    const { calls, fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '300.2', channel: 'CESC000001' } })
    const people = [{ name: 'Alex Doe', slackUserId: 'U0ALEXDOE', role: 'Founder' }]
    const tm = new SlackMcp(context({ role: 'manager', channels: { team: 'CTEAM00001', project: 'CPROJ00001', escalations: 'CESC000001' }, people }), fetchImpl)
    const refused = (await call(tm, 1, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', to: 'Founders', text: 'The items wait on the Founders.' } })) as { result?: { isError?: boolean; content?: { text: string }[] } }
    expect(refused.result?.isError).toBe(true)
    expect(refused.result?.content?.[0].text).toContain('Project Manager')
    expect(calls).toHaveLength(0)
    const pm = new SlackMcp(context({ role: 'pm', channels: { team: 'CTEAM00001', escalations: 'CESC000001' }, people }), fetchImpl)
    await call(pm, 2, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', to: 'Founders', text: 'FYI: the items wait on the Founders.' } })
    expect(calls).toHaveLength(1)
  })

  it('M3 starts a thread when none is given, and posts to the project channel when asked', async () => {
    const { calls, fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '200.1', channel: 'CPROJ00001' } })
    const mcp = new SlackMcp(context({ persona: { name: 'David - Dev', handle: 'david', aliases: [], icon: 'https://example.com/d.png' } }), fetchImpl)
    const result = (await call(mcp, 1, 'tools/call', { name: 'slack_post', arguments: { channel: 'project', to: 'pm', issue: 'r#7', text: 'Need a decision.' } })) as { result: { content: { text: string }[] } }
    expect(calls[0].body).toEqual({ channel: 'CPROJ00001', text: '@pm r#7 Need a decision.', username: 'David - Dev', icon_url: 'https://example.com/d.png' })
    expect(JSON.parse(result.result.content[0].text).thread_ts).toBe('200.1')
  })

  it('M4 refuses a half-addressed message and a channel the worker does not have', async () => {
    const { calls, fetchImpl } = slack({})
    const mcp = new SlackMcp(context({ channels: { team: 'CTEAM00001' } }), fetchImpl)
    const half = (await call(mcp, 1, 'tools/call', { name: 'slack_post', arguments: { to: 'david', text: 'hi' } })) as { result: { isError: boolean; content: { text: string }[] } }
    expect(half.result.isError).toBe(true)
    expect(half.result.content[0].text).toMatch(/issue together with to/)
    const none = (await call(mcp, 2, 'tools/call', { name: 'slack_post', arguments: { channel: 'project', text: 'hi' } })) as { result: { isError: boolean; content: { text: string }[] } }
    expect(none.result.content[0].text).toMatch(/no project channel/)
    expect(calls).toHaveLength(0)
  })

  it('M4b posts about a work item in its thread, and remembers a thread it starts', async () => {
    const { calls, fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '400.1', channel: 'CTEAM00001' } })
    const known: Record<string, string> = { 'org/repo#42': '390.1' }
    const remembered: string[] = []
    const threads = {
      find: async (_channel: string, issue: string) => known[issue],
      remember: async (channel: string, ts: string, issue: string) => {
        remembered.push(`${channel} ${ts} ${issue}`)
      },
    }
    const mcp = new SlackMcp(context({ threads }), fetchImpl)
    const inThread = (await call(mcp, 1, 'tools/call', { name: 'slack_post', arguments: { to: 'TM', issue: 'org/repo#42', text: 'Ready for review.' } })) as { result: { content: { text: string }[] } }
    expect(calls[0].body).toMatchObject({ channel: 'CTEAM00001', text: '@TM org/repo#42 Ready for review.', thread_ts: '390.1' })
    expect(JSON.parse(inThread.result.content[0].text).thread_ts).toBe('390.1')
    expect(remembered).toEqual([])
    await call(mcp, 2, 'tools/call', { name: 'slack_post', arguments: { issue: 'org/repo#7', text: 'Picked by David.' } })
    expect(calls[1].body).toMatchObject({ text: 'org/repo#7 Picked by David.' })
    expect(calls[1].body.thread_ts).toBeUndefined()
    expect(remembered).toEqual(['CTEAM00001 400.1 org/repo#7'])
  })

  it('M5 still posts, flagged, when Slack will not let the app change the name', async () => {
    const replies: Record<string, unknown>[] = [{ ok: false, error: 'missing_scope' }, { ok: true, ts: '300.1', channel: 'CTEAM00001' }]
    const calls: Record<string, unknown>[] = []
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(init.body as string))
      return new Response(JSON.stringify(replies.shift()))
    }) as unknown as typeof fetch
    const mcp = new SlackMcp(context(), fetchImpl)
    const result = (await call(mcp, 1, 'tools/call', { name: 'slack_post', arguments: { text: 'hello' } })) as { result: { content: { text: string }[] } }
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({ channel: 'CTEAM00001', text: '*TM - Paul:* hello' })
    expect(JSON.parse(result.result.content[0].text).note).toMatch(/chat:write.customize/)
  })

  it('M6 reads a thread, without the token in anything it returns', async () => {
    const { calls, fetchImpl } = slack({ 'conversations.replies': { ok: true, messages: [{ ts: '1.0', user: 'U1', text: 'question' }, { ts: '2.0', bot_id: 'B1', username: 'TM - Paul', text: 'answer' }] } })
    const mcp = new SlackMcp(context(), fetchImpl)
    const result = (await call(mcp, 1, 'tools/call', { name: 'slack_read_thread', arguments: { thread_ts: '1.0', limit: 5 } })) as { result: { content: { text: string }[] } }
    expect(calls[0].body).toEqual({ channel: 'CTEAM00001', ts: '1.0', limit: '5' })
    const text = result.result.content[0].text
    expect(JSON.parse(text)).toEqual([{ ts: '1.0', from: 'U1', text: 'question' }, { ts: '2.0', from: 'TM - Paul', text: 'answer' }])
    expect(text).not.toContain('xoxb')
  })

  it('M6b reads the channel, newest first, keeping only the messages that contain the text', async () => {
    const { calls, fetchImpl } = slack({ 'conversations.history': { ok: true, messages: [{ ts: '3.0', user: 'U1', text: 'About ORG/REPO#42: blocked' }, { ts: '2.0', user: 'U2', text: 'lunch?' }, { ts: '1.0', bot_id: 'B1', username: 'Dev', text: 'taking org/repo#42', thread_ts: '1.0' }] } })
    const mcp = new SlackMcp(context(), fetchImpl)
    const result = (await call(mcp, 1, 'tools/call', { name: 'slack_read_channel', arguments: { contains: 'org/repo#42', limit: 5 } })) as { result: { content: { text: string }[] } }
    expect(calls[0].method).toBe('conversations.history')
    expect(calls[0].body).toEqual({ channel: 'CTEAM00001', limit: '200' })
    expect(JSON.parse(result.result.content[0].text)).toEqual([
      { ts: '3.0', from: 'U1', text: 'About ORG/REPO#42: blocked' },
      { ts: '1.0', thread_ts: '1.0', from: 'Dev', text: 'taking org/repo#42' },
    ])
  })

  it('M7 says plainly when Slack is not set up', async () => {
    const mcp = new SlackMcp(context({ botToken: undefined }), fetch)
    const result = (await call(mcp, 1, 'tools/call', { name: 'slack_post', arguments: { text: 'hi' } })) as { result: { isError: boolean; content: { text: string }[] } }
    expect(result.result.isError).toBe(true)
    expect(result.result.content[0].text).toMatch(/bot token/)
  })
})

describe('softdev slack MCP context', () => {
  it('M8 reads the worker\'s persona and its team and project channels', async () => {
    const { mkdirSync, mkdtempSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { saveProject, saveTeam, saveTeamSettings } = await import('../src/core/factory')
    const { loadSlackMcpContext } = await import('../src/core/slackMcpServer')
    const { writeSlackBotToken } = await import('../src/core/slackConfig')
    const dir = mkdtempSync(join(tmpdir(), 'sdm-mcpctx-'))
    mkdirSync(join(dir, 'cfg', 'workers'), { recursive: true })
    const saved = { config: process.env.SOFTDEV_MANAGER_CONFIG, bot: process.env.SOFTDEV_SLACK_BOT_TOKEN }
    process.env.SOFTDEV_MANAGER_CONFIG = join(dir, 'cfg', 'config.json')
    delete process.env.SOFTDEV_SLACK_BOT_TOKEN
    try {
      writeFileSync(join(dir, 'cfg', 'workers', 'acme-2.json'), JSON.stringify({ version: 1, project: 'Acme', projectId: 'acme', teamId: 'development', repos: ['r'], profile: 'claude', model: 'sonnet', persona: { name: 'David - Dev', handle: 'david', icon: ':technologist:' } }))
      const root = join(dir, 'journal')
      await saveProject(root, { name: 'Acme', owner: 'o', slackChannel: 'CPROJ00001' })
      await saveTeam(root, 'acme', { name: 'Development' })
      await saveTeamSettings(root, 'acme', 'development', { slackChannel: 'CTEAM00001' })
      writeSlackBotToken('xoxb-from-file')
      expect(await loadSlackMcpContext('acme-2', root)).toEqual({
        worker: 'acme-2',
        persona: { name: 'David - Dev', handle: 'david', aliases: [], icon: ':technologist:' },
        role: expect.any(String),
        channels: { team: 'CTEAM00001', project: 'CPROJ00001' },
        botToken: 'xoxb-from-file',
        people: [],
        threads: expect.any(Object),
        escalated: expect.any(Function),
        openQuestion: expect.any(Function),
        itemEscalation: expect.any(Function),
        reasked: expect.any(Function),
      })
    } finally {
      for (const [key, value] of [['SOFTDEV_MANAGER_CONFIG', saved.config], ['SOFTDEV_SLACK_BOT_TOKEN', saved.bot]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  it('M2e registers a question it posted at the top of the escalations channel, not a reply in a thread', async () => {
    const { fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '400.4', channel: 'CESC000001' } })
    const registered: [string, string, string, string | undefined][] = []
    const pm = new SlackMcp(context({ role: 'pm', channels: { team: 'CTEAM00001', escalations: 'CESC000001' }, escalated: async (channel, ts, text, issue) => void registered.push([channel, ts, text, issue]) }), fetchImpl)
    const ask = 'Create the Firebase project (20 min).\n1. Open the console.\nAnswer in this thread: done.'
    await call(pm, 1, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', text: ask, issue: 'o/r#7' } })
    await call(pm, 2, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', text: 'Thanks.', thread_ts: '400.4' } })
    expect(registered).toEqual([['CESC000001', '400.4', ask, 'o/r#7']])
  })

  it('M2f refuses a second question about an item that already has an open one, and points to its thread', async () => {
    const { calls, fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '500.5', channel: 'CESC000001' } })
    const pm = new SlackMcp(context({ role: 'pm', channels: { team: 'CTEAM00001', escalations: 'CESC000001' }, openQuestion: async (issue) => (issue === 'o/r#7' ? '400.4' : undefined) }), fetchImpl)
    const ask = 'Install the SDK (20 min).\n1. Run the installer.\nAnswer in this thread: done.'
    const again = (await call(pm, 1, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', text: ask, issue: 'o/r#7' } })) as { result?: { isError?: boolean; content?: { text: string }[] } }
    expect(again.result?.isError).toBe(true)
    expect(again.result?.content?.[0].text).toMatch(/already open.*thread_ts 400.4/)
    expect(calls).toHaveLength(0)
    await call(pm, 2, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', text: 'Also: the platform pin.', thread_ts: '400.4' } })
    expect(calls).toHaveLength(1)
  })

  it('M2h a new ask about an item that already has a thread goes into that thread, which waits for an answer again', async () => {
    const { calls, fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '700.7', channel: 'CESC000001' } })
    const reasked: string[][] = []
    const registered: string[][] = []
    const pm = new SlackMcp(
      context({
        role: 'pm',
        channels: { team: 'CTEAM00001', escalations: 'CESC000001' },
        itemEscalation: async (issue) => (issue === 'o/r#108' ? '400.4' : undefined),
        reasked: async (channel, ts, text) => void reasked.push([channel, ts, text]),
        escalated: async (channel, ts, text) => void registered.push([channel, ts, text]),
      }),
      fetchImpl,
    )
    const ask = 'Allow the tablet to reach the host (5 min).\n1. Run the command.\nAnswer in this thread: done.'
    await call(pm, 1, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', text: ask, issue: 'o/r#108' } })
    expect(calls).toHaveLength(1)
    expect(JSON.stringify(calls[0])).toContain('400.4')
    expect(reasked).toEqual([['CESC000001', '400.4', ask]])
    expect(registered).toEqual([])
  })

  it('M2g refuses a team role in the escalations channel, a thread reply too; the Project Manager may post there', async () => {
    const { calls, fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '600.6', channel: 'CESC000001' } })
    const tm = new SlackMcp(context({ role: 'manager', channels: { team: 'CTEAM00001', escalations: 'CESC000001' } }), fetchImpl)
    const reply = (await call(tm, 1, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', text: 'FYI: merged.', thread_ts: '500.5' } })) as { result?: { isError?: boolean; content?: { text: string }[] } }
    expect(reply.result?.isError).toBe(true)
    expect(reply.result?.content?.[0].text).toMatch(/one level above you/)
    expect(calls).toHaveLength(0)
    const pm = new SlackMcp(context({ role: 'pm', channels: { team: 'CTEAM00001', escalations: 'CESC000001' } }), fetchImpl)
    await call(pm, 2, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', text: 'Merged after the checks passed.', thread_ts: '500.5' } })
    expect(calls).toHaveLength(1)
  })

  it('M2d refuses a new escalations ask without numbered steps, a way to answer, short steps or with a commit in a step', async () => {
    const { calls, fetchImpl } = slack({ 'chat.postMessage': { ok: true, ts: '300.3', channel: 'CESC000001' } })
    const pm = new SlackMcp(context({ role: 'pm', channels: { team: 'CTEAM00001', escalations: 'CESC000001' } }), fetchImpl)
    const post = async (id: number, text: string, thread_ts?: string) =>
      (await call(pm, id, 'tools/call', { name: 'slack_post', arguments: { channel: 'escalations', text, ...(thread_ts ? { thread_ts } : {}) } })) as { result?: { isError?: boolean; content?: { text: string }[] } }
    const bare = await post(1, 'Per ADR-0040 check 4 needs the bench.')
    expect(bare.result?.isError).toBe(true)
    expect(bare.result?.content?.[0].text).toMatch(/no numbered steps/)
    expect(bare.result?.content?.[0].text).toMatch(/how to answer/)
    const hashed = await post(2, 'Check the panel (5 min).\n1. Run the install on a0f91eb.\nReply pass or fail.')
    expect(hashed.result?.content?.[0].text).toMatch(/commit or an ADR/)
    const long = await post(3, `Check it.\n1. ${'word '.repeat(21)}\nReply pass.`)
    expect(long.result?.content?.[0].text).toMatch(/more than 20 words/)
    expect(calls).toHaveLength(0)
    await post(4, OK_ASK)
    await post(5, 'Thanks, done.', '300.3')
    await post(6, 'FYI: Sprint 2 is Prepared.')
    expect(calls).toHaveLength(3)
  })

  it('M2e accepts commits and ADRs in the Details part', () => {
    expect(escalationAskProblem(`${OK_ASK}\nDetails:\nADR-0040, commit a0f91eb.`)).toBeUndefined()
  })
})

describe('mentions by member id', () => {
  it('M9 turns @U… into a Slack mention, leaves real mentions and names alone', async () => {
    const { linkMentions } = await import('../src/core/slackMcp')
    expect(linkMentions('@U0FOUNDER01 Reconnect the tablet')).toBe('<@U0FOUNDER01> Reconnect the tablet')
    expect(linkMentions('ask <@U0FOUNDER01> or @ray')).toBe('ask <@U0FOUNDER01> or @ray')
  })
})

describe('who must act', () => {
  it('M10 names a role, never a kind of holder', async () => {
    const { KIND_OF_HOLDER } = await import('../src/core/slackMcp')
    expect(KIND_OF_HOLDER.test('No ZITADEL credentials are on the stage machine, so this is person-only.')).toBe(true)
    expect(KIND_OF_HOLDER.test('Waiting on: Founders. Only the Founders hold the credentials.')).toBe(false)
  })

  it('M11 leaves the "Waiting for you" list to the app', async () => {
    const { WAITING_LIST_POST } = await import('../src/core/slackMcp')
    expect(WAITING_LIST_POST.test('*Waiting for you* (updated 2026-12-02 20:12 UTC)\n1. client#113 — run the check')).toBe(true)
    expect(WAITING_LIST_POST.test('<@U0FOUNDER01> *Waiting for you* (updated 20:19 UTC): 1 item.')).toBe(true)
    expect(WAITING_LIST_POST.test('Waiting for you: client#113')).toBe(true)
    expect(WAITING_LIST_POST.test('Sign in once on the demo tablet; this item is waiting for you to reply pass.')).toBe(false)
  })
})
