/**
 * Creating and archiving the Slack channels of teams and projects with the bot token (docs/SLACK.md). Slack lets
 * an app archive a channel but not delete it, so a removed team's channel is archived: hidden, history kept,
 * restorable from Slack.
 */
export function slackChannelName(...parts: string[]): string {
  const name = parts
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 80)
    .replace(/[-_]+$/g, '')
  return name || 'softdev'
}

type FetchLike = typeof fetch

const FRIENDLY: Record<string, string> = {
  missing_scope: 'the Slack bot needs the channels:manage scope (add it in OAuth & Permissions, then reinstall the app)',
  invalid_auth: 'the Slack bot token is not valid',
  not_authed: 'the Slack bot token is not valid',
  token_revoked: 'the Slack bot token is not valid',
  account_inactive: 'the Slack bot token is not valid',
  restricted_action: 'your Slack workspace does not let apps manage channels',
}

/** Slack's reading methods (`conversations.info`, `.replies`, ...) refuse a JSON body (invalid_arguments): they take a form. */
async function call(token: string, method: string, body: Record<string, unknown>, fetchImpl: FetchLike, form = false): Promise<Record<string, unknown>> {
  const response = await fetchImpl(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8' },
    body: form ? new URLSearchParams(Object.entries(body).map(([key, value]): [string, string] => [key, String(value)])).toString() : JSON.stringify(body),
  })
  return (await response.json()) as Record<string, unknown>
}

/** Creates a public channel and returns its id. */
export async function createSlackChannel(token: string, name: string, fetchImpl: FetchLike = fetch): Promise<string> {
  const result = await call(token, 'conversations.create', { name, is_private: false }, fetchImpl)
  if (result.ok === true) {
    const id = (result.channel as { id?: unknown } | undefined)?.id
    if (typeof id === 'string') return id
    throw new Error('Slack created the channel but did not return its id')
  }
  const error = String(result.error ?? 'unknown error')
  if (error === 'name_taken') {
    throw new Error(`a Slack channel named #${name} already exists: paste its id in the Slack channel field instead (channel details → About)`)
  }
  throw new Error(FRIENDLY[error] ?? `Slack answered ${error}`)
}

export async function archiveSlackChannel(token: string, channel: string, fetchImpl: FetchLike = fetch): Promise<void> {
  const result = await call(token, 'conversations.archive', { channel }, fetchImpl)
  if (result.ok === true) return
  const error = String(result.error ?? 'unknown error')
  throw new Error(FRIENDLY[error] ?? `Slack answered ${error}`)
}

/** Adds people (member ids `U…`) to a channel. Already being in it is fine. */
export async function inviteToSlackChannel(token: string, channel: string, users: string[], fetchImpl: FetchLike = fetch): Promise<void> {
  const result = await call(token, 'conversations.invite', { channel, users: users.join(',') }, fetchImpl)
  if (result.ok === true) return
  const error = String(result.error ?? 'unknown error')
  if (error === 'already_in_channel') return
  if (error === 'user_not_found' || error === 'users_list_not_supplied') throw new Error('Slack does not know that member id (profile → Copy member ID)')
  throw new Error(FRIENDLY[error] ?? `Slack answered ${error}`)
}

/** Whether the bot can see the channel, is in it, and the channel is not archived. */
export async function slackChannelInfo(
  token: string,
  channel: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ name: string; isMember: boolean; isArchived: boolean }> {
  const result = await call(token, 'conversations.info', { channel }, fetchImpl, true)
  if (result.ok !== true) {
    const error = String(result.error ?? 'unknown error')
    if (error === 'channel_not_found') throw new Error('Slack does not know that channel id (or the bot cannot see it)')
    throw new Error(FRIENDLY[error] ?? `Slack answered ${error}`)
  }
  const info = (result.channel ?? {}) as { name?: unknown; is_member?: unknown; is_archived?: unknown }
  return { name: String(info.name ?? ''), isMember: info.is_member === true, isArchived: info.is_archived === true }
}
