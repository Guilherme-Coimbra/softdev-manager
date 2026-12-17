import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerEscalation, gatedFiles, globMatches, parsePeople, peopleNamed, readEscalations, recordEscalation, slackLink } from '../src/core/people'

const people = [{ name: 'Alex Doe', slackUserId: 'U0ALEXDOE', role: 'Founder' }, { name: 'Sam', slackUserId: 'U0SAMDOE001', role: 'Founder' }, { name: 'Rosa', slackUserId: 'U0RITA00001', role: 'Engineering lead' }]

describe('the people above the project roles', () => {
  it('checks ids and drops empty rows', () => {
    expect(parsePeople({ escalationsChannel: 'C0ESC00001', people: [...people, { name: '', slackUserId: '' }] }).people).toHaveLength(3)
    expect(() => parsePeople({ people: [{ name: 'X', slackUserId: 'nope' }] })).toThrow('member id')
    expect(() => parsePeople({ escalationsChannel: '#escalations', people: [] })).toThrow('channel id')
  })

  it('finds them by full name, first name or role', () => {
    expect(peopleNamed(people, 'alex').map((person) => person.name)).toEqual(['Alex Doe'])
    expect(peopleNamed(people, '@Sam').map((person) => person.name)).toEqual(['Sam'])
    expect(peopleNamed(people, 'Founders')).toHaveLength(2)
    expect(peopleNamed(people, 'engineering lead').map((person) => person.name)).toEqual(['Rosa'])
    expect(peopleNamed(people, 'ray')).toEqual([])
  })

  it('records a question once and its first answer', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-people-'))
    const entry = { channel: 'C0ESC00001', ts: '1.1', worker: 'acme-pm', text: 'Scope?', at: '2026-11-25T10:00:00Z' }
    await recordEscalation(root, entry)
    await recordEscalation(root, entry)
    expect(await readEscalations(root)).toHaveLength(1)
    await answerEscalation(root, 'C0ESC00001', '1.1', '<@U0ALEXDOE>', '2026-11-25T11:00:00Z')
    await answerEscalation(root, 'C0ESC00001', '1.1', '<@U0SAMDOE001>', '2026-11-25T12:00:00Z')
    expect((await readEscalations(root))[0]).toMatchObject({ answeredBy: '<@U0ALEXDOE>', answeredAt: '2026-11-25T11:00:00Z' })
    expect(slackLink('C0ESC00001', '1700000000.000001')).toBe('https://slack.com/archives/C0ESC00001/p1700000000000001')
  })

  it('knows the files only the founders decide on', () => {
    expect(globMatches('**/adr/**', 'docs/adr/0018.md')).toBe(true)
    expect(globMatches('**/package.json', 'package.json')).toBe(true)
    expect(globMatches('**/package.json', 'frontend/package.json')).toBe(true)
    expect(globMatches('.github/**', '.github/workflows/ci.yml')).toBe(true)
    expect(globMatches('CONTRIBUTING.md', 'docs/CONTRIBUTING.md')).toBe(false)
    expect(gatedFiles(['src/a.ts', 'backend/crates/core/Cargo.toml', 'docs/adr/0018.md', 'docs/agents/prepare.md', '.github/workflows/ci.yml', 'README.md'])).toEqual(['docs/agents/prepare.md', '.github/workflows/ci.yml'])
  })
})
