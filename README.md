# softdev factory

> **Status: archived.** A personal project, published as a portfolio piece. It is not maintained. All
> organisations, people and repositories in the examples and tests (`Acme`, `acme-org`, `widgets`, …) are fictional.

## Why I built it, and why I stopped

I wanted to see how far a software team's process could be automated: AI agents taking GitHub issues through
prepare → test → implement → review, a Team Manager and a Project Manager coordinating them over Slack, and people
stepping in only for high-level decisions. This app is the result: an owner process, workers, a console and a
journal that run those roles.

The app itself was written almost entirely by AI. After a while I noticed I was out of the loop: I was not
learning, I could not reason well about the system I owned, and I was not enjoying the work. So I stopped, and kept
it here as a record of the experiment.

## What it is

Runs Claude Code sessions for a label-driven agent pipeline on GitHub issues, and keeps a local
history of the sessions it started. It is a local app: a `softdev serve` owner, a CLI, and a
three-pane console/PWA for projects, teams, workers, project-manager sessions and live terminals.
No VS Code is required.

The tool does not know the order of stages or the work they do. Each stage is one unit of work done
by one fresh Claude Code session, and the issue's labels say which stage is next. GitHub decides
what happens next; the journal only indexes what GitHub cannot hold.

## Install

From this repository:

```sh
npm install
npm run build
npm run check
softdev serve          # owner: runs stages and the request channel
softdev console --open # the app
softdev service install # optional: systemd user units, restart on crash, start at boot
```

The installed app
directory is independent of any editor. `softdev service install` writes units for the owner and
console, enables `loginctl enable-linger`, and prints the `systemctl --user start` line; `softdev service status` shows
both units and linger. The owner keeps the workers alive: one that was running or paused when its process disappeared
(a crash, a reboot) is started again in that same state, paused workers kept paused. At the owner's start (after a
boot) that happens at once, before its first full look at GitHub; stage runs the boot cut off resume first, oldest
first, as their workers get a free slot.

## Requirements

- `gh` logged in (`gh auth login`) — the only way the tool talks to GitHub.
- `claude` (Claude Code CLI) installed on the machine that runs the owner.
- Node.js 20+ and a repository whose pipeline is described by a JSON file.
- `tmux` for interactive and generic sessions; the app attaches a real terminal to them.

## GitHub authentication

softdev has no account of its own. Every GitHub read and write goes through your authenticated
`gh` CLI, so softdev never stores a token. Run once:

```sh
gh auth login --scopes repo,read:org,read:project,admin:org
```

`read:project` is needed to read the project board for WIP counts; `admin:org` is needed to read
the organisation's `WIP_LIMITS` Actions variable. If you are already logged in, add them with:

```sh
gh auth refresh -h github.com -s read:project,admin:org
```

The console populates worker owners and repositories from that account. If `gh` is missing or
unauthenticated, the worker settings show a setup message instead of a repository list.

**WIP.** A stage with `entersColumn` is checked against the project board and the org
`WIP_LIMITS` variable before it starts. The owner defers the issue when the column is full; an
explicit **Resume run**, **Restart stage** or **Open stage** is refused with the column and
count. If the board or limits cannot be read, the app warns and starts anyway (deliberate
fail-open): grant `read:project`/`admin:org` to make the check effective. The warning in the owner
log names the missing scope and the exact `gh auth refresh` command.

## The two configuration files

### Pipeline file (per repository, committed)

Default location `<repo>/.softdev/pipeline.json`. A user-config `repos[].pipeline`
may point elsewhere so a pipeline can be tried without committing it. The current
example is `examples/acme.pipeline.v2.json` (the old `acme.pipeline.json` is kept for legacy
pipelines):

```json
{
  "version": 1,
  "labels": {
    "done": "ready-for-review",
    "waiting": ["waiting"],
    "pmWaiting": ["waiting"],
    "repairWaiting": "waiting"
  },
  "permissionMode": "auto",
  "stages": [
    { "name": "Prepare", "label": "stage:prepare", "interactive": true,
      "prompt": "Prepare {repo}#{number} following docs/agents/prepare.md", "entersColumn": "Ready" },
    { "name": "Test", "label": "stage:test",
      "prompt": "Test {repo}#{number} following docs/agents/pipeline.md", "entersColumn": "In progress" }
  ],
  "wip": { "org": "acme-org", "project": 1, "statusField": "Status", "limitsVariable": "WIP_LIMITS" }
}
```

Keys: `version` (must be `1`), `labels.done`, `labels.waiting` (a label or array) and optional
`labels.repairWaiting`, `permissionMode` (default `auto`), `stages[]` (`name`, `label`, `prompt`,
optional `interactive`, optional `entersColumn`, optional `types`) and optional `wip`. Prompts may
use `{owner}`, `{repo}`, `{number}` and `{stage}`. Unknown keys and unknown
placeholders are validation errors.

The old `labels.needsHuman` is still accepted as a string or array and is merged into
`labels.waiting`. `labels.pmWaiting` is a subset of `labels.waiting` that a PM session may handle:
only listed labels are delegated, and only for **tracked, auto-on** issues. A waiting label not
listed, or an untracked/auto-off issue, is notification-only. `repairWaiting` defaults to
`waiting` when present, otherwise the first
waiting label. The app only writes GitHub labels/comments; branch names, PR bases and merge
permissions are repo/CI conventions. The app never creates a branch or merges.

`types` is an optional list of GitHub issue types (for example `["Task"]`) the stage applies to.
When any stage declares `types`, the console pipeline strip shows that type's stages; without any
declaration it shows the stages the issue has actually reached, plus its current/last stage, instead
of every configured stage. Completed stages come from local runs and from the issue's handoff
comments, so an untracked or manually completed issue still shows its green completed stages.

### User config (per machine, never committed)

Path: `$SOFTDEV_MANAGER_CONFIG`, else the setting `softdevManager.configPath`,
else `$XDG_CONFIG_HOME/softdev-manager/config.json` (`~/.config/...` when unset).
See `examples/config.example.json`:

```json
{
  "repos": [
    { "path": "/home/me/dev/acme/api" },
    { "path": "/home/me/dev/acme/widgets", "pipeline": "/home/me/pipelines/acme.pipeline.json" }
  ],
  "profiles": {
    "claude": {},
    "deepseek": {
      "envFile": "~/.config/claude-profiles/secrets",
      "env": {
        "ANTHROPIC_BASE_URL": "https://api.deepseek.com/anthropic",
        "ANTHROPIC_AUTH_TOKEN": "${DEEPSEEK_API_KEY}"
      },
      "effort": "medium"
    }
  },
  "defaultProfile": "claude",
  "stages": { "Implement": { "profile": "deepseek", "effort": "high" } },
  "pollSeconds": 30,
  "quietMinutes": 10,
  "claudePath": "claude",
  "ghPath": "gh"
}
```

`maxRunsPerStage` in older configs is accepted but **not enforced**: SoftDevry does not cap stage
attempts. A stage that needs a person adds a waiting label; the responsible person or PM removes it
and restores the stage label, and orchestration continues.

`profiles.<name>.envFile` is a `KEY=VALUE` file (optional `export `, optional
quotes, `#` comments). Its values are only used for `${VAR}` substitution and are
never written to the journal, the logs or the UI. Every session starts from the
tool's environment with all `ANTHROPIC_*`, `CLAUDE_CODE_*` and `CLAUDECODE`
variables removed, plus the profile's resolved `env`.

The journal lives in `$XDG_DATA_HOME/softdev-manager/` and is shared by the
owner, the CLI and the app.

## Statuses and colours

An issue's status is derived from GitHub (state, labels, comments) plus "is one of
my runs alive". First match wins:

| Status | Meaning | Colour |
|---|---|---|
| `closed` | the issue is closed | grey |
| `invalid` | more than one stage label. A label left by a stage that handed off is removed by itself; otherwise the Team Manager is told | red |
| `human-review` | `ready-for-review` is present | blue |
| `blocked` | a waiting label (`labels.waiting`, e.g. `waiting`) is present | red |
| `running` | one of my runs is alive (`attempt`, `quiet`) | green; yellow when `attempt > 1` or quiet |
| `interrupted` | a session was stopped by you or died (shutdown, crash) mid-stage; **Resume run** or **Restart stage** | red |
| `paused` | paused by you or by a provider usage limit; **Continue** clears it, and **Resume run** clears it and continues the interrupted session | red |
| `deferred` | the newest run declined the stage, or a WIP column is full | yellow |
| `awaiting-you` | the stage is interactive | blue |
| `ready` | a headless stage label is present | green |
| `elsewhere` | no pipeline label (claimed elsewhere, done by hand) | grey |

`ready-for-review` does not end tracking. The owner keeps watching the issue, so if you
remove the done label and add a stage label, that stage starts automatically. Only a closed issue
(or an explicit **Stop tracking**) is dropped from the polling loop.

A headless run that ends without leaving the issue in a state someone will pick up
is repaired by the tool: a `## <Stage>: waiting` comment, the stage
label and the configured `repairWaiting` label (usually `waiting`). Those are the only writes
it ever makes to GitHub: it never merges, closes, edits bodies, moves cards or removes labels.
Commenting `/resume` (or removing the waiting label) lets the stage run again. If the stage handed
off waiting, restoring the same stage label resumes the **same Claude session** with `--resume`; it
is a continuation, not a fresh attempt.

## Using it

Start the owner and the app:

```sh
softdev serve
softdev console --open
```

In the app:

- **Start issue** — pick a configured repository and an open issue, fill provider/model/effort for
  every stage, and start. Each stage runs as its own Claude Code session.
- **Issue toggle** — a switch labelled **auto** in each issue card and in the workspace: on
  resumes/continues the issue following its current stage label; off lets the current step finish
  and starts no next stage. Off takes effect immediately in the UI: the switch stays off and the
  card says **pausing after this step**, even while the current session is still running.
- **Force stop** — the red button that ends the running session now and leaves it `interrupted`.
- **Track / Untrack** — one button to add or remove the issue from tracking.
- **Settings** — per-stage provider/model/effort for the issue.
- **Terminal** — select a live PM session or live issue run; headless runs show a live readable
  transcript, interactive/tmux runs show the real xterm terminal.
- **New PM/advisor session** — name and provider only; no prompt. Full auto is in the
  PM section (the project manager never starts by itself; Team Managers handle decisions), and the session's **⋮** has Resume, Mark completed and Delete.
- **Workers** — **AI / Person** (who holds the role), compact assigned-issue rows, name click to rename, **⋮** pause or
  resume, settings, log, delete.
- **Issue type** — Feature, Task, Bug, etc. is shown as a pill when GitHub has an issue type.

### From an agent, or from your phone

Install the `softdev` command on your PATH (the repository build or the installed app), so any
Claude Code session on this machine can start an issue (`softdev start widgets#28 --all claude,opus --stage
"Implement=deepseek,deepseek-flash[1m]"`), follow it (`softdev show`, `softdev wait`,
`softdev transcript`) and stop, resume or restart it. Run `softdev` for the list.

Interactive stages (Prepare) and generic sessions start with Remote Control, named after
the issue and stage, so you can answer them from claude.ai/code or the mobile app. This
needs the claude.ai login: a profile on another API has no Remote Control. Headless stages
take no input; follow them with `softdev show` or the app. Set `"remoteControl": false`
in the configuration to turn it off. A **worker-owned** issue runs its interactive-labelled
stages, including Prepare, headlessly with the autonomy instruction. The owner re-adopts a
worker's active assignments after a restart, so this does not fall back to **needs you**.
A manually tracked issue with an interactive stage shows **needs you** and starts with
**Open <stage>**.

`softdev serve` is the owner. Headless stages run in the background; `softdev open <ref>` opens a
waiting interactive stage in detached tmux, and `softdev generic [name] [--cwd PATH] [--profile P]
[--model M] [--effort E]` starts a generic session. Both use Remote Control when the profile is
eligible and survive a `serve` restart. The app attaches to those tmux sessions.

Every session starts with your **login shell environment**, captured once with the login shell
(`bash -lc 'env -0'`), so the PATH and tools are the same whether the owner was launched from a
terminal, a Windows shortcut, a logon task or an agent. Explicit variables in the owner's process
still win, except `PATH`, which comes from the login shell; the profile's `env` is applied last and
can override both. Bare `claudePath`/`tmuxPath` values are resolved through that session PATH.
Set `SOFTDEV_LOGIN_ENV=off` to disable the capture (tests and debugging).

## Projects, teams and the project manager

A **project** is one GitHub owner/organisation with a repository catalog and teams. Workers belong
to a project and a team; repositories are a subset of the catalog. A project also has a working
directory (`rootPath`): PM/advisor sessions start there, and when it is empty softdev uses the common
parent of the project's configured repository paths (for example `/home/me/dev/acme` for
`api` and `widgets`), never one repository. It is editable in the project dialog. The
factory lives in `~/.local/share/softdev-manager/factory.json` and is managed from the left-hand
project list (each project has a **⋮** menu), **Project** and **+ Team** in the console, or from the
CLI:

```sh
softdev project list
softdev project create Acme --owner acme-org --repos acme-org/api,acme-org/widgets
softdev team list acme
softdev team create acme "Core Development" --description "Backend"
softdev worker new developer-3 --project acme --team core-development --role issues \
  --profile claude --model claude-opus-5-5 --repos acme-org/api
```

In the console, press a team name to rename it inline; there is no rename dialog.

`softdev worker new` creates a stopped worker; starting it is explicit. A worker config stores the
stable `projectId`/`teamId` and keeps the display `project` field for older configs. If an older
worker only names its project or GitHub owner, softdev places it automatically, joins short
repository names to the full catalog, and merges projects that describe the same owner.

**New PM/advisor session** asks for a name and a provider, then opens a normal interactive Claude
Code session in the **project working directory** (not one repository) with **no initial prompt**;
you type the prompt there and can change model/effort with Claude Code's own commands. Softdev
writes no project or memory files. Click a PM session name to rename it inline. Each PM entry has a
**⋮** menu: **Resume session** continues an ended Claude Code session, **Mark completed** closes a
live terminal and records the session as finished (the transcript stays on disk), and **Delete
session** removes its journal entry. The card shows the mode the session started with — **Full auto**
or **Normal** — and completed sessions are shaded and dashed. **Live sessions sort first and every
group is listed**; the PM list scrolls inside a capped height so the teams and active work below
remain visible. A new triggered session can never push a live one out of view. A filter row above
the PM list searches by issue/repo text, restricts to a repository, and shows **all / live / ended**
sessions. A filter row above the issues restricts by label, **auto on/off**, **tracked/untracked**
(and repository). Both filters persist in the browser and show `shown of total` when they hide
anything.

The PM section has a **Normal / Full auto** mode switch. Full auto
applies to sessions created while it is on (manual or triggered); otherwise they advise only.
A full-auto session is unattended: it runs with `--permission-mode bypassPermissions`, receives a
system prompt that forbids confirmations, and has `AskUserQuestion` disabled. It finishes the job
itself within what the repository's rules let its role do (who merges, closes or labels is written
there, not in the app) and reports afterwards; when it needs something it cannot do or decide, it
takes the waiting path those rules describe. When its job is a decision or a relabel that unblocks a stage, it reports and finishes;
it does not wait for the stage or the rest of the pipeline, which continue independently.
The session card shows **Full auto** or
**Normal** so the mode it started with is visible. An existing session keeps its mode; change it
before creating the session, or complete/restart the old one.
Every Team Manager and collaborator session starts with a three-line **role brief** (`src/core/roleBrief.ts`): who it
is, its role, team and project, and that its rules are the repository's `CONTRIBUTING.md`
and `docs/agents/pipeline.md`. Step prompts stay short and point at those rules instead of restating them, so a change
in the way of working needs no change here.
A **Team Manager** that is on (it always works in full auto, with the prompts set for its team in Configuration) creates a session once for a **tracked, auto-on** issue held by one of its collaborators when it reaches human review, or
when it reaches a waiting label listed in the pipeline's `labels.pmWaiting`. Waiting labels not in
that list (for example `waiting:other`) only produce the notification/Slack message; they are not
delegated to a PM. The trigger is keyed by stage and waiting label, so a new decision at a later
stage starts a new PM even if an earlier PM session is still open. A triggered session records the
issue state that started it; when the issue moves past that state (or a newer PM supersedes it), the
owner marks the PM **Completed** automatically. An ended session is completed immediately; a live
one is closed after five quiet minutes with no transcript activity (one quiet minute when the issue
is already **closed**), so a merge or tool still in flight is not interrupted. Manual PM sessions and triggered sessions whose issue is still in the
same state are left for you to complete. The prompts used by those
triggered sessions, normal and full auto, are editable on **Configuration** with placeholders such
as `{issue}`, `{status}`, `{waiting}` and `{url}`; saving applies to the next trigger. The same
mechanism covers sprint planning and Notion-to-issues migration: write or configure the prompt for
that job.

### Autonomous project worker

A worker selects eligible issues in one project and drives them to human review without routine
approvals. Configure it in `~/.config/softdev-manager/workers/<name>.json` or with **Settings** on
the worker card in the console; see `examples/worker.example.json`. The default provider applies to
every stage, with optional per-stage overrides. `planner: { profile, model, effort }` selects the
planner separately, so it can use a stronger or cheaper model than the stages; the worker
**Settings** dialog edits it. The controller reloads the file on every poll, so saved edits apply
without restarting it.

A worker is created inside a team, so its project, team and repositories come from that team and
the project catalog; they are not selected in the worker form. **Provider**, **model** and
**effort** come from the local softdev profiles, with optional per-stage overrides. Repositories
must be configured in softdev (local checkout + pipeline). Older configs with short repository
names keep working and are migrated when saved.

The planner is configured separately from the stage sessions. On the worker page, **Settings**
has **Planner provider / model / effort** (plus the planner prompt on Configuration). Leave a
planner field on **Same as worker / Worker default** to inherit the corresponding worker setting;
choose a cheaper model such as `sonnet` or `haiku` to reduce selection cost. Planner changes only
affect issue selection; stage sessions keep the worker and per-stage settings. The controller
reloads the config every poll, so a saved planner change applies without restarting it.

Selection is meant to be inspectable, not magic. Every planning round writes
`~/.local/share/softdev-manager/workers/<name>/selection.json` with all open issues, the eligible
candidates and every exclusion reason (parked, blocked by a dependency, already tracked, claimed by
another worker, waiting/done label, no stage label, or more than one). The round itself writes
`planner-decision.json` with the resolved planner profile/model/effort, whether the prompt was
custom or the default, the full prompt, the chosen issue and reason, dependencies, duration, cost and
the final result text. Native GitHub **blocked by** links are checked too: an otherwise-eligible
candidate with an unresolved blocker is excluded as `github-blocked` and never reaches the planner.
A tracked issue that would otherwise start is shown as **blocked by deps**; the owner starts it on
the poll after every blocker closes or merges. This dependency hold is derived, so it releases by
itself. Every `gh` call has a 30-second timeout; after one dependency-check failure the worker stops
querying the rest of the candidates for that tick and retries on the next poll. A manual **pause** is
a different state and is never cleared automatically.
The worker page renders these: the resolved planner, a **why idle** banner
(slots in use, waiting for a person, outside hours, no open issue, nothing eligible, a planner
decline or failure), the eligible list, grouped exclusions, blocked-by rows with each dependency's
merged state, and the prompt/result. An issue blocked by a wrong dependency can be **Unblocked** from
that panel; the planner may block it again if it still sees an unmerged prerequisite. The worker
page, not the console guessing from GitHub, is the authority for these reasons. After a planner
decline, the worker waits five minutes before asking again; completing an assignment, unblocking a
dependency, pressing **Unblock**, or starting/resuming the worker clears the wait, and the panel shows
the next look time. The planner has a 5-minute timeout; a planner failure, timeout, invalid result
or failed start is recorded and retried on the next poll instead of stopping all selection. Unknown
planner profiles remain a configuration error.

Several workers may share a project and team, for example Developer1 and Developer2. Create a
second worker from an existing one:
```sh
softdev worker clone acme developer2
```

The clone starts stopped. Or use **+ Worker** inside a team. The project, team and repositories are
implicit from that team and the project catalog; the form edits the display name, provider/model/
effort, per-stage defaults, poll interval, `maxActive`, `maxWorking`, repository scope, required
labels and working hours. A worker has
a stable id (shown as **Worker ID** in Settings) and an editable display name; changing the name
never stops the controller or moves its files. **⋮ → Delete** stops it, archives its
state/logs/reports under `~/.local/share/softdev-manager/workers/archive/`, and removes its config.

**Scope.** Settings → Scope picks the project repositories the worker may scan and an optional
comma-separated list of **required labels**. The candidates are filtered deterministically before
the planner sees them: a worker only reads its chosen repositories, and an issue missing any
required label is excluded as *outside the required labels* in the Selection panel. Use the label
field to pin a worker to a sprint (for example `sprint:2026-W47`) or another shared label; this is
not a prompt instruction and the planner cannot select outside it.

`maxActive` is how many **working issues** one worker has: issues it can actually move. Issues
waiting for a person (a waiting label), interrupted, invalid and paused stay active, claimed
and visible, but they do **not** reserve a slot, so two issues waiting on a decision no longer idle
the worker. The worker may hold more assignments than `maxActive`; it keeps picking while its
working issues are below `maxActive` and live sessions below `maxWorking`. When a waiting issue is
released it is already assigned: the owner starts it, or shows it as **queued** if the live-session
cap is full, and starts it automatically when a session ends. `maxWorking` is the hard live-session
cap. A manual (not worker-owned) issue is never queued; explicit Resume/Restart/Open remain your
decisions. A final human-review issue does not count; it frees the slot and its session. So with
`maxActive: 1`, one issue waiting for you still leaves the worker free to start another issue. Press the worker
row to see one compact row per assigned issue with its GitHub state. Before starting an issue, a worker takes
a local claim with a 10-minute lease; another worker cannot select a claimed issue, and a crashed
worker's claim expires.

Working hours can run overnight. Set `from` later than `to` (for example `22:00`–`07:00`) and
`days` names the day the window starts, so a Monday window covers Tuesday before 07:00. Outside the
window only new issue selection pauses; running sessions continue.

Each worker shows **AI / Person**: who holds the role. **AI**: the app runs its sessions. **Person**: someone holds
the role; the app picks nothing and starts no session for it or for the issues it holds, and a Slack request to it is
left for that person, with a notification saying so. **Pause** and **Resume** are in the worker's **⋮** menu: a
temporary stop of an AI-driven worker (credits, a change you are making); it does not change who holds the role and does
not control issues already assigned — each issue has its own toggle. Press the worker row
to open its page and see one compact row per assigned issue with its GitHub state (a human-review
issue stays visible after it frees the active slot); press the name text to change the display name
inline. The **⋮** menu has settings, log and delete.

The worker page is the lifetime view: status, project/team, provider/model, the resolved planner,
slots and working hours, the **Selection** panel, active issues, completed/selections/alerts counts,
and a filterable trail of the worker's audit events (selections, assignments, lifecycle and alerts)
grouped by day. A controller that is not running shows **stopped**, not an error. Closed assignments
are separated from open ones and stay visible under **Closed assignments** with a note that the next
worker tick clears them. The slot card is labelled **Slots (max)** and shows the configured limits.
The Selection panel shows the why-idle reason, candidate list, grouped exclusions, blocked
dependencies with an **Unblock** action, and a collapsible planner prompt/result with cost and
duration. Counts cover the whole audit file; the trail keeps a balanced recent slice (last 100
selections, 100 assignments, 60 lifecycle and 140 alerts), so a night of warnings cannot bury the
selections. Identical repeated warnings collapse into one `Warning ×N` row with its time range. It
also has the picking toggle, Settings and the raw actions log.

### Decision models (shadow)

The app makes its routine choices by written rules. Before a small model is trusted with one, it runs in shadow:
set `"deciderUrl"` in the user config and every rule-made choice (today: which pipeline a Slack request starts) is also
asked of the model, in the background. The model's answer, or that it is unsure, is logged in
`<journal>/decisions.jsonl` and never acted on. `softdev decisions` says how often it answered and agreed with the rule,
with the latest disagreements. Any engine fits behind the URL (`POST {task, text, choices}` →
`{choice, route: auto|review, confidence}`); `scripts/laya-decider.py` is one for laya.

The tier of a job is the second such choice: whether a Slack request or an attention batch of a worker with a small
model (`light`) is a small job (a look, which only decides and hands real work over) or real work. What each job turned
out to be is logged when its session ends, so `softdev decisions` also says how often the rule and the model were
right. `"tierDecider": "use"` lets the model's sure answers pick the tier; the default, `"shadow"`, only logs them.

### Google's agent harness (agy)

A profile with `"harness": "agy"` (Settings → Providers: "Google agy") runs its sessions with Google's `agy` CLI,
signed in on this machine; its models are those `agy models` lists. A stage is one print-mode run; a Team Manager or
Project Manager session is one turn in tmux, and a reply continues the conversation. The app's Slack and meeting tools
are added to agy's global MCP config (`~/.gemini/config/mcp_config.json`) and learn whom they serve from the session's
environment; Notion and Figma are agy plugins the person connects in agy. Advisors stay on Claude Code. A profile's
`fallback` (Settings: "When it is out of quota") moves a stage that hit the provider's limit to another provider.

### Subscriptions, fallbacks and alerts

The Subscriptions page shows each provider's limits as the provider reports them (Claude's five-hour and weekly use,
agy's two model groups, Ollama's credits), what the work used, and the pay-as-you-go budget (only for providers paid
per token, such as DeepSeek). Past 80% and 90% of a limit the app warns in its own Slack channel (create it there).
When a limit is reached, the work moves to another account of the same subscription with the same model and effort;
only when none has room does a rule in Settings → Fallbacks move it to another model. Stages and the Team and Project
Managers' sessions alike start on the first model of that chain with room, and a session the provider refuses at once
is started again there.

### Trying a provider first

Settings → a provider → **Try it** opens a window of its own, apart from every project. It shows the provider's saved
model and lets you pick the model and effort for this try-out, then starts a session in an empty folder of the app's
(no project, no worker) and shows only its terminal: ask it anything, such as "can you read my Notion? my Figma?".
Closing the window ends the try-out — the session is killed and the run marked done.

### Using the console from a phone

The console listens on this computer only (127.0.0.1:4319). To use it from a phone, reach it through Tailscale (a
private network of your own devices): install Tailscale on Windows and on the phone with the same account, run
`tailscale serve --bg 4319` in Windows, and open the `https://<computer>.<tailnet>.ts.net/#token=<console token>` link
on the phone (the token: `cat ~/.local/share/softdev-manager/console-token`). Nothing is exposed to the internet.
Links (Slack, GitHub, Notion) open on the device you are using: on a phone or tablet they open there; in the desktop app
they open in your default browser, with its logins.

### Around the clock

What keeps the work going with no one at the computer, and who is called when something is needed:

- The owner, the console and the decider are systemd user services (`Restart=always`, lingering), so they start with
  WSL and come back after a crash. WSL itself starts only when Windows starts it: a Windows task at logon
  (`schtasks /Create /TN "Start WSL" /TR "wsl.exe -d Ubuntu-24.04 --exec /bin/true" /SC ONLOGON /F`) and
  `instanceIdleTimeout=-1` in `.wslconfig` keep it up. Windows must not sleep on power.
- When the app was down more than 30 minutes while AI workers were on, it says so in the escalations channel once it
  is back (`owner.downtime`).
- A network drop is retried; a provider's limit moves the session to another account, then to the provider's
  `fallback`; a budget (Spend → Usage budget) stops new stage sessions when it is reached.
- People are called only by the company's paths: the escalations channel (with a mention, so the phone rings) for the
  founders and the Engineering lead, meeting invitations by reaction, the review gate, a stopped line.

### Usage audit

`softdev usage` sums tokens and cost by day, model, stage, subscription and worker; `softdev usage --ledger --csv` lists
every record (when, worker, subscription, harness, model, session, tokens, cost, run). A subscription's flat price is not
a per-token cost: its tokens are counted, and priced only if `pricing.json` has a rate for the model.

### Looks

A session on a worker's small model is a look: the Project Manager's daily look, the Team Manager's daily note and
attention. It reads what it needs but posts and changes nothing; its Slack tool offers `hand_over` instead of
`slack_post`. When it finds work it hands it over, and the app starts the same step on the worker's normal model with
what the look found. The small model is set in the console (Project Manager, Team Manager: "Small model for looks").

### Advisors

An **Advisor** is someone outside the company the founders consult about the market and the business
(Configuration → project → **Advisors** → **+ Advisor**). It is in no team and has no repositories, tools or Slack,
so the code does not bias it: it only speaks in the meetings you invite it to (docs/MEETINGS.md, Advisors).
**AI**: it runs on its model in a folder of its own, away from the project code, with the meeting tool, web
search/fetch and (on by default) the Notion MCP server, which may also write; no Slack. The **Advisors** page holds a
project-wide `AGENTS.md` and shared `docs/`; each advisor has its own `AGENTS.md` (its **brief**) and `docs/`, uploaded
on its page, like a Claude Code project. agy reads the files; Claude Code advisors get their text in the brief. **Person**:
someone you ask in a chat app; the meeting's **Copy for <name>** gives you what to paste, and **Speak as** puts their
answer in the meeting.

Planning, triage and reviews are the Project Manager's and Team Managers' work (their pipelines and requests in
Slack); a manual session is only for a role a person holds.

### Shutdowns and outages

Journal writes survive shutdown, but the owner, worker and detached sessions do not. With the systemd units the
owner starts at boot and restarts the workers in their previous state. `resumeAfterRestart` (default off; on in this
installation) continues the same stage session when a restart cut it off; without it, dead headless runs and
interactive sessions that ended without a handoff appear as `interrupted`; the issue header shows **Resume run** and **Restart
stage**. Resume continues the same Claude session (`--resume`), including an interactive Prepare, in
a new detached tmux, and clears a manual/usage-limit pause. Restart starts a fresh run when the
transcript is gone. A paused issue shows **Continue**; an interactive stage shows **Open <stage>**. Buttons show **Resuming…** / **Continuing…** while the owner request is in flight and report the result or error inline, prefixed with the issue key; selecting another issue clears the message. A paused issue whose latest run is resumable still shows **Resume run** and **Restart stage**. With `softdev service install` the owner and console are systemd user units: they restart after a crash, start when the WSL distro boots, and keep detached sessions alive across a unit restart. Logs rotate at 5 MiB (three archives) and the audit file rotates at 64 MiB, so an always-on installation does not grow one unbounded file.

GitHub and owner outages are transient: the worker warns and retries. A headless session killed by a
network/provider outage (`ECONNRESET`, DNS/timeout, 502/503/504, socket/fetch errors) is classified
as `interrupted` and the owner resumes it automatically after 1, 5 and 15 minutes while the stage
label still points at that stage; after three attempts it leaves it `interrupted` for a manual
**Resume**. Usage-limit, authentication and ordinary task errors are not retried automatically; after the provider window resets, **Resume run** continues the same session and clears the usage-limit pause.
Pause persists, but it only stops new worker selections; tracked issues can still resume when their
GitHub labels change.

### Local factory console

```sh
softdev console
# softdev factory console: http://127.0.0.1:4319/#token=…
```

The console is a local, mobile-friendly three-pane factory workspace: **projects and navigation** on
the left, the **project manager, teams, workers and active work** in the middle, and the **selected
issue, worker or session** on the right. Navigation has icons, and the Windows launcher opens Chrome
maximized. GitHub and other external links open through the **system default browser** (for example
Firefox with your existing logins), not inside the Chrome app window. An issue selected in
the workspace has a **↗** link to its GitHub page, and each active issue on a worker page has the
same link. The **«** button hides the projects pane; a narrow strip with the
SoftDevry logo stays on the left and restores it when clicked. Dashboard, Notifications, Configuration,
Settings and Archive hide the project hierarchy; choosing a project brings it back and
leaves the workspace empty until you pick an issue, worker or PM session. **Start issue** chooses a configured repository and an open issue, sets
provider/model/effort for the stages, and starts. A tracked issue with no session yet is shown as
Manual. If the first stage is interactive, the issue offers **Open stage**, which starts it in
detached tmux with Remote Control. The pipeline strip shows the actual run sequence, including
repeated stage visits and failed attempts (`✗ Test review · failed`), rather than one chip per stage.
The workspace then has an embedded **Terminal**: a real xterm
attached to the tmux PTY, with the keyboard and mouse behaving as in a local Claude Code session.
Active issues show the issue-processing worker driving them, or **Manual** when the work was started
by hand (PM sessions are not issue-specific and never appear there).
Closed issues and ended generic sessions are in Archive and show as closed even if they still carry
the done label. Archived state is refreshed at startup and by a full owner poll every five minutes. Each issue has
an **on/off toggle**: on resumes/continues following the current stage label; off lets the current
step finish and starts no next stage. Off is reflected immediately (the switch stays off and the
card says **pausing after this step**) even before the live run ends. **Force stop** ends the run now. **Track/Untrack** adds or
removes tracking. **Settings** edits the provider, model and effort of every stage for that issue;
changes apply to
stages that have not started. Live means the recorded process and session are actually alive; an
interactive session is found by its session id even when no pid was recorded. Issue status comes from the owner's latest published view, so it also shows transient
reasons a label cannot carry — a WIP-deferred stage, an issue paused by you, or a ready issue whose
owner is not running. The console can start, pause and stop workers. It binds to `127.0.0.1` by
default and requires a bearer token stored with mode `0600` in the journal. Use `--host` only on a
private network such as Tailscale; anyone with the token and network access can control workers. It
exposes no arbitrary shell commands.

**Pull requests and Follow-ups** are shown read-only. An issue card gets a compact PR line when a
pull request closes it: readiness (`ready`, `checks failing`, `review`, `draft`, `conflict`,
`follow-ups`, `merged`, …), a link, and the `## Follow-ups` count. Selecting the issue shows the same
badge and link in the workspace header plus a **Follow-ups** button that lists every linked PR and
its checklist items. The Dashboard adds **PRs ready** and **Follow-ups open**. Readiness comes from
the PR state, draft flag, mergeability, review decision, latest check per name, and the Follow-ups
section; it mirrors the repository gate's rules. It does not merge, tick checkboxes or create
follow-up issues.

**Settings** holds the machine-level concerns: GitHub/Claude/MCP/Slack connection status, provider
profiles, the usage budget and the model price book. **Configuration** is only factory behaviour: PM defaults, workers,
prompts and repository pipelines. **Notifications** holds the inbox and its Slack delivery settings.

The Connections card lists the MCP servers reported by `claude mcp list` with their health
(`connected`, `degraded` when the server answers but its tool list times out, `failed`, `needs-auth`, `pending`, …). **Check now** refreshes it. **Reconnect idle
sessions** restarts each live PM session with `claude --resume`, so Figma, Notion and the other MCP
servers connect again while the conversation continues. A session whose transcript was active in the
last two minutes is refused, because restarting it would interrupt work; stop it or wait, then
reconnect. A server that reports `needs-auth` still needs `claude mcp login <name>` (or
`softdev`-started sessions will keep failing until it is authenticated). A live session's **⋮** menu
also has **Reconnect MCPs** for the same action on one session.

The page is installable from the browser as a PWA. Run `softdev console --open` to start the
server and open it; the installed app still needs that console process running. The token is
remembered after the first visit.

### Usage and budget

Each headless session records the token counts and cost from Claude Code's result line. Planner
rounds append to `workers/<name>/planner-ledger.jsonl`, and ended PM/interactive sessions are read
from the last cumulative `cost-state` line in their Claude transcript; a live session without that
line is shown as usage pending. The **Dashboard** plots full-width daily cost and token charts stacked by model, plus
cost by model and stage, and keeps exact tables in collapsible sections. Delivery adds a **Metric over time** chart
(choose completed, sessions, cycle, stage, failure, handed off, queue or handoff) and a **Model scorecard**: how the
sessions that ran each stage on each provider · model ended — read within a stage, with small samples taken lightly.

**Settings → Model prices** stores USD-per-1M rates for input, output, cache read and cache write in
`<journal>/pricing.json`, grouped by **provider** (the run profile: `claude`, `ollama`, `deepseek`).
Each provider can define named **time windows** once (for example DeepSeek off-peak
`00:30–08:30` in `Asia/Shanghai`, or Ollama's weekday peak window `12:00–18:00` UTC on days
`1-5`); each model then has default rates plus optional rates for those windows. The default applies outside every window, and a model without a window rate inherits its
default. Model tags such as `:cloud` and `[1m]` are matching hints, not separate models: the
Settings list and pricing lookup use the base model id (`deepseek-v4.1-flash` prices
`deepseek-v4.1-flash:cloud[1m]` too). When a model has rates, its cost is computed from tokens; otherwise the dashboard falls
back to the `total_cost_usd` reported by Claude Code. No separate "reported" figure is shown: the cost in the tables
and tiles is the number the app uses. No
rates are invented, so enter your provider's prices for Ollama/DeepSeek/GLM. Stage and planner runs
are priced at their start time; a resumed PM session is priced at the earliest known start of that
conversation because its transcript reports cumulative tokens. The total cost includes stage runs,
planner rounds and PM sessions. The dashboard and `softdev usage` show provider + model rows, and a
v1 `pricing.json` is read as the `*` provider.

**Settings → Usage budget** sets optional daily/monthly USD or token ceilings (stored in
`<journal>/budget.json`). When a ceiling is reached, the owner starts no new stage: the issue shows
`deferred` with the reached limit as the reason, and sessions already running finish. Planner and
PM spend counts toward the same ceilings. The checks are made before a stage starts, never mid-run. `softdev usage [--json]` prints the same totals from a
terminal; `softdev usage --backfill` reads the streams of runs recorded before token capture once to
fill their missing usage. A provider usage-limit error pauses that issue and is audited; after the provider window resets,
**Resume run** continues the same session and clears the pause (**Continue** clears the pause alone).

### The Project Manager

Every project has a Project Manager: a worker of role `pm` (one per project, created by the owner), with its name,
handle, provider and model on **Configuration → project → Project Manager**, and its **AI / Person** switch in the side
bar. Messages to it in the project channel start its session (Team Managers ask it there; it asks the Engineering lead or
the Founders in the escalations channel). **+ Session** starts a session with it that you talk to: its role brief,
the Slack tool and the meeting tool for scheduling. It has a **normal** model for routine requests and a **Strong model
for planning** (Configuration → Project Manager); the app picks the strong one by itself when a request or a meeting is
about a sprint, plan, roadmap, architecture, strategy, retro, estimate or decision, so planning never waits for you to
choose a model.

### Meetings

**Meetings** in the left navigation are rooms where people and AI-driven workers meet: a folder per meeting with its
transcript and artifacts, a live chat view, a composer when you take part, zip download and delete, 30-day retention.
The chair runs the meeting; the app wakes the AI participants it addresses, each with one session for the meeting and
the built-in `softdev-meeting` tool. See `docs/MEETINGS.md`.

### Notifications

The owner records a notification whenever a tracked issue changes into human review, waiting for a
person, interrupted, paused or invalid, and once when a usage ceiling is reached. The
**Notifications** view shows unread cards with an accent tint, `Unread` pill, accent dot and stronger
title; read cards are subdued and carry a `Read` pill. The newest 100 are day-grouped cards with a
severity accent, kind icon
and compact actions: open in SoftDevry, open on GitHub, toggle read/unread, and delete. It also has
**Mark all read** and **Delete read**. The inbox is local:
all items live in `<journal>/notifications.jsonl` and are always available.

**Notifications → Notification settings** can send the same alerts to a Slack incoming webhook. The webhook
and per-event switches live in `<journal>/notifications.json`; a failed send is audited and never
affects the pipeline. Use a private channel because messages include issue titles and links.
**Send test** delivers one test and also saves it in the inbox. `softdev notifications [--all]`
prints unread items from a terminal.

### CLI

```sh
node dist/cli.js status <ref>          # the derived status as JSON
node dist/cli.js run <ref> [--once]    # track and run the loop in the foreground
node dist/cli.js runs <ref>            # the issue's stage timeline
node dist/cli.js usage [--json]        # recorded tokens/cost and the budget status
node dist/cli.js notifications         # unread human-action and budget alerts
```

`<ref>` is `<owner>/<name>#<n>`, or `<name>#<n>` when exactly one configured
repository has that name. `run` exits `0` when the issue reaches `human-review` or
`closed`, `2` for `blocked`, `paused`, `deferred` or `invalid`, `3` when an
interactive stage is waiting for you (it prints the command and working directory),
and `1` on errors. Ctrl-C leaves a live run running (it is detached) and says so.

## Development

```sh
npm install
npm run check     # typecheck + lint + tests
npm run build     # dist/cli.js
```

The tests never call the real `gh` or `claude`: they use the fakes in
`test/fakes/` and temporary directories.

Before a deploy, `npm run ui:check` opens every console view in Chromium (dark and light, Playwright) against the
running console and fails on any page or console error; screenshots go to `tmp/ui-check/`.

- `docs/HOW-IT-WORKS.md` — three pictures to explain the app: its processes, what wakes whom, one work item.
- `docs/ORCHESTRATION.md` — how a control press becomes a Claude Code session: processes, status
  precedence, controls, outcomes, worker ticks and what is deterministic versus model-driven, with
  diagrams. Update it whenever behaviour changes.
- `docs/MEETINGS.md` — meeting rooms: files, turns, the meeting tool and the console view.
- `docs/WORKER-LIFECYCLE.md` — project/team/worker model, PM sessions and lifecycle
  settings, onboarding and migration. A proposal, not implemented.
