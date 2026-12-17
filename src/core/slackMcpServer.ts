import { serveNoTools } from './mcpIdle'
import { writeHandover } from './looks'
import { readEscalations, readPeople, recordEscalation, reopenEscalation } from './people'
import { createInterface } from 'node:readline'
import { findProject, readFactory, defaultTeamId } from './factory'
import { resolveJournalRoot } from './journal'
import { personaOf } from './persona'
import { SlackMcp, type SlackMcpContext } from './slackMcp'
import { readSlackBotToken } from './slackConfig'
import { resolveIssueKey } from './slackRoute'
import { itemThread, rememberThread } from './slackThreads'
import { loadWorkerConfig, readWorkerState } from './worker'

/** A worker without an icon of its own shows its role's in Slack, so the role is recognisable at a glance. */
const ROLE_ICONS: Record<string, string> = { pm: ':briefcase:', manager: ':compass:', issues: ':hammer_and_wrench:' }

export function withRoleIcon<T extends { icon?: string }>(persona: T, role: string | undefined): T {
  return persona.icon ? persona : { ...persona, icon: ROLE_ICONS[role ?? 'issues'] ?? ROLE_ICONS.issues }
}

/** What the tool needs to know about the worker that runs it, read when the server starts. */
export async function loadSlackMcpContext(worker: string, root = resolveJournalRoot(), look?: string): Promise<SlackMcpContext> {
  const config = await loadWorkerConfig(worker)
  const state = await readWorkerState(root, worker)
  const project = findProject(await readFactory(root), config.projectId ?? config.project)
  const team = project?.teams.find((entry) => entry.id === (config.teamId ?? defaultTeamId(config.role)))
  const people = await readPeople(root)
  return {
    worker,
    persona: withRoleIcon(personaOf(worker, config, state?.displayName), config.role),
    ...(config.role ? { role: config.role } : {}),
    channels: {
      ...(team?.settings?.slackChannel ? { team: team.settings.slackChannel } : {}),
      ...(project?.slackChannel ? { project: project.slackChannel } : {}),
      ...(people.escalationsChannel ? { escalations: people.escalationsChannel } : {}),
    },
    botToken: readSlackBotToken(),
    people: people.people,
    ...(look
      ? {
          look: {
            handOver: async (what: string) => {
              const done = await writeHandover(root, look, what)
              if (done === 'unknown') throw new Error('this look is no longer known to the app; end here')
              return done === 'already' ? 'Already handed over. Stop here.' : 'Handed over: a session on your normal model will do it. Stop here; this session will be closed.'
            },
          },
        }
      : {}),
    openQuestion: async (issue: string) => {
      const key = project ? resolveIssueKey(issue, project) : undefined
      if (!key) return undefined
      const since = Date.now() - 2 * 24 * 3_600_000
      return (await readEscalations(root)).filter((entry) => entry.issue === key && !entry.answeredAt && entry.kind !== 'gate' && Date.parse(entry.at) > since).pop()?.ts
    },
    itemEscalation: async (issue: string) => {
      const key = project ? resolveIssueKey(issue, project) : undefined
      if (!key) return undefined
      return (await readEscalations(root)).filter((entry) => entry.issue === key && entry.kind !== 'gate').pop()?.ts
    },
    reasked: async (channel: string, ts: string, text: string) => {
      await reopenEscalation(root, channel, ts, worker, text, new Date().toISOString())
    },
    escalated: async (channel: string, ts: string, text: string, issue?: string) => {
      // A list of what waits (the app keeps the founders' one) is not a question.
      if (/\*Waiting for you\*/.test(text)) return
      const key = issue && project ? resolveIssueKey(issue, project) : undefined
      await recordEscalation(root, { channel, ts, worker, text: text.slice(0, 800), ...(key ? { issue: key } : {}), at: new Date().toISOString() })
    },
    ...(project
      ? {
          threads: {
            find: async (channel: string, issue: string) => {
              const key = resolveIssueKey(issue, project)
              return key ? (await itemThread(root, channel, key))?.ts : undefined
            },
            remember: async (channel: string, ts: string, issue: string) => {
              const key = resolveIssueKey(issue, project)
              if (key) await rememberThread(root, { channel, ts, author: personaOf(worker, config, state?.displayName).name, issue: key, at: new Date().toISOString() })
            },
          },
        }
      : {}),
  }
}

/** `softdev slack-mcp`: newline-delimited JSON-RPC on stdin/stdout, for the worker named in SOFTDEV_WORKER. */
export async function runSlackMcpServer(env: Record<string, string | undefined> = process.env): Promise<void> {
  const worker = env.SOFTDEV_WORKER
  // Without a worker (a person's own agy session, `agy.ts`) it offers nothing.
  if (!worker) return serveNoTools('softdev-slack')
  const mcp = new SlackMcp(await loadSlackMcpContext(worker, resolveJournalRoot(), env.SOFTDEV_LOOK || undefined), fetch)
  const lines = createInterface({ input: process.stdin })
  for await (const line of lines) {
    if (!line.trim()) continue
    let request
    try {
      request = JSON.parse(line)
    } catch {
      continue
    }
    const response = await mcp.handle(request)
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`)
  }
}
