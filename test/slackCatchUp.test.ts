import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { catchUp, noteSeen, readCursors } from '../src/core/slackCatchUp'
import { SlackConnector, type SlackMessage, type SlackStore } from '../src/core/slack'
import { rememberThread } from '../src/core/slackThreads'
import { recordEscalation } from '../src/core/people'

const memoryStore = (): SlackStore => {
  const seen = new Set<string>()
  return { has: async (id) => seen.has(id), add: async (id) => void seen.add(id) }
}

describe('catching up with Slack after a reconnection', () => {
  it('replays nothing the first time, then delivers new messages and thread replies in order', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-catch-'))
    const delivered: SlackMessage[] = []
    const api = async (method: string, params: Record<string, string>) => {
      if (method === 'conversations.history') return { ok: true, messages: [{ ts: '205.0', text: '@TM o/r#1 new question', user: 'U1' }, { ts: '150.0', text: 'old', user: 'U1' }, { ts: '206.0', subtype: 'channel_join', text: 'joined' }] }
      if (method === 'conversations.replies' && params.ts === '100.0') return { ok: true, messages: [{ ts: '100.0', text: 'root' }, { ts: '210.0', thread_ts: '100.0', text: 'a reply', user: 'U2' }] }
      return { ok: false }
    }
    expect(await catchUp(root, ['C1'], api, (message) => delivered.push(message), 200_000)).toBe(0)
    expect((await readCursors(root)).C1).toBe('200.000000')
    await rememberThread(root, { channel: 'C1', ts: '100.0', author: 'acme', issue: 'o/r#1', at: new Date().toISOString() })
    expect(await catchUp(root, ['C1'], api, (message) => delivered.push(message), 300_000)).toBe(2)
    expect(delivered.map((message) => [message.ts, message.threadTs, message.text])).toEqual([
      ['205.0', undefined, '@TM o/r#1 new question'],
      ['210.0', '100.0', 'a reply'],
    ])
    expect((await readCursors(root)).C1).toBe('210.0')
    await noteSeen(root, 'C1', '220.0')
    expect((await readCursors(root)).C1).toBe('220.0')
  })

  it('reads the replies to a question asked in the escalations channel, which the channel history does not list', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-catch-'))
    const delivered: SlackMessage[] = []
    const api = async (method: string, params: Record<string, string>) => {
      if (method === 'conversations.history') return { ok: true, messages: [] }
      if (method === 'conversations.replies' && params.ts === '120.0') return { ok: true, messages: [{ ts: '120.0', text: 'Approve?' }, { ts: '230.0', thread_ts: '120.0', text: 'yes', user: 'U9' }] }
      return { ok: false }
    }
    await catchUp(root, ['CE'], api, (message) => delivered.push(message), 200_000)
    await recordEscalation(root, { channel: 'CE', ts: '120.0', worker: 'acme-pm', text: 'Approve?', at: new Date().toISOString() })
    expect(await catchUp(root, ['CE'], api, (message) => delivered.push(message), 300_000)).toBe(1)
    expect(delivered.map((message) => [message.threadTs, message.text])).toEqual([['120.0', 'yes']])
  })

  it('reads a reply in a thread it never recorded, even under a deleted first message', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-catch-'))
    const delivered: SlackMessage[] = []
    const api = async (method: string, params: Record<string, string>) => {
      if (method === 'conversations.history') return { ok: true, messages: [{ ts: '150.0', subtype: 'tombstone', text: 'This message was deleted.', latest_reply: '240.0', reply_count: 2 }] }
      if (method === 'conversations.replies' && params.ts === '150.0') return { ok: true, messages: [{ ts: '150.0', subtype: 'tombstone', text: '' }, { ts: '240.0', thread_ts: '150.0', text: 'no changes needed', user: 'U9' }] }
      return { ok: false }
    }
    await catchUp(root, ['CE'], api, (message) => delivered.push(message), 200_000)
    expect(await catchUp(root, ['CE'], api, (message) => delivered.push(message), 300_000)).toBe(1)
    expect(delivered.map((message) => [message.threadTs, message.text])).toEqual([['150.0', 'no changes needed']])
  })

  it('reads a reaction on an unanswered escalations question as a message of its own', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-catch-'))
    const delivered: SlackMessage[] = []
    const api = async (method: string, params: Record<string, string>) => {
      if (method === 'conversations.history') return { ok: true, messages: [] }
      if (method === 'conversations.replies' && params.ts === '120.0') return { ok: true, messages: [{ ts: '120.0', text: 'Approve?', reactions: [{ name: 'white_check_mark', users: ['U9'] }] }] }
      return { ok: false }
    }
    await catchUp(root, ['CE'], api, (message) => delivered.push(message), 200_000)
    await recordEscalation(root, { channel: 'CE', ts: '120.0', worker: 'acme-pm', text: 'Approve?', at: new Date().toISOString() })
    await catchUp(root, ['CE'], api, (message) => delivered.push(message), 300_000)
    expect(delivered).toEqual([expect.objectContaining({ id: 'CE:120.0:white_check_mark:U9', threadTs: '120.0', user: 'U9', reaction: 'white_check_mark' })])
  })

  it('reads back past the cursor when asked, so a message the live connection missed is still handled', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-catch-'))
    const api = async (method: string) =>
      method === 'conversations.history' ? { ok: true, messages: [{ ts: '1000.0', text: '@elon o/r#1 missed live', user: 'U1' }, { ts: '1200.0', text: 'seen live', user: 'U1' }] } : { ok: false }
    await noteSeen(root, 'C1', '1200.0')
    const plain: SlackMessage[] = []
    await catchUp(root, ['C1'], api, (message) => plain.push(message), 1_300_000)
    expect(plain).toHaveLength(0)
    const swept: SlackMessage[] = []
    await catchUp(root, ['C1'], api, (message) => swept.push(message), 1_300_000, 3600)
    expect(swept.map((message) => message.ts)).toEqual(['1000.0', '1200.0'])
    expect((await readCursors(root)).C1).toBe('1200.0')
  })

  it('marks a message handled only after it was handled', async () => {
    const store = memoryStore()
    let release: () => void = () => {}
    const connector = new SlackConnector({ appToken: 'xapp', store }, () => new Promise<void>((resolve) => (release = resolve)))
    connector.deliver({ id: 'C1:400.0', channel: 'C1', ts: '400.0', text: 'slow' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await store.has('C1:400.0')).toBe(false)
    release()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await store.has('C1:400.0')).toBe(true)
  })

  it('lets the queue go on past a message that never finishes, says so, and does not start it twice', async () => {
    const store = memoryStore()
    const handled: string[] = []
    const slow: string[] = []
    const connector = new SlackConnector({ appToken: 'xapp', store, slowMs: 30, onSlow: (message) => void slow.push(message.ts) }, (message) =>
      message.text === 'stuck' ? new Promise<void>(() => {}) : void handled.push(message.text),
    )
    connector.deliver({ id: 'C1:500.0', channel: 'C1', ts: '500.0', text: 'stuck' })
    connector.deliver({ id: 'C1:501.0', channel: 'C1', ts: '501.0', text: 'next' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(slow).toEqual(['500.0'])
    expect(handled).toEqual(['next'])
    expect(await store.has('C1:500.0')).toBe(false)
    connector.deliver({ id: 'C1:500.0', channel: 'C1', ts: '500.0', text: 'stuck' })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(slow).toEqual(['500.0'])
  })

  it('handles a message once whether it comes live or from the catch-up', async () => {
    const handled: string[] = []
    const connector = new SlackConnector({ appToken: 'xapp', store: memoryStore() }, (message) => void handled.push(message.text))
    connector.deliver({ id: 'Ev1', channel: 'C1', ts: '300.0', text: 'hello' })
    connector.deliver({ id: 'C1:300.0', channel: 'C1', ts: '300.0', text: 'hello' })
    connector.deliver({ id: 'Ev1', channel: 'C1', ts: '300.0', text: 'hello' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(handled).toEqual(['hello'])
  })
})
