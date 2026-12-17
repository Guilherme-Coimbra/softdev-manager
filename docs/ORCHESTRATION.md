# Softdev orchestration

What happens between a button press and a Claude Code session, which parts are deterministic, and
which parts are model-driven.

Last updated with the code. Keep this file current: any change to a
control, status rule, worker loop or GitHub write updates this file and `SPEC.md` in the same
change.

## 1. The one-minute model

- **GitHub is the pipeline state.** The issue's labels and comments (plus its open/closed state)
  say which stage is next. The journal only indexes what GitHub cannot hold.
- **One owner process runs stages.** It is `softdev serve`. There is one owner at a time
  (`owner.json`).
- **Every stage is a fresh Claude Code session.** A headless run is `claude -p …`; an interactive
  run is `claude …` in a terminal or detached tmux.
- **softdev is the deterministic wrapper.** It validates settings, derives status, enforces
  limits, classifies outcomes, repairs a broken handoff, writes the journal and audit trail, and
  decides when a session may start. Claude does the stage work and the planning/onboarding
  reasoning.
- **The console is not an owner.** It reads the journal and `owner-view.json`, and sends control
  requests to the owner. It starts or stops workers directly as separate processes.
- **A worker is a separate controller.** It selects issues and asks the owner to start them. It
  never runs a stage itself.
- **Projects are the unit people work in.** A project is one GitHub owner/organisation with a
  repository catalog and teams. Workers belong to a project and a team. The factory file is local
  and versioned; the journal remains the run record.
- **The PM is a session, not a loop.** A project manager session is a generic interactive Claude
  Code session with a generated project brief and the `softdev` factory commands. It creates no
  teams or workers by itself; it asks the same local control plane the person uses.

## 2. Processes, files and channels

```mermaid
flowchart LR
  UI["Browser / PWA"] -->|"HTTP + bearer token"| CONSOLE["Console process"]
  CLI["softdev CLI / agent"] -->|"request file"| OWNER["Owner (softdev serve)"]
  CONSOLE -->|"request file"| OWNER
  WORKER["Worker controller"] -->|"request file"| OWNER
  OWNER -->|"gh"| GITHUB["GitHub"]
  OWNER -->|"claude -p / claude / tmux"| CLAUDE["Claude Code session"]
  OWNER <--> JOURNAL[("Journal")]
  CONSOLE -->|"read"| JOURNAL
  CONSOLE -->|"read/write"| FACTORY[("factory.json")]
  WORKER -->|"read/write state"| JOURNAL
  WORKER -->|"gh"| GITHUB
  WORKER -->|"planner: claude -p plan"| PLANNER["Planner session"]
  PM["PM session (generic)"] -->|"softdev project/team/worker"| FACTORY
  PM -->|"softdev CLI"| OWNER
  OWNER --> AUDIT[("events.jsonl")]
  WORKER --> AUDIT
  PM --> AUDIT
```

- Owner singleton: `<journal>/owner.json` (`{pid, kind, startedAt}`). A dead pid is ignored.
- Control channel: `<journal>/requests/<id>.json` → owner → `<id>.result.json`. The console and CLI
  use it; no arbitrary shell is exposed.
- Journal: `<journal>/issues/<owner>/<repo>/<number>/` with `issue.json`, runs, transcripts.
- Usage: each headless run's `meta.json` keeps the result line's `usage`/`modelUsage`; terminal
  planner rounds append to `workers/<name>/planner-ledger.jsonl`; ended PM/interactive sessions are
  read from the last cumulative `cost-state` line in their Claude transcript. `<journal>/pricing.json`
  is a provider-first book (`providers.<profile>.models.<model>.default` plus optional named
  time-window rates); when a rate matches, the cost is computed from tokens, otherwise the
  provider-reported cost is used. The window is chosen from the run's start time (a resumed PM uses
  the earliest start of its conversation) in the window's IANA timezone. The owner, console and
  `softdev usage` aggregate all records by UTC day, provider + model, issue and stage.
- Budget: `<journal>/budget.json` holds optional daily/monthly token or USD ceilings. It is read
  before every automatic start, cached for 15 s and invalidated when a run ends.
- Notifications: `<journal>/notifications.jsonl` is the append-only inbox; `notifications.json`
  holds the Slack webhook and event switches, and `notifications-read.json` the read ids. The owner
  appends on status changes that need a person and on a reached budget; Slack delivery is optional.
- Owner view: `<journal>/owner-view.json`, the effective statuses the console displays; trusted
  only when its pid matches the live owner.
- Worker state: `<journal>/workers/<name>/state.json`; logs next to it. No softdev-managed memory files.
- Factory: `<journal>/factory.json` holds projects, their repository catalog and teams. Worker
  configs add `projectId` and `teamId`; older configs that only name the project or GitHub owner are
  placed automatically, including merging two projects that describe the same owner.
- PM session: a generic run under `<journal>/projects/<project>/` with `PROJECT.md`; the run carries
  `project` in its metadata and appears in the project's PM list in the console.
- Audit: `<journal>/events.jsonl`, append-only.
- GitHub credentials live in `gh`; softdev stores no token.

## 3. Issue status precedence

The first matching row wins (`src/core/status.ts`):

| # | Condition | Status |
|---|---|---|
| 1 | issue closed | `closed` |
| 2 | more than one stage label (first, a label left by a stage that handed off is removed; else the Team Manager is told once) | `invalid` |
| 3 | done label present | `human-review` |
| 4 | a waiting label present | `blocked` |
| 5 | a run of this issue is alive | `running` (with `attempt`, `quiet`) |
| 5a | a stage hit a usage limit and has a fallback queued | `continuing` (fallback provider and model) |
| 5b | newest headless run stopped/interrupted/failed, or an interactive run ended without an outcome; no later handoff | `interrupted` |
| 6 | `issue.json.paused` | `paused` |
| 6b | native GitHub `blocked by` issues unresolved, or the check failed/truncated, and a stage label is present | `dependency` (blockers/reason) |
| 6c | owner overlay: the issue is worker-owned and that worker already has `maxWorking` live sessions | `queued` (worker, `running/max`) |
| 7 | stage label present and the newest run declined that stage | `deferred` |
| 8 | stage label belongs to an interactive stage | `awaiting-you` |
| 9 | any other stage label | `ready` |
| 10 | none of the above | `elsewhere` |

`ready` and `deferred` can start a fresh headless stage. `continuing` waits to replace a run on its fallback. `human-review` stays
tracked and starts nothing; a new stage label resumes it automatically. Only `closed` (or an
explicit Stop tracking) ends tracking. A full refresh every five minutes also polls untracked
issues so closed work reaches Archive. Before acting, the owner overlays a reached `budget.json`
ceiling on `ready`/`deferred`: the issue shows `deferred` with the reached limit as its reason and
no stage starts. A running session is never stopped by the budget. When a provider model hits its
usage limit and no account can take the work, the owner remembers the outage; a provider that rejects the login
(subscription ended) is remembered as out for all its models and probed hourly. With a configured fallback,
new stages start there and an in-progress stage continues there when its worker has a free session slot.
Without an automatic fallback, the owner records a usage-limit pause. Continue clears it. A successful fallback
or automatic retry clears a usage-limit pause and preserves a manual pause. A status change into `human-review`, `blocked`,
`interrupted`, `paused` or `invalid` appends a notification; the first observation after startup is
not notified, so restarting the owner does not replay the inbox.

## 4. What each control does

| Control | Request | Deterministic steps | Claude-powered | GitHub writes |
|---|---|---|---|---|
| **Start** | `start` | validate ref/settings, track issue, poll, derive status, WIP pre-check, create run | the stage session does the work | none beyond a later repair |
| **Issue toggle on** | `advance` | poll first; resume only if the current stage label still points at the interrupted stage, otherwise clear pause/re-track and continue | resumes the same session when appropriate | none |
| **Issue toggle off** | `pause` | set `paused`; the current run finishes; no next stage | none | none |
| **Force stop** (issue) | `stop` | SIGTERM the current run, mark it stopped/interrupted | the session receives the signal | none |
| **Restart stage** (CLI/agent only) | `restart` | put the stage label back if missing, WIP pre-check, start a fresh session | new stage session | add the stage label |
| **Settings** (issue) | `settings` | validate provider/model/effort per stage and store overrides; apply to stages not yet started | none | none |
| **Worker on/off** | `worker …` | on starts/resumes the controller so it may pick new issues; off pauses picking. Assigned issues follow their own toggle | planner chooses work | none |
| **Worker Settings** | `worker-config` | validate and atomically write the worker config; the controller reloads it next cycle | none | read-only GitHub pickers |
| **PM session** | generic session | named, configured profile/model/effort and prompt; full auto is a toggle; the project manager never starts by itself | advice, triage, planning, staffing, Notion migration | only when full auto is on |
| **Project / Team** | `project` / `team` CLI, console dialogs | validate ids, keep the repository catalog, audit changes | none | none |
| **PM session** | generic session | write `PROJECT.md`, start an interactive Claude session in the project folder | plans, staffing and triage; calls the same factory commands | only through explicit commands the person can review |
| **Untrack / Remove** | `untrack` / local | journal only | none | none |

Every automatic start and every explicit **Resume run**, **Restart stage** or **Open stage** runs the WIP pre-check when the stage has `entersColumn`. An explicit action refuses a readable full column with the column and `count/limit`; an unreadable board/limits warns and passes (deliberate fail-open). The `gh` token needs `read:project` for the board and `admin:org` for the org `WIP_LIMITS` variable.

Start, for a headless stage:

```mermaid
sequenceDiagram
  participant U as User or agent
  participant O as Owner
  participant G as GitHub
  participant C as Claude Code
  participant J as Journal
  U->>O: start(request)
  O->>J: write tracked + settings
  O->>G: snapshot (labels, state, comments)
  O->>O: deriveStatus
  alt usage budget reached
    O->>J: status deferred + budget reason
  else WIP column full
    O->>J: status deferred + reason
  else ready and headless
    O->>J: create run dir + meta.json
    O->>C: claude -p prompt --session-id … --permission-mode …
    C-->>G: stage work (comments, labels, PRs)
    O->>G: snapshot after exit
    O->>O: classifyOutcome
    alt handed off
      O->>J: record outcome
    else no handoff
      O->>G: comment + stage label + repairWaiting label
    else stopped / interrupted / failed
      O->>J: interrupted, reason, resumable
    end
  end
```

Interactive stages (`Prepare` in the Acme pipeline) stop at `awaiting-you`. **Open interactive
stage** starts the session in detached tmux under `serve`. Remote Control is added only for a
claude.ai profile without a custom base URL; it is not added for other providers.

For tmux-backed runs the app has a **Terminal** panel. `GET /api/terminal/stream` attaches a real
PTY (`script` + `tmux attach`) and streams it to xterm.js; raw keystrokes go to
`POST /api/terminal/input`, and resizes use `tmux resize-window`. The terminal fills its pane and
supports keyboard and mouse. It controls the Claude session, not a shell. The older
`GET /api/terminal` capture-pane endpoint remains for diagnostics.

**Interactive resume.** When an interactive run ends without a handoff (a shutdown, a closed
terminal, a killed pane), the issue derives `interrupted` and offers **Resume / Continue**. Resume
starts `claude --resume <sessionId>` in a new detached tmux, tracked as a new run with
`resumeOf`, and the app Terminal attaches to it. The session id, stage, profile, model and effort
come from the interrupted run. If the Claude transcript is missing the command fails and **Restart
stage** starts a fresh interactive session. An interactive run that ended after a handoff comment or
a new stage label is not classified as interrupted.

**Live Claude usage limits.** The owner reads the last assistant error for live generic and interactive stage
sessions. It tries account failover where configured. If it has to wait, it records `session.waiting` and nudges
the same session on the first check at least 30 seconds after Claude's stated reset. With no readable reset or
other account on the profile, it waits 20 minutes before nudging. The console labels the session **waiting on a limit**.

**Headless waiting resume.** A headless run that ends with a waiting label is classified
`needs-human`; it is a pause, not a failed attempt. When the same stage label returns (the waiting
label was removed), the owner starts a new headless run with `--resume <sessionId>`, stores
`resumeOf`, and treats it as a continuation of the same stage. The resumed session reads the current
issue, comments and branch before finishing. If the Claude transcript is missing, the resumed run
fails and the next poll starts a fresh session. SoftDevry itself does not cap attempts; the pipeline
or worker prompt decides when to ask for a waiting label.

## 5. Headless run lifecycle

```mermaid
flowchart TD
  A["Stage label present"] --> C{"WIP pre-check"}
  C -- full --> D["deferred + reason"]
  C -- pass/not configured --> E["spawn claude -p (detached)"]
  E --> F{"pid + session id alive?"}
  F -- yes --> F
  F -- no --> G["read result, set endedAt"]
  G --> H{"classifyOutcome"}
  H -->|"done / other label / closed"| I["handed-off"]
  H -->|"waiting label"| J["blocked; same stage label later resumes --resume"]
  H -->|"same label, no handoff comment"| K["declined"]
  H -->|"stopped by user"| L["stopped → interrupted"]
  H -->|"died without result"| M["interrupted"]
  H -->|"result is_error"| N["failed → interrupted + reason"]
  H -->|"ended cleanly, no handoff"| R["repair: comment + stage label + repairWaiting"]
```

The run is alive while its pid exists and its `/proc/<pid>/cmdline` contains the session id. A
run that was alive before a restart is adopted by reconciliation. The tool never kills a run for
being quiet. The only GitHub writes are the waiting repair and the stage label re-added by
Restart.

## 6. Worker tick

The **issue-processing** role is implemented today. `maxActive` bounds how many **working** issues a worker may have; `blocked`/`waiting:*`, `paused`, `interrupted` and `invalid` assignments stay active, claimed and visible but do not reserve a working slot, so two issues waiting on a person cannot idle the worker. `maxWorking` bounds how many of those issues may have a live session; final human-review does not count. The worker may hold more total assignments than `maxActive`, and a returned waiting issue is already assigned: the owner starts it (or queues it at the live-session cap). Any number of workers may share a project/team because a per-issue claim is taken before starting.

`maxWorking` is also enforced by the **owner**, not only by the worker's selection loop. The owner maps each active issue to its worker and config, counts that worker's live stage sessions, and when a label change or a resumed issue would start one more, it publishes `queued` with `running/max` and starts nothing. The hold is derived and releases on the next poll after a session ends. Manual (not worker-owned) issues, and explicit Resume/Restart/Open, are user actions and are not queued; an automatic transient retry is.
Claims live in `<journal>/claims/`, have a 10-minute lease, are renewed while the worker holds the
issue, and are released on completion or worker stop. A crashed worker's claim expires.

An in-progress quota fallback gets the worker's next slot before a queued or newly selected stage can use it.

```mermaid
sequenceDiagram
  participant W as Worker controller
  participant G as GitHub
  participant P as Planner (Claude, read-only plan mode)
  participant O as Owner
  W->>G: housekeeping: parked/active issues
  alt issue at human review or closed
    W->>W: complete assignment (frees the slot)
  else blocked / interrupted / paused / invalid
    W->>W: keep it active and record the reason
  end
  W->>W: outside working hours?
  alt outside
    W->>W: state.waiting, skip selection
  else inside and working assignments < maxActive and live sessions < maxWorking
    W->>G: list open issues in configured repos
    W->>W: deterministic filters: one stage label, untracked, no done/waiting, not parked/blocked
    W->>G: native blockedBy check for otherwise-eligible issues
    W->>W: exclude unresolved native blockers as github-blocked
    W->>W: write selection.json (candidates + every exclusion reason)
    W->>W: write planner-decision.json (running)
    W->>P: candidates
    P-->>W: {issue, reason, dependencies}
    alt planner failed or timed out
      W->>W: planner.failed + warning, retry next poll
    else decision received
      W->>W: write decision (selected/declined/rejected)
      W->>G: verify every dependency via merged PRs
      alt dependency unmerged
        W->>W: record blocked + blockedChecks, do not start
      else eligible
        W->>G: re-check native blockedBy before the claim
        alt native blocker or unknown
          W->>W: decision blocked + planner.github-blocked, skip
        else
          W->>W: acquire issue claim (lease)
          alt another worker holds it
            W->>W: skip; candidate is filtered next tick
          else claimed
            W->>O: start(request, autonomous, stage overrides)
            O-->>W: tracked/running
            W->>W: state.active = issue
          end
        end
      end
    end
  end
```

Deterministic: candidate eligibility, native GitHub and planner-declared dependency validation,
all start gates, schedule, active/working limits, waiting reasons, completion, usage accounting,
audit and state transitions.
Claude-powered: the planner's choice and reason; the stage sessions; onboarding analysis (planned).

### Selection evidence

The scan and the planner round are both persisted, so the console never guesses:

- `workers/<name>/selection.json` — every open issue in the configured repos, the eligible
  candidates, and each exclusion with `parked`, `github-blocked`, `dependency-blocked`, `tracked`,
  `claimed`, `waiting-label`, `done-label`, `stage-missing` or `stage-ambiguous`, plus the scan
  time. Native blockers carry their refs. `worker.selecting` carries the counts and a readable
  summary.
- `workers/<name>/planner-decision.json` — `running` before the spawn, then `selected`,
  `declined`, `blocked`, `rejected` or `failed`, with the resolved planner profile/model/effort,
  custom-vs-default prompt and its text, choice/reason/dependencies, duration, usage/cost and a
  capped final result. `planner-last.jsonl` remains the complete stream.
- The worker page turns these into a why-idle banner and a Selection panel. Blocked rows show each
  dependency's merged state from `state.json.blockedChecks`; **Unblock** removes the entry under the
  state lock and audits `planner.unblocked`. Automatic removal audits
  `planner.dependency-unblocked`.
- A planner decline, failure, timeout, invalid result, ineligible choice, rejected start, or lock
  timeout is a warning with a next-poll retry; at most three planner rounds run per tick. An unknown
  planner profile remains a configuration error. The 5-minute timeout kills a hung planner. A
  decline additionally sets `state.plannerCooldownUntil` five minutes ahead; completion, automatic
  or manual unblock, and worker start/resume clear it, and the console shows the next look time.

At `ready-for-review` the worker records the assignment and does not wait for merge. A
human-review issue stays tracked; a later stage label resumes it through the owner.

## 6.1 PM sessions: advice, planning and human-action triage

Workers address issues. The roles that used to be suggested for advisors or sprint planners are
**PM/advisor sessions**: a named generic Claude Code session with a provider. A manual session opens
without a prompt; the person writes it in the terminal. All sessions start from the same Claude Code
runtime; the prompt is what makes one a PM session.

```mermaid
sequenceDiagram
  participant U as User or trigger
  participant O as Owner
  participant P as PM session (Claude, prompt)
  participant G as GitHub/Notion
  U->>O: New PM/advisor session (name, provider, no prompt)
  O->>P: generic session in the project working directory
  P->>G: read/act according to the prompt the person types
  Note over P: Full auto = bypassPermissions + no questions; normal = default prompts
```

- The console has a **Normal / Full auto** mode switch. Manual and
  Team Manager sessions created while Full auto is on use `--permission-mode bypassPermissions`; normal
  sessions keep permission prompts. Full auto also appends a system prompt that forbids confirmation
  questions and disables `AskUserQuestion`, so the session completes the merge/close/delete steps
  instead of stopping to ask. The mode is read at creation and stored on the run; a resumed session
  keeps it. A Team Manager that is on creates a full-auto session for a **tracked, auto-on** issue held by one of its collaborators per **transition** into
  `human-review`, or into a waiting label listed in the pipeline's `labels.pmWaiting`
  (`waiting:human` and unlisted waits are notification-only). It stores status + waiting label +
  stage in `<journal>/pm-triggers.json` (cleared when the issue returns to work), skips a live PM
  only for the **same** trigger name, and audits `pm.auto-started`.
- Triggered-session prompts live in the team's settings (`factory.json`, `settings.manager.prompts.humanReview` / `needsHuman`), support `{issue}`, `{title}`, `{status}`,
  `{stage}`, `{reason}` and `{url}`, and are editable on the Configuration page; saving applies to
  the next trigger. Manual sessions have no prompt.
- The PM list has a **⋮** menu: **Reconnect MCPs** restarts a live session's Claude process with
  `--resume` once its transcript has been quiet for two minutes, so Figma/Notion and the other MCP
  servers connect afresh while the conversation continues; the owner refuses an active session
  unless the caller forces it. **Resume session** does the same for an ended session, and **Delete
  session** removes its journal entry (the transcript stays on disk). Settings → Connections also
  lists `claude mcp list` health and offers **Reconnect idle sessions** for every live PM.
- Softdev does not write `PROJECT.md` or project memory. Claude Code's own memory, the repositories
  and the project's Notion/docs are the context. The PM uses the same `softdev` factory commands as
  the person.
- The old advisor worker runtime (merge-readiness reports) was removed. The `advisor` role now
  means an outside adviser who speaks only in meetings (docs/MEETINGS.md, Advisors).

## 7. Deterministic versus Claude-powered

| Step | Deterministic softdev | Claude Code |
|---|---|---|
| Read GitHub state | yes (`gh`) | never (stage sessions may read) |
| Derive status | yes | no |
| Candidate filtering | yes | no |
| Pick the next issue | no | planner (`--permission-mode plan`) |
| Verify dependencies | yes (merged PRs) | no |
| WIP pre-check | yes | no |
| Start/stop/resume sessions | yes | no |
| Stage work | no | stage session |
| Classify outcome and repair | yes | no |
| Settings validation | yes | no |
| Worker schedule | yes | no |
| Issue claims and leases | yes | no |
| PM session creation and the full-auto toggle | yes | no |
| PM advice/planning prompt and actions | no | PM session |
| Team Manager session trigger and duplicate guard | yes | no |
| Issue selection by a Team Manager and hand-off to a collaborator | yes (planner call) | the planner picks |
| Worker/project onboarding | partially (checks, file writes) | analysis (planned) |
| Notion sprint migration | checks/writes | content extraction (planned role) |

## 8. Where the code lives

| Concern | File |
|---|---|
| Status derivation, outcomes, handoff parsing | `src/core/status.ts` |
| Owner loop, actions, session lifecycle, repair | `src/core/orchestrator.ts` |
| Headless/interactive/detached process handling | `src/core/runner.ts` |
| Owner/request channel | `src/core/requests.ts` |
| Worker config, state, lifecycle commands | `src/core/worker.ts` |
| Projects, teams and repository catalog | `src/core/factory.ts` |
| Worker planning loop | `src/core/workerRuntime.ts` |
| GitHub reads/writes | `src/core/github.ts` |
| PR readiness, checks and Follow-ups parsing | `src/core/pullReadiness.ts` |
| WIP pre-check | `src/core/wip.ts` |
| Console HTTP/API/page | `src/core/console.ts`, `src/core/consolePage.ts` |
| Audit events | `src/core/audit.ts` |
| CLI commands | `src/cli.ts` |

## 9. Console layout and planned factory lifecycle

The console is a three-pane workspace. The left pane switches projects and opens Dashboard,
Configuration and Archive. The middle pane is the project hierarchy: PM sessions, teams with their
workers, and active work. The right pane is the selected issue's pipeline, session list and live
tmux terminal, or the selected PM session. The same page is installable as a PWA; the server keeps
running the owner request channel and never exposes an arbitrary shell.

PR readiness is a console-only read: `GET /api/pulls` runs one `gh pr list` per repository with
journal issues, caches it for 60 s, and the page refreshes it on a 30 s throttle. It is not part of
the owner poll or `/api/state`; it never merges or edits the PR.

**Worker lifecycle, projects and roles.**

Projects and teams are implemented: `factory.json` holds the repository catalog and teams; workers
carry stable `projectId`/`teamId` plus display fields. The worker creation wizard, editable display
names, all-vs-selected repository access and reviewed onboarding remain in
[`WORKER-LIFECYCLE.md`](WORKER-LIFECYCLE.md). That document is partly a proposal; this section
describes what runs today.
