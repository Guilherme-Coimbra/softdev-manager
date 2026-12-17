import type { Factory, FactoryProject } from './factory'
import type { PipelineInstance } from './instances'
import { isPerson, type SlackMessage } from './slack'

/** Whose channel a message came in: a team's (then `teamId` is set) or the project's. */
export interface SlackScope {
  project: FactoryProject
  teamId?: string
}

export function scopeOfChannel(factory: Factory, channel: string): SlackScope | undefined {
  for (const project of factory.projects) {
    for (const team of project.teams) {
      if (team.settings?.slackChannel === channel) return { project, teamId: team.id }
    }
  }
  for (const project of factory.projects) {
    if (project.slackChannel === channel) return { project }
  }
  return undefined
}

/**
 * `org/repo#42`, `repo#42`, or a bare number when the project has a single repository. Any repository of the
 * project's organisation is an issue (the company's process repositories too: `tools#14`, `.github#1`); only
 * the project's own repositories have pipelines, which callers check before handing work out.
 */
export function resolveIssueKey(id: string, project: FactoryProject): string | undefined {
  const names = project.repos.map((entry) => (entry.includes('/') ? entry.split('/')[1] : entry))
  const full = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(id)
  if (full) {
    const ours = project.repos.some((entry) => entry === `${full[1]}/${full[2]}` || entry === full[2]) || full[1].toLowerCase() === project.owner.toLowerCase()
    return ours ? id : undefined
  }
  const short = /^([\w.-]+)#(\d+)$/.exec(id)
  if (short) return `${project.owner}/${short[1]}#${short[2]}`
  const bare = /^#?(\d+)$/.exec(id)
  if (bare && names.length === 1) return `${project.owner}/${names[0]}#${bare[1]}`
  return undefined
}

/**
 * Whether the word after `@` is this worker: its handle, id or display name. In a team channel the team has one
 * manager, so "TM" is enough; in the project channel it must be the worker's own.
 */
export function addressesWorker(addressee: string, worker: { name: string; displayName?: string; handle?: string; aliases?: string[] }, teamChannel: boolean): boolean {
  const wanted = addressee.toLowerCase()
  const own = [worker.name, worker.displayName, worker.handle, ...(worker.aliases ?? [])].filter((entry): entry is string => Boolean(entry)).map((entry) => entry.toLowerCase())
  if (own.includes(wanted)) return true
  return teamChannel && (wanted === 'tm' || wanted === 'team-manager')
}

/**
 * Whether a reply in a thread is for the instance's session. A person's reply always is (the thread is the
 * conversation; `people` are the known people's Slack ids, whose post through the app's user token is theirs). A bot's
 * is only when it starts with `@<the worker>`: every worker posts through one bot, so the session's own messages must
 * not come back to it.
 */
export function deliverable(message: SlackMessage, instance: PipelineInstance, workerNames: string[], people: readonly string[] = []): boolean {
  if (!message.threadTs || !instance.slack) return false
  if (instance.slack.channel !== message.channel || instance.slack.threadTs !== message.threadTs) return false
  if (isPerson(message, people) || !message.botId) return true
  const first = /^\s*@(\S+)/.exec(message.text)?.[1]?.toLowerCase()
  return first !== undefined && workerNames.some((name) => name.toLowerCase() === first)
}

/** What a Slack request adds to the step's prompt: the message, and where to answer it. */
export function slackNote(context: { id: string; content: string; channel: string; thread: string }): string {
  return `Message in Slack about ${context.id} (channel ${context.channel}, thread ${context.thread}): ${context.content}\nAnswer in that thread.`
}
