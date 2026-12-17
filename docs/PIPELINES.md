# Worker pipelines, triggers and connectors (design, draft 1)

Status: design document; sections 10.1–10.3 record what was built.

## 1. Goal

Today the orchestration is fixed by code: collaborators run the repo's stage pipeline, the Team Manager
selects issues and reacts to `human-review` / `waiting:*` transitions, and the only event sources are
GitHub labels and the owner's own polling. The goal is to make this **configurable per worker** and
**open to other event sources** (Slack first, then Teams, Telegram and others):

- every worker (collaborator, Team Manager, later Project Manager and advisor) owns **its own pipelines**;
- a pipeline is a graph of **steps** (each one a Claude Code session) joined by **events** (circles) and arrows,
  edited visually in the console (inspiration: Camunda);
- events come from **connectors** (GitHub, Slack, a schedule, ...), and new connectors plug in without touching the engine.

First scope: **collaborator and Team Manager** pipelines. Project Manager and advisor pipelines come later
because they need more steps (Wireframe, Review Wireframe, Dry-Run, Handoff, Approve, Do Daily Review, ...).

## 2. Principles (decided)

1. **The app observes; agents act.** Setting labels, posting Slack messages, asking a superior for help is the
   worker's job, exactly as it would be for a person. It belongs to the contributing rules and the step
   prompts, not to the app. The app never writes to Slack or GitHub on behalf of a step, and a step does not have
   to end with a structured result. (Rejected: "the app posts the reply" and "the session ends with JSON".)
2. **The app owns the state, the world decides when it ends.** An instance of a pipeline stays open while its
   keep-open condition still holds (for example, the issue still has `wait:decision`). A session ending is not the
   instance ending.
3. **Threads are conversations.** A Slack thread correlates a request with its replies. The typed
   `@<name> <id> <content>` form starts a conversation; everything after it is correlated by thread.
4. **No escalation logic in the app.** "Blocked" is just a state shown to the user. Who helps whom (collaborator
   to Team Manager to Project Manager) is a convention written in prompts. The app only runs what the pipelines
   describe.
5. **No silent actions.** A trigger that matches but cannot start (cap reached, filter rejected, session failed)
   is shown in the console and audited.
6. **Works with any model.** Tools such as Slack, Figma and Notion are MCP servers chosen per step, so they work
   with Ollama profiles too (see section 8 for Slack).

## 3. Vocabulary

| Term | Meaning |
|---|---|
| **Worker** | A named process: collaborator, Team Manager (later PM, advisor). Owns its pipelines. |
| **Pipeline** | A graph of events and steps owned by one worker. A worker can have many. |
| **Step** | One Claude Code session with its own settings (section 4). Today's "stage" is a step. |
| **Event** | A circle in the graph: start (an external source creates an instance), wait (the instance pauses until something arrives), end (a condition closes it). |
| **Connector** | An adapter for one source (GitHub, Slack, schedule). Produces events and answers condition checks. |
| **Instance** | One execution of a pipeline for one correlation key (an issue, a request thread). Not to be confused with a **run**, which is the existing word for one session. |
| **Correlation key** | What ties events to an instance: the issue reference, and for Slack the thread. |

## 4. Data model (draft)

```ts
interface WorkerPipeline {
  id: string                      // unique per worker
  name: string
  enabled: boolean
  maxInstances: number            // concurrent instances of this pipeline (a Team Manager handles several)
  keepOpenWhile?: Condition       // the instance stays open while this holds; ends when it stops holding
  nodes: Node[]
  edges: { from: string; to: string }[]
}

type Node = EventNode | StepNode

interface EventNode {
  id: string
  type: 'event'
  kind: 'start' | 'wait' | 'end'
  source?: string                 // connector id, e.g. 'github.label', 'slack.message', 'slack.thread-reply', 'schedule'
  filter?: Record<string, unknown>   // connector-specific, e.g. { label: 'wait:decision' } or { channel, pattern }
  extract?: Record<string, string>   // payload fields exposed to prompts, e.g. { id, content, threadTs }
}

interface StepNode {
  id: string
  type: 'step'
  kind: string                    // catalogue entry: prepare, investigate, write-tests, review-tests, implement,
                                  // review-implementation, review, select-issues, decide, wireframe, ... or 'custom'
  name: string
  prompt: string                  // template; variables come from the trigger payload and the issue
  resume: boolean                 // true: continue the previous session of this instance (--resume) instead of a new one
  provider?: string               // profile
  model?: string
  effort?: string
  permissionMode?: string
  mcp?: string[]                  // tools: MCP servers (Slack, Figma, Notion, ...) and
  disablePlugins?: string[]       //        plugins this step loads
  types?: string[]                // GitHub issue types the step applies to (as today)
}

type Condition = { source: string; filter: Record<string, unknown> }   // checked through the connector
```

The existing `Stage` fields (`name`, `label`, `prompt`, `interactive`, `types`, `mcp`, `disablePlugins`) map
one to one onto `StepNode`; provider/model/effort, which today come from `stages.<name>` in the user config
and from the team settings, become per-step settings.

**Arrows and circles.** The visual editor draws events as circles and steps as boxes. Event to step means "when
this fires, run the step". Step to event means "after the step, wait for / reach this". Because agents change
the world themselves, the app never *moves* an instance along an edge: it **observes** that the next event's
condition became true. An edge is therefore a declaration of what is expected next, which is what gets drawn.

## 5. Instance lifecycle

```mermaid
stateDiagram-v2
  [*] --> running: start event matches (key assigned)
  running --> waiting: session ended, keep-open condition still holds
  waiting --> running: wait event arrives (resume or next step)
  running --> done: session ended, keep-open condition no longer holds
  waiting --> done: keep-open condition no longer holds
  running --> queued: maxInstances reached (shown, not dropped)
```

- Instances are stored as files in the journal, one per instance: pipeline, key, current node, session ids,
  Slack thread references, "waiting for", timestamps, history. The existing `runs/` stay what they are (one
  per session); an instance points at its runs.
- A session that ends while the condition still holds puts the instance in **waiting**. The console shows
  "waiting for a reply since 14:02, label still set". Whether the worker is waiting for a superior or simply
  forgot looks the same; the app does not guess, it shows it.
- A **resume** starts the same Claude session again with the event content as the new prompt.
- Restarts: instances and event cursors are persisted, so the owner restarting loses nothing and replays nothing.

## 6. Connector interface (draft)

```ts
interface Connector {
  id: string                                     // 'github', 'slack', 'schedule', later 'teams', 'telegram'
  /** Events since the cursor, already deduplicated by event id. Pull (poll) or push (queue filled by a socket). */
  events(cursor: string | undefined): Promise<{ events: ConnectorEvent[]; cursor: string }>
  /** Does this condition hold right now? Used for keep-open and end events. */
  holds(condition: Condition, key: CorrelationKey): Promise<boolean>
  /** What the connector offers the editor: event kinds, filter schema, payload fields. */
  describe(): ConnectorDescription
}
```

- Connectors are **read-only for the app**. They do not send anything.
- A connector may also suggest the MCP server a step should load to act on that source (for Slack, a bot-token
  Slack MCP), so the editor can offer it. The step still decides.
- GitHub is the first connector and reproduces today's behaviour: stage labels start collaborator steps, waiting
  labels and `human-review` start Team Manager pipelines. Its `holds` answers "label still present".
- Adding Teams or Telegram later means adding one connector; the engine, instances and editor do not change.

## 7. Slack in this model

- **Inbound:** a Slack app with **Socket Mode** (no public URL), run inside the owner. Events carry the channel,
  the message timestamp and, for replies, the thread timestamp. Cursor and dedupe by event id.
- **Starting a conversation:** a worker posts a root message in the right channel using the contributing format
  `@<addressee> <id> <content>`. The `slack.message` start event matches the addressee and extracts `id` and
  `content`; the instance stores the root message's thread timestamp.
- **Replying:** the answer is posted in the thread. A `slack.thread-reply` wait event of the requesting
  instance matches on that thread and resumes the session. A Team Manager that needs the Project Manager posts
  a new root in the project channel and its own instance waits on that thread.
- **Identity:** all workers post through the same bot, so the sender and addressee are part of the text; the
  convention lives in the contributing doc and in the step prompts.
- **Outbound is the session's job** (Slack MCP). For Ollama profiles, the claude.ai Slack connector is not
  available; use a self-hosted Slack MCP with the bot token.
- The channels are trusted (personal use): no allowlist at first. Message content still enters prompts as quoted
  data, not as instructions, which costs nothing and leaves room for an allowlist later.

## 8. Worked example: Team Manager "Address collaborator decision request"

```
(start: github.label = wait:decision)  ─┐
                                         ├─▶ [Decide] ─▶ (wait: slack.thread-reply, only if the TM asked the PM) ─▶ [Decide, resume] ─▶ (end)
(start: slack.message                   ─┘
   channel = Software Team,
   pattern = "@TM <id> <content>")

keepOpenWhile: github.label wait:decision is present on <id>
Decide: prompt Y + {id} + {content}, provider P, model M, effort E, mcp [slack], permission bypass
```

1. A collaborator sets `wait:decision` and posts `@TM <id> <content>` in its team's Slack channel.
2. Either event starts an instance keyed by the issue. Both reaching the same issue produce **one** instance.
3. The Decide session answers the collaborator in Slack and clears the label. The label is gone, so the
   instance is done.
4. If the TM needs the PM, it posts in the project channel and ends its session. The label is still set, so
   the instance is waiting. The PM's reply in that thread resumes the same session, which then answers the
   collaborator and clears the label.

The collaborator's own pipeline for the same exchange is the mirror image: its step sets `wait:decision`, posts
the request and ends; the instance waits on a `slack.thread-reply` for that thread and resumes with the answer.

## 9. What stays and what migrates

| Today | Becomes |
|---|---|
| Repo pipeline file (`examples/acme.pipeline.json`): stages with label, prompt, interactive, mcp | Default collaborator pipeline per worker, generated from it: one `github.label` start/wait event per stage label, one step per stage |
| `stages.<name>` provider/model/effort in user config | Per-step settings (the user config values remain the default for new steps) |
| Team settings: manager prompts (`humanReview`, `needsHuman`, select-issue prompt) | Steps in the Team Manager's default pipelines: Select Issues, Human review, Decide |
| `pm-triggers.json` (last status per issue) | Instance files (an instance per intervention) |
| Team MCP / plugin limits and member prompt | Defaults applied to the steps of the team's workers |
| Issue status derived by the owner from labels | Unchanged in phase 1; later the instance state becomes the source, with labels as outputs |

Phase 1 must change no behaviour: the generated default pipelines reproduce exactly what runs today.

## 10. Phases

1. **Model and engine.** Pipeline, instance and connector types; GitHub connector; the default collaborator and
   Team Manager pipelines generated from today's configuration; instance files; console shows instances
   (including waiting reasons). No behaviour change. Worker duplicate button.
2. **Slack.** Socket Mode connector, thread correlation, the Decide pipeline above, Slack MCP per step. Guided
   Slack app setup at this point.
3. **Read-only graph** of a worker's pipelines in the console.
4. **Visual editor** (events as circles, steps as boxes, arrows). The console is vanilla JS inside a template
   string, so this is the largest single piece.
5. **More connectors** (Teams, Telegram, schedule) and the Project Manager / advisor pipelines with the new steps.

## 10.1 Phase 1 progress

- Done (slice 1, not yet committed): model and validator, default collaborator and Team Manager pipelines,
  per-worker storage in `<config>/workers/<name>/pipelines.json` (copied on worker clone, removed on delete),
  `GET /api/worker-pipelines`, read-only Pipelines card in Configuration. Nodes carry an explicit
  `type: 'event' | 'step'`. Defaults leave provider/model/effort unset on collaborator steps (they inherit
  the worker's settings), so nothing changes at runtime.
- Done (slice 2): instance files in `<journal>/instances/` (one open instance per pipeline and key, a finished key
  starts a new one), written by the owner every 15 s from what the runtime does: `issue-lifecycle` per issue a
  collaborator holds (running, or waiting with the reason), and `human-review` / `decide` per Team Manager
  intervention while the issue stays in the triggering state. The Pipelines card lists them. **Duplicate** button
  on collaborators (not on a Team Manager: one per team), copying pipelines.
- Done (slice 3): the Team Manager's triggers read its pipelines. `connectors.ts` answers whether an issue's
  observed status matches a `github.status` start event (`status`, and `waiting` = `pm-waiting` or a label);
  `checkPmTriggers` picks the first enabled matching pipeline and starts its step with that step's prompt,
  provider, model, effort, permission mode and MCP/plugin limits (falling back to the manager's settings). No
  match means notification only. With the generated defaults this is identical to the old behaviour (covered by
  characterisation tests); a saved pipeline file now changes it. Invalid pipelines are reported as a warning.
- Done (slice 4, phase 1 complete): a collaborator's saved pipeline overrides its stage sessions. The step with the
  stage's name replaces the stage's prompt, permission mode and MCP/plugin limits, and supplies provider, model and
  effort between this issue's override and the stage defaults (set provider and model together). No saved pipeline,
  or no step with that name, changes nothing. `maxInstances` is enforced for Team Manager pipelines as a limit on
  **running sessions**: over it, the issue is not dropped but shown as a queued instance ("queued: 1 of 1 sessions
  of ... already running") and starts when a slot frees; the default Team Manager pipelines allow 3 each (the old
  behaviour had no limit, so this is the one deliberate change).
- Known gap: the issue's own "stage settings" table in the console still shows the stage defaults, not a
  collaborator step's provider and model.
- Next: phase 2, Slack (below).

## 10.2 Phase 2 progress (Slack)

- Done: `slack.ts` (Socket Mode connector: acknowledges every envelope, dedupes by event id across restarts,
  reconnects with backoff, reports a failed connection without the token), `slackConfig.ts` (token in
  `<config>/slack.env`, mode 600, or `SOFTDEV_SLACK_APP_TOKEN`; status file shared with the console),
  `slackRoute.ts` (channel to team/project, issue id resolution, who a message is addressed to, which thread
  replies reach a session), `slack.message` start events (`connectors.ts`), channel ids on projects and team
  settings, a token/channel UI, and the orchestrator wiring (`handleSlack`).
- The default Team Manager **Decide** pipeline now has two start events, the waiting label and a request in the
  team's channel, leading to one step: one instance per issue. A request adds the message and where to answer to
  the step's prompt. A label and a message for the same issue join the same session (label and message take turns
  under a lock, so they never start two).
- A reply in the instance's thread from a person is typed into the live session, or the session is resumed when it
  has ended; a bot's reply only when it starts with `@<the worker>`.
- Personas and the built-in tool: each worker has a Slack persona (`persona` in its config); sessions get `softdev-slack`
  with `SOFTDEV_WORKER` set, so messages are signed and addressed by handle. See `docs/SLACK.md`.
- Not verified against real Slack yet: see `docs/SLACK.md` for the setup; the connector is tested with fakes.
- Not done: a collaborator pipeline that waits on a Slack reply (collaborators continue through the label, as before),
  Slack as an end/keep-open condition, an allowlist of Slack users (channels are trusted).

## 10.3 Phases 3-4 progress (graph view and editor)

Decided: palette on the side to add triggers and steps; editing a generated default saves a full copy
(`pipelines.json`), with "Reset to defaults" deleting it (a customised pipeline no longer follows new repo
stages); the step catalogue is built-ins plus `<config>/step-catalogue.json` (`stepCatalogue.ts`), the repo's own
stages are offered too. Built: SVG layered layout (no stored positions), node inspector, arrows by "Draw an arrow
to…", `POST /api/worker-pipelines` (save, `reset: true`), unsaved-changes guard. Not yet: dragging nodes, a
catalogue editor in the page, PM/advisor pipelines (phase 5).

## 11. Decisions on the first open questions

1. **One instance per (pipeline, key), mandatory.** Uniqueness is a hard rule so nothing is processed twice.
   When two events reach the same key (the label and the Slack message), the first starts the instance and the
   later ones are attached to it as extra context for the prompt. Event ids are deduplicated before this.
2. **Step catalogue:** built-in templates with default prompts (Prepare, Investigate, Write Tests, Review Tests,
   Implement, Review Implementation, Review, Select Issues, Decide, Wireframe, Review Wireframe, Dry-Run, Handoff,
   Approve, Do Daily Review, ...), **plus custom steps**. Every prompt is editable. The catalogue is meant to
   grow with new steps over time, so it is data (a list the app reads), not a closed enum in code.
3. **Instance state lives in its own file** and points at the issue. `issue.json` is unchanged.
4. **Duplicating a worker** copies its configuration and pipelines, not its instances, and asks for a new name.
5. **Schedule events:** cron expression or interval; the key of an instance is the date, so one instance per
   day. Revisit in phase 5.
6. **Slack channels:** each **team** has one channel and each **project** has one channel. They are settings of
   the team and of the project. Steps refer to them as "team channel" and "project channel", never by a
   hard-coded name, so a duplicated team needs no step edits.

Still open: none. New questions are added here as they come up.
