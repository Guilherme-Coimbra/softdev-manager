import { describe, expect, it } from 'vitest'
import { roleBrief } from '../src/core/roleBrief'

describe('role brief', () => {
  it('names the holder, role, team and project, and points at the repository rules instead of restating them', () => {
    const brief = roleBrief({ name: 'TM - Paul', role: 'manager', team: 'Software', project: 'Widgets' })
    expect(brief.split('\n').slice(0, 4)).toEqual(['Name: TM - Paul', 'Role: Team Manager', 'Team: Software', 'Project: Widgets'])
    expect(brief).toContain('CONTRIBUTING.md')
    expect(brief).toContain('Never act as if you had the answer')
    expect(brief.split('\n')).toHaveLength(9)
  })

  it('reads as a plain Contributor when the holder is unknown', () => {
    expect(roleBrief({ role: 'issues' })).toMatch(/^Role: Contributor\n/)
  })
  it('a Project Manager has no team line, and a worker may have its own brief', () => {
    expect(roleBrief({ name: 'Nova', role: 'pm', project: 'Widgets' })).not.toContain('Team:')
    const own = roleBrief({ name: 'Alice', role: 'issues', team: 'Software', project: 'Widgets', template: 'Name: {name}\nRole: {role}\nTeam: {team}\n\nKeep pull requests small.', attended: true })
    expect(own).toBe('Name: Alice\nRole: Contributor\nTeam: Software\n\nKeep pull requests small.')
  })

  it('an Advisor is told it is outside the company and sees only the meeting', () => {
    const brief = roleBrief({ name: 'Mary', role: 'advisor', project: 'Widgets' })
    expect(brief.split('\n').slice(0, 2)).toEqual(['Name: Mary', 'Role: Advisor to the founders of Widgets'])
    expect(brief).toContain("not the company's code")
    expect(brief).not.toContain('CONTRIBUTING')
    expect(brief).not.toContain('Slack')
  })
})
