import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  appendNotification,
  formatNotification,
  markNotificationsRead,
  markNotificationsUnread,
  readNotifications,
  readNotificationSettings,
  sendSlackNotification,
  writeNotificationSettings,
} from '../src/core/notifications'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sdm-notifications-'))
  roots.push(dir)
  return dir
}

describe('N1 notification inbox', () => {
  it('N1 appends newest-first items and tracks read ids', async () => {
    const dir = root()
    const first = await appendNotification(dir, {
      kind: 'human-review',
      issue: 'o/r#1',
      title: 'Add a settings page',
      message: 'human-review: Test',
    })
    const second = await appendNotification(dir, {
      kind: 'blocked',
      issue: 'o/r#2',
      message: 'blocked: waiting:decision',
    })

    const all = await readNotifications(dir)
    expect(all.items.map((item) => item.id)).toEqual([second.id, first.id])
    expect(all.unread).toBe(2)
    expect(all.items[1]).toMatchObject({ issue: 'o/r#1', read: false })

    await markNotificationsRead(dir, [first.id])
    const one = await readNotifications(dir)
    expect(one.unread).toBe(1)
    expect(one.items.find((item) => item.id === first.id)?.read).toBe(true)

    await markNotificationsRead(dir)
    expect((await readNotifications(dir)).unread).toBe(0)
    expect((await readNotifications(dir, 1)).items).toHaveLength(1)

    await markNotificationsUnread(dir, [first.id])
    const toggled = await readNotifications(dir)
    expect(toggled.unread).toBe(1)
    expect(toggled.items.find((item) => item.id === first.id)?.read).toBe(false)
  })
})

describe('N2 notification settings', () => {
  it('N2 saves Slack and per-event switches, and validates the webhook', async () => {
    const dir = root()
    const defaults = await readNotificationSettings(dir)
    expect(defaults).toMatchObject({ enabled: true, onHumanReview: true })
    expect(defaults.slackWebhook).toBeUndefined()

    const saved = await writeNotificationSettings(dir, {
      enabled: false,
      slackWebhook: 'https://hooks.slack.com/services/test',
      onBlocked: false,
      onBudget: false,
    })
    expect(saved).toMatchObject({
      enabled: false,
      slackWebhook: 'https://hooks.slack.com/services/test',
      onBlocked: false,
      onBudget: false,
      onHumanReview: true,
    })
    expect(await readNotificationSettings(dir)).toMatchObject({ slackWebhook: 'https://hooks.slack.com/services/test' })

    await expect(writeNotificationSettings(dir, { slackWebhook: 'not a url' })).rejects.toThrow('valid URL')
    await expect(writeNotificationSettings(dir, { slackWebhook: 'ftp://example.com/hook' })).rejects.toThrow('http or https')
    const cleared = await writeNotificationSettings(dir, { slackWebhook: null })
    expect(cleared.slackWebhook).toBeUndefined()
  })
})

describe('N3 Slack delivery', () => {
  it('N3 posts a readable text payload to the configured webhook', async () => {
    let received = ''
    const server = createServer((request, response) => {
      request.on('data', (chunk) => {
        received += chunk
      })
      request.on('end', () => {
        response.writeHead(200).end('ok')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    try {
      const item = {
        id: 'n1',
        at: '2026-11-16T00:00:00.000Z',
        kind: 'human-review' as const,
        issue: 'o/r#42',
        title: 'Add a settings page',
        message: 'human-review: Test',
        url: 'https://github.com/o/r/issues/42',
        read: false,
      }
      await sendSlackNotification(`http://127.0.0.1:${port}/hook`, item)
      const payload = JSON.parse(received) as { text: string }
      expect(payload.text).toContain('[SoftDevry] human-review: o/r#42 — Add a settings page')
      expect(payload.text).toContain('https://github.com/o/r/issues/42')
      expect(formatNotification(item)).toContain('human-review')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
