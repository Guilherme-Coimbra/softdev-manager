# Slack: setup and conventions

The app **listens** to Slack (Socket Mode: it opens an outbound connection, no public address needed). It never
writes to Slack: Team Managers and collaborators post through a Slack MCP in their own sessions. Design:
`docs/PIPELINES.md`.

## One-time setup

1. **Create the app.** api.slack.com/apps → *Create New App* → *From scratch*, name it (for example `softdev`), pick the workspace.
2. **Socket Mode.** *Settings → Socket Mode* → enable. Create an **App-Level Token** with the scope `connections:write`.
   Copy it (`xapp-…`). Paste it in the console: *Configuration → your project → Overview → Slack → App-level token → Save token*.
   It is stored in `~/.config/softdev-manager/slack.env` (mode 600) and never shown again.
3. **Events.** *Event Subscriptions* → enable → *Subscribe to bot events*: `message.channels` (public channels) and
   `message.groups` (private ones). No request URL is needed with Socket Mode.
4. **Bot scopes.** *OAuth & Permissions → Bot Token Scopes*: `channels:history`, `groups:history`, `chat:write`,
   `channels:read`, `groups:read`, `users:read`, `channels:manage`, `chat:write.customize` (lets messages carry each worker's name and icon). *Install to Workspace* (reinstall after adding scopes).
   The **Bot User OAuth Token** (`xoxb-…`) is used for two things: the app, to create and archive channels (paste it in
   the Slack card → *Bot token*), and the Slack MCP your sessions use to post.
5. **Channels are created for you** when the bot token is saved: a new project gets `#<project>-project` and a new team
   `#<project>-<team>-team` (public), and their ids are filled in. A channel that was not created (existing team, or a failure) has a **Create channel** button next to its channel field. Removing a team or project **archives** its channel
   (Slack does not let an app delete one; restore it from Slack if you need it). If the name is taken or Slack refuses,
   the team or project is still created and the console says why. Existing channels: paste the id instead
   (channel details → *About* → *Channel ID*) in *Configuration → project → Slack → Project channel id*, or
   *team → Team Manager → Slack channel*, and invite the bot there (`/invite @<app>`).
6. **Invite yourself.** In the Slack card, *Your Slack member id* (your Slack profile → ⋮ → *Copy member ID*, `U…`) is invited to every channel the app creates.
7. **The Slack tool for sessions is built in.** Once the bot token is saved, every Team Manager and collaborator session gets
   `softdev-slack` (`softdev slack-mcp`): two tools, `slack_post` and `slack_read_thread`, that post **as the worker's persona**
   and keep the `@handle issue text` format and threads. A step that restricts its MCP servers ("Only the ones ticked")
   loads it when `softdev-slack` is ticked. It works with Ollama profiles; you do not need a separate Slack MCP.

## Names and personas

All workers post through one app, but each message carries its own name and icon (`chat:write.customize`). A worker has
**one name**: its display name is what Slack shows on its messages. People address it with a **handle** (`@paul`), and it
can answer to **other names** too (`@pau`). Set them per worker: Team Manager → *Configuration → team → Team Manager → Slack*;
collaborators → their own page in the Configuration menu (*Names people can use in Slack*).

- **Name**: for example `TM - Paul`, `David - Dev` (the display name).
- **Handle**: one word; default: the name in lowercase with dashes.
- **Other names**: more words that reach the same worker (up to 10). Two workers of a project cannot share a word: saving is
  refused, naming the other worker.
- **Icon**: an emoji like `:brain:` or an https image address.

Personas are not Slack members: the member list shows the app and you; the channel reads as you plus the team. If the scope
is missing, the tool still posts, signed `*Name:*`, and tells the worker what to add.

## Conventions (what workers write)

The way of working is the company's, written in its repositories (e.g. `CONTRIBUTING.md`). The app follows it; these are the shapes it understands.

- **One thread per work item.** The first message about an item in a channel starts its thread (`<issue> Picked by
  <name>`, a question, a review request); everything else about the item goes in that thread. The Slack tool does this
  by itself: `slack_post` with `issue` posts in the item's thread, or starts it.
- **Address someone:** `@<name> <issue> <content>`, at the top or inside the item's thread. `<name>` is `TM` in a team
  channel (the team has one manager) or the worker's handle, id or display name. `<issue>` is `org/repo#42`, `repo#42`,
  or `#42` when the project has one repository; inside an item's thread it can be left out.
- **Answer:** reply in the thread, addressed (`@<name> ...`) or plain.
- **Escalate:** one level up, in that level's channel (the repositories say which). A Team Manager asking the Project
  Manager posts in the project channel; the answer in that thread comes back to its session.
- The label (`waiting`) and the Slack message are two triggers of the same Decide pipeline: one session per issue.

## What happens when something is wrong

Nothing is dropped quietly. A message meant for a worker that cannot be handled (unknown issue, Team Manager not on,
no pipeline listening, no provider) is written to the audit log and to the notification inbox.


## Who answers does not matter (routing)

- A message that addresses a worker (`@<name> ...`) reaches that worker, at the top of the channel or inside a thread:
  a Team Manager's session for the item starts, or the one already talking in that thread takes it; a collaborator's
  session for the item is typed into or resumed. A worker's own posts never come back to it.
- A **plain reply** in a thread goes to whoever addressed someone last in it (a worker asking a person, the Team Manager
  asking a collaborator). In a thread where nobody has asked yet, it goes to the session talking in the thread, else to
  the worker that started it.
- So a person can stand in for the Team Manager (or the PM, the founders, advisors): the asker cannot tell.
- A reply the app cannot route (thread unknown, no issue named, no session to take it) appears in Notifications.
- The Team Manager's team setting `escalateTo` names who it asks when a decision is above it (`{escalate}` in prompts).
- Threads are remembered in `<journal>/connectors/slack-threads.json` for two weeks (a sprint).
