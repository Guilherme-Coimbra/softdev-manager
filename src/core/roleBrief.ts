/**
 * The first lines of every session a worker runs: who it is, in which team and project, and where its rules are.
 * The rules themselves are the company's (its repositories' contributing rules), never the app's: the app follows
 * the way of working, and the brief only points at it. Kept short so the model spends its attention on the work.
 *
 * Each worker may have its own brief (`brief` in its config), a template with `{name}`, `{role}`, `{team}`,
 * `{project}`; lines whose placeholder is empty are left out. The session's task (the message) follows it.
 */
export interface RoleBriefInput {
  /** The name the worker holds its role under (its Slack persona); absent when unknown. */
  name?: string
  role: 'manager' | 'issues' | 'advisor' | 'pm' | undefined
  /** A session someone talks to (started by hand): it may ask them, and is not told nobody watches. */
  attended?: boolean
  team?: string
  project?: string
  /** The worker's own brief template; the default when absent or blank. */
  template?: string
}

export const ROLE_TITLES: Record<string, string> = { manager: 'Team Manager', issues: 'Contributor', advisor: 'Advisor', pm: 'Project Manager' }

export const DEFAULT_BRIEF = [
  'Name: {name}',
  'Role: {role}',
  'Team: {team}',
  'Project: {project}',
  '',
  "Your rules are the company's way of working: in the repositories (CONTRIBUTING.md, and docs/agents/pipeline.md) and in the company records they point to. Follow them for who does what, labels, reviews, waiting, escalation and meetings.",
  'When someone must act, name the role (for example `Waiting on: Team Manager`) and why that role; say nothing about what kind of holder they are.',
  "You talk with others in Slack (the softdev-slack tool: `issue` posts in the item's thread, `to` addresses someone, `channel` takes a channel's name) and meet them in meetings (the softdev-meeting tool).",
].join('\n')

/**
 * An Advisor is outside the company: someone the founders consult about the market and the business. It knows
 * nothing of the code or the internal tools, so it is not biased by them; it sees only what is said in the meeting.
 */
export const ADVISOR_BRIEF = [
  'Name: {name}',
  'Role: Advisor to the founders of {project}',
  '',
  "You are not part of the company's teams. You know the market, the customers and the business, not the company's code or its internal tools; you see only what is said and attached in this meeting, and what you look up on the web when you can. Give your honest view, ask what you need to know, and say when you do not know.",
].join('\n')

export function roleBrief(input: RoleBriefInput): string {
  const values: Record<string, string> = {
    name: input.name ?? '',
    role: ROLE_TITLES[input.role ?? 'issues'] ?? 'Contributor',
    team: input.team ?? '',
    project: input.project ?? '',
  }
  const template = input.template?.trim() ? input.template : input.role === 'advisor' ? ADVISOR_BRIEF : DEFAULT_BRIEF
  const lines = template
    .split('\n')
    // A header line whose only placeholder is empty ("Team: " for a Project Manager) is left out.
    .filter((line) => !/\{(name|role|team|project)\}/.test(line) || line.replace(/\{(\w+)\}/g, (all, key: string) => values[key] ?? all).trim().replace(/^[^:]*:\s*$/, '') !== '')
    .map((line) => line.replace(/\{(\w+)\}/g, (all, key: string) => values[key] ?? all))
  return [...lines, ...(input.attended ? [] : ['Nobody watches this session. When you need an answer, ask where the rules say and end the session. The work waits, and you are woken when the answer comes. Never act as if you had the answer.'])].join('\n')
}
