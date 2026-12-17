import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanEscalations, issuesNamed } from '../src/core/escalationCleanup'
import type { SlackApi } from '../src/core/slackCatchUp'

const now = Date.parse('2026-12-05T12:00:00Z')
const ts = (iso: string): string => (Date.parse(iso) / 1000).toFixed(6)

function fakeSlack(messages: Record<string, unknown>[], replies: Record<string, Record<string, unknown>[]>): { api: SlackApi; deleted: string[] } {
  const deleted: string[] = []
  const api: SlackApi = async (method, params) => {
    if (method === 'conversations.history') return { ok: true, messages }
    if (method === 'conversations.replies') return { ok: true, messages: replies[params.ts] ?? [] }
    if (method === 'chat.delete') {
      deleted.push(params.ts)
      return { ok: true }
    }
    return { ok: false }
  }
  return { api, deleted }
}

describe('old escalation threads', () => {
  it('EC1 names issues from links and repo#n', () => {
    expect(issuesNamed('<https://github.com/O/widgets/issues/249|x> and api#250, PR #3', 'O').sort()).toEqual(['O/api#250', 'O/widgets#249'])
  })

  it('EC2 saves then deletes a closed, quiet thread (replies first); keeps open, recent and listed ones', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ec-'))
    const old = ts('2026-12-01T10:00:00Z')
    const reply = ts('2026-12-02T10:00:00Z')
    const messages = [
      { ts: old, latest_reply: reply, bot_id: 'B1', text: 'Do r#1' },
      { ts: ts('2026-12-01T11:00:00Z'), bot_id: 'B1', text: 'Do r#2' },
      { ts: ts('2026-12-05T00:00:00Z'), bot_id: 'B1', text: 'Do r#1 again' },
      { ts: ts('2026-12-01T09:00:00Z'), bot_id: 'B1', text: 'Waiting for you: r#1' },
    ]
    const bot = fakeSlack(messages, { [old]: [messages[0], { ts: reply, thread_ts: old, user: 'UFOUNDER', text: 'done' }, { ts: ts('2026-12-02T10:05:00Z'), thread_ts: old, user: 'UOTHER', text: 'ok' }] })
    const user = fakeSlack([], {})
    const result = await cleanEscalations('C1', {
      bot: bot.api,
      user: user.api,
      userIds: ['UFOUNDER'],
      isClosed: async (key) => key === 'O/r#1',
      defaultOwner: 'O',
      keep: [ts('2026-12-01T09:00:00Z')],
      root,
      now,
    })
    expect(result).toEqual({ threads: 1, deleted: 2, left: 1 })
    expect(user.deleted).toEqual([reply])
    expect(bot.deleted).toEqual([old])
    const saved = JSON.parse(readFileSync(join(root, 'connectors', 'escalations-archive.jsonl'), 'utf8').trim())
    expect(saved.messages.map((entry: { text: string }) => entry.text)).toEqual(['Do r#1', 'done', 'ok'])
  })

  it('EC3 deletes a founder\'s post made through the user token with that token, not the bot\'s', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ec-'))
    const old = ts('2026-12-01T10:00:00Z')
    const reply = ts('2026-12-02T10:00:00Z')
    const messages = [{ ts: old, latest_reply: reply, bot_id: 'B0APPBOT002', text: 'Do r#1' }]
    const bot = fakeSlack(messages, { [old]: [messages[0], { ts: reply, thread_ts: old, user: 'UFOUNDER', bot_id: 'B0APPBOT001', text: 'done' }] })
    const user = fakeSlack([], {})
    await cleanEscalations('C1', { bot: bot.api, user: user.api, userIds: ['UFOUNDER'], isClosed: async () => true, defaultOwner: 'O', keep: [], root, now })
    expect(user.deleted).toEqual([reply])
    expect(bot.deleted).toEqual([old])
  })
})
