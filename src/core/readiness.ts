import type { BoardItem } from './github'
import type { FactoryProject } from './factory'
import type { SlackStatus } from './slack'
import type { WorkerConfig, WorkerState } from './worker'
import type { WorkerPipeline } from './pipelines'
import { githubPickupTriggers } from './connectors'

/**
 * "Can the team run on its own?" (docs/REPO-SETUP.md): a list of checks with what to fix, for the person starting
 * a sprint. It only reads; it never changes anything.
 */
export interface Check {
  id: string
  title: string
  state: 'ok' | 'warn' | 'bad'
  detail: string
}

export interface ReadinessInput {
  /** The app's own channel (limits, downtime): `appChannel` in the notification settings. */
  appChannel?: string
  project: FactoryProject
  /** Worker states of the project, already adjusted for dead processes. */
  workers: { state: WorkerState; config?: WorkerConfig; pipelines: WorkerPipeline[]; hasOwnPipelines: boolean }[]
  slack: { appToken: boolean; botToken: boolean; status?: SlackStatus }
  channelInfo?: (channel: string) => Promise<{ name: string; isMember: boolean; isArchived: boolean }>
  /** The project board, when the repository pipeline file says where it is. */
  board?: () => Promise<{ items: BoardItem[] } | { error: string } | { missing: true }>
  /** The escalations channel (people.json), where the Project Manager asks the Founders. */
  escalationsChannel?: string
}

const check = (id: string, title: string, state: Check['state'], detail: string): Check => ({ id, title, state, detail })

/** A model name without the provider's variant marks (`:cloud`, `[1m]`), so the same model compares equal. */
export function baseModel(model: string | undefined): string {
  return (model ?? '').toLowerCase().replace(/\[1m\]$/, '').replace(/:cloud$/, '').trim()
}

/**
 * Where one model reviews work it wrote: a Contributor's stages named "review" (the repositories' review stages) and
 * the Team Manager's review, against the models of the stages that write the work. One sentence per model.
 */
export function sameModelReviews(collaborators: ReadinessInput['workers'], manager: ReadinessInput['workers'][number] | undefined): string[] {
  const writes = new Map<string, Set<string>>()
  const reviews = new Map<string, Set<string>>()
  const add = (map: Map<string, Set<string>>, model: string | undefined, who: string) => {
    const key = baseModel(model)
    if (!key) return
    map.set(key, (map.get(key) ?? new Set()).add(who))
  }
  for (const worker of collaborators) {
    if (worker.state.driver === 'person' || !worker.config) continue
    const name = worker.state.displayName ?? worker.state.name
    const stages = worker.config.stages ?? {}
    add(writes, worker.config.model, name)
    for (const [stage, settings] of Object.entries(stages)) {
      if (/review/i.test(stage)) add(reviews, settings.model ?? worker.config.model, `${stage} (${name})`)
      else add(writes, settings.model ?? worker.config.model, name)
    }
  }
  if (manager && manager.state.driver !== 'person' && manager.config) {
    // The review step's own model when its pipeline sets one, else the Team Manager's.
    const step = manager.pipelines.find((pipeline) => pipeline.id === 'human-review')?.nodes.find((node) => node.type === 'step')
    const model = step && step.type === 'step' && step.model ? step.model : manager.config.model
    add(reviews, model, `the Team Manager's review (${manager.state.displayName ?? manager.state.name})`)
  }
  return [...reviews.entries()]
    .filter(([model]) => writes.has(model))
    .map(([model, who]) => `${model} reviews work it wrote (${[...writes.get(model) as Set<string>].join(', ')}): ${[...who].join(', ')}.`)
}

export async function sprintReadiness(input: ReadinessInput): Promise<Check[]> {
  const out: Check[] = []
  const { project, slack } = input

  if (!slack.appToken || !slack.botToken) {
    out.push(check('slack-tokens', 'Slack tokens', 'bad', `${!slack.appToken ? 'The app token (xapp-) is not saved. ' : ''}${!slack.botToken ? 'The bot token (xoxb-) is not saved. ' : ''}Paste them in Configuration → Slack.`))
  } else out.push(check('slack-tokens', 'Slack tokens', 'ok', 'App token and bot token are saved.'))
  if (slack.status?.state === 'connected') out.push(check('slack-connected', 'Slack connection', 'ok', 'The app is listening to Slack.'))
  else out.push(check('slack-connected', 'Slack connection', 'bad', `Not connected (${slack.status?.state ?? 'unknown'}${slack.status?.error ? ': ' + slack.status.error : ''}). Messages in Slack are not seen until it connects.`))

  // The channels above the teams: the project's (Team Managers ask the Project Manager there) and the escalations one.
  const above: [string, string, string | undefined][] = [
    ['channel-project', 'Project channel', project.slackChannel],
    ['channel-escalations', 'Escalations channel', input.escalationsChannel],
    ['channel-app', "The app's channel", input.appChannel],
  ]
  for (const [id, title, channel] of above) {
    if (!channel) {
      out.push(check(id, title, id === 'channel-project' ? 'bad' : 'warn', id === 'channel-project' ? 'Not set (Configuration → project → Slack): the Team Managers ask the Project Manager there.' : id === 'channel-app' ? 'Not set (Subscriptions → Alerts): limit warnings and downtime reach only Notifications.' : 'Not set (Notifications → Founders and escalations): questions to the Founders and the review gate need it.'))
      continue
    }
    if (!input.channelInfo) continue
    try {
      const info = await input.channelInfo(channel)
      if (info.isArchived) out.push(check(id, title, 'bad', `#${info.name} is archived.`))
      else if (!info.isMember) out.push(check(id, title, 'bad', `The bot is not in #${info.name}: in Slack, write /invite @<the app> there. Until then the app does not see what is said there.`))
      else out.push(check(id, title, 'ok', `#${info.name}, the bot is in it.`))
    } catch (err) {
      out.push(check(id, title, 'warn', `Could not check it: ${(err as Error).message}`))
    }
  }

  for (const team of project.teams) {
    const label = `Team ${team.name}`
    // A team with no workers is not part of this sprint: nothing to check there.
    // A team whose workers are all stopped (never switched on) is not part of this sprint: nothing to check there.
    if (!input.workers.some((worker) => (worker.state.teamId ?? 'development') === team.id && worker.state.status !== 'stopped')) {
      out.push(check(`unused-${team.id}`, label, 'ok', 'Not in use: its workers are not switched on.'))
      continue
    }
    const channel = team.settings?.slackChannel
    if (!channel) {
      out.push(check(`channel-${team.id}`, `${label}: Slack channel`, 'bad', 'No channel id is set. Create it from the Team Manager page (Slack) or paste its id.'))
    } else if (input.channelInfo) {
      try {
        const info = await input.channelInfo(channel)
        if (info.isArchived) out.push(check(`channel-${team.id}`, `${label}: Slack channel`, 'bad', `#${info.name} is archived.`))
        else if (!info.isMember) out.push(check(`channel-${team.id}`, `${label}: Slack channel`, 'bad', `The bot is not in #${info.name}: in Slack, write /invite @<the app> there.`))
        else out.push(check(`channel-${team.id}`, `${label}: Slack channel`, 'ok', `#${info.name}, the bot is in it.`))
      } catch (err) {
        out.push(check(`channel-${team.id}`, `${label}: Slack channel`, 'warn', `Could not check it: ${(err as Error).message}`))
      }
    }
    const members = input.workers.filter((worker) => (worker.state.teamId ?? 'development') === team.id)
    const manager = members.find((worker) => worker.state.role === 'manager')
    if (manager?.state.driver === 'person') out.push(check(`tm-${team.id}`, `${label}: Team Manager`, 'ok', 'Held by a person: requests to the Team Manager wait for them in Slack, and the app tells them.'))
    else if (!manager) out.push(check(`tm-${team.id}`, `${label}: Team Manager`, 'warn', 'There is none: requests to @TM only appear in Slack and you answer them yourself (fine when you act as the Team Manager).'))
    else if (manager.state.status !== 'running') out.push(check(`tm-${team.id}`, `${label}: Team Manager`, 'warn', 'It is off: requests to @TM only appear in Slack and you answer them yourself (fine when you act as the Team Manager). Switch it on to automate it.'))
    else {
      const wanted = ['select-batch', 'human-review', 'decide']
      const missing = wanted.filter((id) => !manager.pipelines.some((pipeline) => pipeline.id === id && pipeline.enabled))
      if (missing.length) out.push(check(`tm-${team.id}`, `${label}: Team Manager`, 'warn', `It is on, but these pipelines are missing or off: ${missing.join(', ')}.`))
      else out.push(check(`tm-${team.id}`, `${label}: Team Manager`, 'ok', 'On, with the batch, review and decide pipelines.'))
    }
    // Who the TM asks above it follows the roles: the project's Project Manager, in the project channel.
    const pm = input.workers.find((worker) => worker.state.role === 'pm')
    if (!project.slackChannel) out.push(check(`escalate-${team.id}`, `${label}: who the Team Manager asks above it`, 'bad', 'The project channel is not set (Configuration → project → Slack): the Team Manager asks the Project Manager there.'))
    else out.push(check(`escalate-${team.id}`, `${label}: who the Team Manager asks above it`, 'ok', `${pm ? pm.state.displayName ?? pm.state.name : 'The Project Manager'}, in the project channel.`))

    const collaborators = members.filter((worker) => (worker.state.role ?? 'issues') === 'issues')
    if (!collaborators.length) out.push(check(`collabs-${team.id}`, `${label}: collaborators`, 'bad', 'There are none.'))
    for (const worker of collaborators) {
      const name = worker.state.displayName ?? worker.state.name
      const notes: string[] = []
      let state: Check['state'] = 'ok'
      if (worker.state.driver === 'person') {
        out.push(check(`collab-${worker.state.name}`, `Contributor ${name}`, 'ok', 'Held by a person: the app starts no sessions for it.'))
        continue
      }
      if (worker.state.status !== 'running') {
        notes.push(`it is ${worker.state.status === 'paused' ? 'paused' : 'off'}, so it will not pick up issues`)
        state = 'warn'
      }
      if (!slack.botToken) {
        notes.push('it cannot post in Slack (no bot token)')
        state = 'bad'
      }
      if (worker.hasOwnPipelines && githubPickupTriggers(worker.pipelines).length === 0) {
        notes.push('its own pipelines have no GitHub Start trigger, so it picks any issue in its scope')
        state = state === 'bad' ? 'bad' : 'warn'
      }
      out.push(check(`collab-${worker.state.name}`, `Contributor ${name}`, state, notes.length ? notes.join('; ') + '.' : worker.hasOwnPipelines ? 'On, with its own pipelines.' : 'On, with the default pipelines.'))
    }
    const same = sameModelReviews(collaborators, manager)
    if (same.length) out.push(check(`models-${team.id}`, `${label}: who reviews with which model`, 'warn', same.join(' ') + ' Different models catch different mistakes: where cost allows, give one review another model (even only some of the time). Advice only.'))
  }

  if (input.board) {
    const board = await input.board()
    if ('missing' in board) out.push(check('board', 'Project board', 'warn', 'The repository pipeline file has no wip (project) settings, so Column, Scope and Priority triggers cannot be used.'))
    else if ('error' in board) out.push(check('board', 'Project board', 'bad', `It could not be read: ${board.error}. Check the GitHub login has the project scope.`))
    else {
      const withScope = board.items.filter((item) => item.scope).length
      const withPriority = board.items.filter((item) => item.priority).length
      const notes = [`${board.items.length} items`]
      let state: Check['state'] = 'ok'
      if (board.items.length > 0 && withScope === 0) { notes.push('none has a Scope value (the field must be called "Scope", or set wip.scopeField in the repository pipeline file; a field of another kind than text, single select, number or iteration is not read)'); state = 'warn' }
      if (board.items.length > 0 && withPriority === 0) { notes.push('none has a Priority value (the field must be called "Priority", or set wip.priorityField in the repository pipeline file; or no issue has a value yet)'); state = 'warn' }
      out.push(check('board', 'Project board', state, notes.join('; ') + '.'))
    }
  }
  out.push(check('repo-rules', 'Way of working', 'warn', "Check by hand: the sessions follow the rules written in the repositories (CONTRIBUTING.md, and docs/agents/pipeline.md) and add none of their own. If the way of working changed, nothing here needs to change."))
  return out
}
