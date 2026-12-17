import { describe, expect, it } from 'vitest'
import { namesFounder, waitingListText, waitingOnLine, waitsOn } from '../src/core/waitingList'

const people = [{ name: 'Alex Doe', slackUserId: 'U1', role: 'Founder' }]
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 30, 10, minutes)).toISOString()

describe('the founders waiting list', () => {
  it('reads the role from a "Waiting on:" line, in plain or bold text', () => {
    expect(waitingOnLine('## Implement: waiting\n\nWaiting on: Engineering lead\n')).toBe('Engineering lead')
    expect(waitingOnLine('**Waiting on:** Team Manager')).toBe('Team Manager')
    expect(waitingOnLine('Nothing here')).toBeUndefined()
  })

  it('the newest "Waiting on" line wins; an older hand-off without it counts only when it names a founder role', () => {
    expect(waitsOn([{ body: 'Waiting on: Founder', createdAt: at(1) }, { body: 'Waiting on: Team Manager', createdAt: at(2) }], people)).toBe('Team Manager')
    // a newer comment without the line makes an older hand-off out of date
    expect(waitsOn([{ body: '## Prepare: waiting\n\nIt asks the Engineering lead.', createdAt: at(1) }, { body: '## Outcome\n\nNow waits only on #249.', createdAt: at(2) }], people)).toBeUndefined()
    expect(waitsOn([{ body: '## Implement: waiting\n\nIt asks the Engineering lead to run steps 1-6.', createdAt: at(1) }], people)).toBe('Engineering lead')
    expect(waitsOn([{ body: '## Implement: waiting\n\nThe Team Manager decides.', createdAt: at(1) }], people)).toBe('Team Manager')
  })

  it('founder roles are the people\'s roles and names, "founder" and the Engineering lead', () => {
    expect(namesFounder('Engineering lead', people)).toBe(true)
    expect(namesFounder('Founder', people)).toBe(true)
    expect(namesFounder('Project Manager', people)).toBe(false)
  })

  it('writes one line per item, with what to do first and how to answer', () => {
    const text = waitingListText([{ key: 'o/r#7', title: 'Register the app', url: 'https://x/7', role: 'Founder' }], '<@U1>', new Date(at(5)))
    expect(text.split('\n')[0]).toContain('<@U1> *Waiting for you*')
    expect(text).toContain('1. <https://x/7|o/r#7> Register the app (waiting on: Founder)')
    expect(text).toContain('Answer on the issue')
    expect(waitingListText([], '<@U1>', new Date(at(5)))).toContain('Nothing waits for you now.')
  })
})
