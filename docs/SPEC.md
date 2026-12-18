# softdev-manager: specification

A local software-factory app (a small CLI plus a three-pane console/PWA) that runs Claude Code sessions for a label-driven agent pipeline on GitHub issues, and keeps a local history of the sessions it started. The app owns the runtime; no editor is required.

Sections 1–10 and 12 specify the current **softdev-manager** behavior. Section 11 specifies the planned **softdev-agent** product vision; it is not a claim that those capabilities are already implemented. For a behavioral overview with diagrams, see `docs/ORCHESTRATION.md`; for the proposed project/worker/role model, see `docs/WORKER-LIFECYCLE.md`.

Implementation order and tests: `history/PLAN.md`. Where this file and `history/PLAN.md` disagree, this file wins.

## 1. Terms

| Term | Meaning |
|---|---|
| Pipeline | A set of stages a GitHub issue passes through. The issue's labels say which stage is next. Defined per repository in a pipeline file (§4.1). |
| Stage | One unit of work done by one fresh Claude Code session (Prepare, Test, Implement, ...). |
| Stage label | The label that means "this stage is next", e.g. `stage:test`. |
| Claim | The stage's session removes the stage label when it starts work. Done by the session, never by this tool. |
| Handoff comment | An issue comment whose first line is `## <Stage>: done`, `passed`, `failed`, `waiting` or the legacy `needs human action`. Written by the session. |
| Waiting label | One of the labels meaning the issue waits on a person: `waiting:decision`, `waiting:merge`, `waiting:human`. |
| Done label | Label meaning the agents are finished (`ready-for-review`). |
| Headless stage | A stage run with `claude -p`, no terminal, no person. |
| Interactive stage | A stage run in a terminal with a person (Prepare). |
| Run | One execution of one stage for one issue, started by this tool. |
| Generic session | An interactive Claude Code session not tied to an issue. |
| Tracked issue | An issue the user explicitly asked this tool to drive. |
| Journal | This tool's local record of tracked issues and runs (§5). |
| Profile | A named set of environment variables (plus optional model and effort) that selects the provider a session uses. |

## 2. Principles

1. **GitHub decides.** What to do next for an issue is computed only from the issue on GitHub (state, labels, comments) plus "is one of my runs alive". The journal never decides what stage is next.
2. **The journal is an index.** It holds what GitHub cannot: which issues are tracked, which session id belongs to which run, and the output of each run. Deleting it loses history and the tracked list, never correctness.
3. **The session does the pipeline work.** Claiming, checking limits, branches, worktrees, handoff comments and the next label are done by the session following the repository's own docs. The tool does not know the order of stages or the kinds of work; it only maps a stage label to a prompt.
4. **A stage done by hand is normal.** A person, or a session on another machine, may do any stage. The tool then simply sees the next label.
5. **Never a silent stop.** A headless run that ends without leaving the issue in a state someone will pick up is repaired by the tool (§7.4).
6. **Explicit only.** The tool acts only on tracked issues. It never scans the board for work.
7. **Agents never merge by default.** The issue pipeline never merges, closes issues or removes labels. The exception is a PM session created while **Full auto** is on: its prompt may authorize GitHub/Notion actions as the user, and every action is audited. The default is off.

## 3. Verified facts about Claude Code (CLI 2.1.322)

Checked on the target machine; build on them, and re-check with `claude --help` if the version differs.

- Headless invocation that works, on the default provider and on a DeepSeek profile:
  `claude -p <prompt> --output-format stream-json --verbose --session-id <uuid> --permission-mode auto --permission-prompts none -n <name>` with stdin closed.
- `--permission-prompts none`: anything that would prompt is denied automatically. No hang.
- Stdout is one JSON object per line. Lines used by this tool:
  - `{"type":"system","subtype":"init","session_id":...,"model":...,"permissionMode":...,"cwd":...}`
  - the last line: `{"type":"result","subtype":"success"|...,"is_error":bool,"session_id":...,"num_turns":n,"duration_ms":n,"total_cost_usd":n,"permission_denials":[{"tool_name","tool_use_id","tool_input":{...}}],"result":"<final text>"}`
  - other lines (`assistant`, `user`, `system` with other subtypes, `rate_limit_event`) are kept in the log and used only for the transcript (§9.4). Unknown line types must be tolerated.
- A denied tool call does **not** fail the run: exit code 0, `subtype: "success"`, and the denial listed in `permission_denials`.
- `--session-id <uuid>` sets the session id; `claude --resume <id>` (from the same working directory, with the same provider environment) reopens it interactively.
- `--model <model>` and `--effort <low|medium|high|xhigh|max>` exist.
- Interactive: `claude [options] <prompt>` starts a terminal session with that first prompt.

## 4. Configuration

All files are JSON. Unknown keys are an error (catches typos). Every validation error names the file and the key.

### 4.1 Pipeline file (per repository, committed)

Default location `<repo>/.softdev/pipeline.json`. The user config can point to another file for a repository (§4.2), so a pipeline can be tried without committing anything.

```json
{
  "version": 1,
  "labels": {
    "done": "ready-for-review",
    "waiting": ["waiting:decision", "waiting:merge", "waiting:human"],
    "pmWaiting": ["waiting:decision", "waiting:merge", "waiting:human"],
    "repairWaiting": "waiting:human"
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

| Key | Required | Meaning |
|---|---|---|
| `version` | yes | Must be `1`. |
| `labels.done`, `labels.waiting` | yes | The done label and a label or array of waiting labels. Legacy `labels.needsHuman` is merged into the waiting set. |
| `labels.pmWaiting` | no | A subset of `labels.waiting` that a PM session may handle. Only listed labels, and only for tracked, auto-on issues, are delegated; unlisted waits and untracked/auto-off issues are notification-only. Defaults to none. |
| `labels.repairWaiting` | no | Label added when the tool repairs a run that ended without a handoff. Defaults to `waiting:human` when present, otherwise the first waiting label. |
| `permissionMode` | no, default `"auto"` | Passed as `--permission-mode` to every session. |
| `stages[].name` | yes, unique | Also the `<Stage>` in handoff comments (compared case-insensitively). |
| `stages[].label` | yes, unique | The stage label. |
| `stages[].prompt` | yes | Placeholders: `{owner}`, `{repo}` (name without owner), `{number}`, `{stage}`. An unknown placeholder is a validation error. |
| `stages[].interactive` | no, default `false` | `true`: run in a terminal with a person. |
| `stages[].entersColumn` | no | Board column the issue enters because of this stage. Used only for the WIP pre-check (§7.6). |
| `stages[].mcp` / `mcp` | no | MCP servers a stage loads, by name from the user's Claude configuration (`~/.claude.json` or `$CLAUDE_CONFIG_DIR/.claude.json`). `[]` loads none. The launch adds `--strict-mcp-config` and, for named servers, `--mcp-config <journal>/launch/mcp-….json` (mode 0600). A name that is not configured stops the launch with an error. A stage value overrides the pipeline value; absent everywhere loads everything (the CLI default). |
| `stages[].disablePlugins` / `disablePlugins` | no | Plugins to switch off for the stage (`name` or `name@marketplace`), passed as `--settings <journal>/launch/plugins-off-….json` with `enabledPlugins: {id: false}`; the rest of the user's settings (permissions, model, env) still apply. Absent: nothing is switched off. Applies to headless and interactive stage sessions; PM/advisor sessions use the same two settings from `pm.json` (Configuration → PM / advisor). |
| `stages[].types` | no | GitHub issue types this stage applies to. When any stage declares types, the console pipeline strip filters to the issue's type; otherwise it shows the stages the issue actually reached. |
| `wip` | no | Without it, no WIP pre-check. |

`examples/acme.pipeline.v2.json` in this project holds the current Acme pipeline (seven stages: Prepare, Test, Test review, Implement, Implementation review, Final review, Investigate; labels `stage:prepare`, `stage:test`, `stage:test-review`, `stage:implement`, `stage:implement-review`, `stage:final-review`, `stage:investigate`). The legacy `examples/acme.pipeline.json` keeps the old `agent:ready-to-*` labels for compatibility. Prompts follow the form `"<Stage> {repo}#{number} following docs/agents/pipeline.md"` (Prepare: `docs/agents/prepare.md`). `entersColumn`: Prepare `Ready`; Test, Implement, Investigate `In progress`; Final review `In review`; the others none.

### 4.2 User config (per machine, never committed)

Path: `$SOFTDEV_MANAGER_CONFIG`, else `$XDG_CONFIG_HOME/softdev-manager/config.json` (`~/.config/...` when unset).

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
        "ANTHROPIC_AUTH_TOKEN": "${DEEPSEEK_API_KEY}",
        "ANTHROPIC_MODEL": "deepseek-flash[1m]"
      },
      "effort": "medium"
    }
  },
  "defaultProfile": "claude",
  "stages": { "Implement": { "profile": "deepseek", "effort": "high" } },
  "pollSeconds": 30,
  "quietMinutes": 10,
  "claudePath": "claude",
  "ghPath": "gh",
  "tmuxPath": "tmux"
}
```

- `repos[].path`: the repository's **main** folder (not a worktree). `~` is expanded. Its `owner/name` is read once with `gh repo view --json nameWithOwner` run in that folder.
- `profiles.<name>.env`: variables set for the session. `${VAR}` is replaced from `envFile` first, then from the tool's own environment; an unresolved `${VAR}` is an error at spawn time (the run does not start; the error is shown).
- `profiles.<name>.envFile`: a file of `KEY=VALUE` lines. Accepted: optional leading `export `, optional single or double quotes around the value, blank lines, `#` comment lines. It is parsed, never executed. Its values are used only for `${VAR}` substitution; they are not exported to the session by themselves. Values from it must never be written to the journal, logs or UI.
- `profiles.<name>.accounts`: optional named credential sets, e.g. two subscriptions of one provider: `{ "main": { "env": { "ANTHROPIC_AUTH_TOKEN": "${OLLAMA_KEY_MAIN}" } }, "second": { … } }`. The active account's `env` is laid over the profile's `env` when each session starts, so a switch applies to the next session and running ones keep theirs. The choice is kept in `accounts.json` beside the user config (default: the first account), never in the config itself. Use `${VAR}` with `envFile` so keys stay out of the config; the console (`/api/accounts`, Settings → Profiles) lists account names only and switches them.
- The console edits this file (Settings): `GET/POST /api/config` (credentials that are literal values are returned as a mask and restored on save; every save is validated like a load and keeps `config.json.bak`), `POST /api/secrets` (sets or removes one `NAME` line, only in an env file a profile names; values are never returned), `GET /api/ollama-usage?profile&account&range` (Ollama Cloud `GET /api/usage`, server-side).
- `profiles.<name>.model`, `.effort`: optional, passed as `--model` / `--effort`.
- `profiles.<name>.models`: optional list of model names offered for this profile in the stage form (§9.2) and by `softdev profiles`.
- `remoteControl` (default `true`): interactive and generic sessions start with `--remote-control "<session name>"`, so they can be followed and answered from another device. Only for a profile without `ANTHROPIC_BASE_URL` (Remote Control belongs to the claude.ai login). Headless stages have none: they take no input by design.
- `stages.<Stage name>`: `{profile?, model?, effort?}` default for that stage on this machine. Resolution order for a run: per-issue override (§5) → `stages.<name>` → `defaultProfile`; `model` and `effort` fall back to the chosen profile's values, then are omitted.
- `defaultProfile` must name an existing profile. A profile named `claude` with `{}` means "the user's normal Claude login".
- Defaults when omitted: `pollSeconds` 30, `quietMinutes` 10, `claudePath` `"claude"`, `ghPath` `"gh"`, `tmuxPath` `"tmux"`. `maxRunsPerStage` is accepted for old configs but is **not enforced**: the owner does not cap stage attempts; retry/stop policy belongs to the pipeline and worker prompts, which ask for a person by adding a waiting label.

**Session environment.** The base is the user's login-shell environment, captured once with `<shell> -lc 'env -0'` (`shell` is `$SHELL` when it exists, otherwise `bash`). This makes the session PATH and tools independent of the terminal, shortcut, logon task or agent that launched the owner. Explicit variables from the owner's process still win, except `PATH`, which comes from the login shell; a bare `claudePath`/`tmuxPath` is resolved through that PATH. `SOFTDEV_LOGIN_ENV=off` disables the capture. From that base, remove every variable whose name starts with `ANTHROPIC_` or `CLAUDE_CODE_` and the variable `CLAUDECODE`, then add the profile's resolved `env`. (This stops the provider of whatever launched the tool from leaking into a session while still giving it the user's real toolchain.)

## 5. Journal

Root: `$XDG_DATA_HOME/softdev-manager/` (`~/.local/share/softdev-manager/` when unset). The owner, CLI and app share it.

```
issues/<owner>/<repo>/<number>/issue.json
issues/<owner>/<repo>/<number>/runs/<runId>/meta.json
issues/<owner>/<repo>/<number>/runs/<runId>/stream.jsonl     (headless only: the session's stdout, verbatim)
issues/<owner>/<repo>/<number>/runs/<runId>/stderr.log       (headless only)
generic/<runId>/meta.json
```

- `runId`: `<UTC start as YYYYMMDDTHHMMSSZ>-<stage name lowercased, non-alphanumerics → "-">`, e.g. `20261111T093000Z-test-review`. Generic: `<UTC start>-generic`.
- `issue.json`: `{ "tracked": bool, "paused": bool, "title": string, "overrides": { "<Stage name>": {profile?, model?, effort?} } }`.
- `meta.json`: `{ runId, kind: "headless"|"interactive"|"generic", stage?, label?, sessionId, pid?, profile, model?, effort?, cwd, prompt?, name, startedAt, endedAt?, exitCode?, result?: {subtype, isError, numTurns, durationMs, costUsd, usage?: {inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens}, modelUsage?: { "<model>": {inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, costUsd} }, text?}, permissionDenials?: [{tool, input}], outcome?, stoppedByUser?: bool }`. Generic runs auto-started by the owner carry `pmTrigger: { issue, status, waiting?, stage?, at }`, the issue state that started them. `permissionDenials[].input` is the tool input as a JSON string cut to 500 characters. `usage` and `modelUsage` come from the last `result` line; older sessions and providers that do not report them have neither.
- `budget.json`: `{ "version": 1, "dailyUsd"?: number, "monthlyUsd"?: number, "dailyTokens"?: number, "monthlyTokens"?: number }`. All keys are optional; absent means no ceiling. The console edits it through `/api/budget`.
- `pricing.json`: `{ "version": 2, "source"?: string, "updatedAt"?: string, "providers": { "<profile>": { "windows"?: [{ "name": string, "from": "HH:MM", "to": "HH:MM", "timezone": string, "days"?: number[] }], "models": { "<model id>": { "default": { "inputUsdPerMillion": number, "outputUsdPerMillion": number, "cacheReadUsdPerMillion": number, "cacheWriteUsdPerMillion": number }, "windows"?: { "<window name>": { …same four rates… } } } } } } }`. Rates are USD per 1M tokens and must be non-negative. Provider is the run profile (`claude`, `ollama`, `deepseek`); `*` is the wildcard/legacy provider. Windows are provider-wide, use an IANA timezone, support overnight ranges and optional `days` (0 = Sunday … 6 = Saturday; absent means every day); a model without a window rate inherits its default. A v1 `{ models }` file is read as the `*` provider, and the legacy write payload is still accepted. The console edits it through `/api/pricing`; an empty book means reported cost.
- `notifications.jsonl`: append-only notification items `{id, at, kind, issue?, title?, stage?, waitingLabel?, message, url?}`. `notifications.json` holds the Slack webhook and per-event switches; `notifications-read.json` holds the ids the person has marked read. The inbox is always recorded; Slack delivery is optional.
- Every write is whole-file: write to `<file>.tmp`, then rename.
- A missing or unreadable journal entry is skipped with a warning, never fatal.

## 6. Deriving an issue's status

`deriveStatus(snapshot, pipeline, runs, liveRunIds, now, quietMinutes)` is a pure function. `snapshot` = `{state: "OPEN"|"CLOSED", labels: string[], comments: [{body, createdAt}]}`.

First match wins:

| # | Condition | Status | Colour |
|---|---|---|---|
| 1 | issue closed | `closed` | grey |
| 2 | more than one stage label present | `invalid` (message lists them) | red |
| 3 | done label present | `human-review` | blue |
| 4 | a waiting label present | `blocked` | red |
| 5 | a run of this issue is alive | `running`, with `attempt` and `quiet` | green; yellow when `attempt > 1` or `quiet` |
| 5b | the newest headless run has outcome `stopped`, `interrupted` or `failed`, or the newest interactive run ended without an outcome; no other stage's label is present; no handoff comment was created since it started | `interrupted` (carries that run's stage) | red |
| 6 | `issue.json.paused` | `paused` | red |
| 6b | native GitHub `blocked by` issues are unresolved, or the dependency query failed/was truncated, and one stage label is present | `dependency` (with `blockers` or a reason) | yellow |
| 6c | the issue belongs to a worker whose `maxWorking` live sessions are already running, and the issue would otherwise be `ready` or `awaiting-you` | `queued` (with the worker and `running/max` reason) | yellow |
| 7 | a stage label present, and the newest run has outcome `declined` for that same stage | `deferred` | yellow |
| 8 | a stage label present, stage is interactive | `awaiting-you` | blue |
| 9 | a stage label present | `ready` | green |
| 10 | otherwise | `elsewhere` (no label: claimed on another machine, done by hand, or not in the pipeline) | grey |

- The status also carries `stage` (the stage of the present label, or of the live run).
- `attempt` for a stage = 1 + max(number of handoff comments for that stage whose verdict is `done`, `passed` or `failed`; number of ended local runs of that stage).
- `quiet` = the live run's `stream.jsonl` has not grown for `quietMinutes`. It is a signal only: **the tool never kills a run on its own** (there is no time limit).
- Handoff comment: first line matches `^##\s+(.+?):\s+(done|passed|failed|waiting|needs human action)\s*$` (case-insensitive) and the captured name equals a stage name case-insensitively.

## 7. Running stages

### 7.1 The loop for one tracked issue

Every `pollSeconds`, and immediately after one of its runs ends, the orchestrator takes a snapshot, derives the status, and acts:

| Status | Action |
|---|---|
| `ready` | WIP pre-check (§7.6); if it passes, start a headless run (§7.2). The owner does not cap attempts; a stage that wants a person adds a waiting label. |
| `awaiting-you` | Nothing for a manually tracked issue: the person starts the interactive run (§7.3). A worker-owned issue is autonomous and the owner runs the same interactive-labelled stage headlessly. |
| `running` | Nothing. |
| `blocked`, `elsewhere`, `invalid` | Nothing; keep polling. |
| `deferred` | Keep polling. Start a run again only when the stage has `entersColumn`, `wip` is configured, and the pre-check now passes. |
| `interrupted` | Nothing until the user chooses **Resume run** or **Restart stage** (§9.2). Both clear a manual/usage-limit pause; Resume continues the same session, Restart starts a fresh run. |
| `paused` | Nothing until the user chooses **Continue** (clears a user or usage-limit pause). A waiting label removed together with a stage label clears a latent pause and resumes orchestration. |
| `dependency` | Nothing; re-check native GitHub dependencies every poll. The owner starts the stage on the poll after every blocker is closed or has a merged closing PR. A failed/truncated check holds with its reason. |
| `queued` | Nothing; wait for a live session of the same worker to end. The hold is derived, so the next poll starts the stage automatically. A manual issue (not owned by a worker) is never queued. |
| `continuing` | Launch the in-progress stage on its configured fallback when the worker has capacity. The continuation takes precedence over new work. |
| `human-review` | Keep `tracked: true`; start no stage. The owner keeps polling, so if a person removes the done label and adds a stage label, that stage starts automatically. |
| `closed` | Set `tracked: false`; the periodic loop stops polling it. |

Polling one issue is one snapshot `gh` call, plus one native `blockedBy` GraphQL query when the issue is otherwise startable (cached briefly). A failed `gh` call (network, rate limit) is logged, shown as a warning on the issue, and retried at the next poll; it never changes state.

A full refresh runs every five minutes, plus at startup and on an explicit refresh. It also polls untracked issues, which the active-only loop skips. This is how an issue closed after it was finished reaches the archive with `state: CLOSED` without a manual `softdev list`; it never starts work on an untracked issue.

### 7.2 Headless run

1. Create the run directory and `meta.json` (with a fresh UUID v4 `sessionId`, no `pid` yet).
2. Spawn, with working directory = the repository's main folder, the session environment of §4.2, stdin ignored, stdout appended to `stream.jsonl`, stderr appended to `stderr.log`, **detached** and unreferenced so it survives a caller restart:

   ```
   <claudePath> -p <prompt> --output-format stream-json --verbose --session-id <sessionId>
       --permission-mode <permissionMode> --permission-prompts none -n "<repo>#<number> <Stage>"
       [--model <model>] [--effort <effort>]
   ```
3. Write `pid` to `meta.json`.
4. The run is **alive** while its pid exists and (on systems with `/proc`) `/proc/<pid>/cmdline` contains the `sessionId`. Check every 2 seconds. When `pid` is absent or invalid, softdev scans `/proc/*/cmdline` for the `sessionId`. The owner and the console both use this check, so a live session is not reported as stale.
5. When it is no longer alive: read the last `result` line of `stream.jsonl` if there is one, fill `endedAt`, `exitCode` (when the tool saw the exit itself), `result`, `permissionDenials`; then classify (§7.4).

Because the tool only watches a pid and a file, a run started before a restart is picked up again after it (§7.5).

### 7.3 Interactive run and generic session

- Interactive stage command: `<claudePath> --session-id <sessionId> --permission-mode <permissionMode> -n "<repo>#<number> <Stage>" [--model ...] [--effort ...] [--remote-control "<name>"] <prompt>`, working directory = the repository's main folder, session environment of §4.2. `meta.json` has `kind: "interactive"`.
- **Open interactive stage** / `softdev open` runs the command in detached tmux under the owner. Each detached session has its own tmux server socket, `softdev-manager-<sessionId>`, so the pane inherits exactly the session environment even when other tmux servers are running. The session name is `softdev`; attach with `tmux -L softdev-manager-<sessionId> attach-session -t softdev`.
- A detached session records the pane pid in `meta.json` and uses the same liveness check as §7.2. It survives an owner restart and is adopted by reconciliation (§7.5). When it ends, set `endedAt` and poll the issue at once. Interactive runs have no outcome classification and no repair: a person was there.
- **Interactive resume.** An interactive run that ended without an outcome and without a later handoff is `interrupted`, with the reason `the interactive session ended without a handoff; resume it`. `resume` starts `<claudePath> --resume <sessionId> --permission-mode <mode> -n "<name>" [--model ...] [--effort ...] [--remote-control]` in a new detached tmux, records a new run with `resumeOf` and the same `sessionId`, and the app Terminal attaches to it. A run that ended after a handoff comment or a new stage label is not interrupted. `restart` for an interactive run starts a fresh interactive session in the same way.
- Generic session: the same without stage, prompt or permission mode: `<claudePath> --session-id <sessionId> -n <name> [--remote-control "<name>"]`, in a folder the user picks, with a profile the user picks. `kind: "generic"`. `softdev generic [name] [--cwd PATH] [--profile P]` starts one through the current owner, defaulting to the current folder and `defaultProfile`.
- In the development `softdev run` command, an interactive stage is not started: it prints the exact command and working directory and exits with code 3. The agent-facing `softdev open` instead asks the live owner to start it.

### 7.4 Outcome of a headless run, and repair

`classifyOutcome(after, stage, pipeline, runStartedAt)` is a pure function over the snapshot taken after the run ended. First match wins:

| # | After the run | Outcome |
|---|---|---|
| 1 | issue closed, or done label present, or a stage label other than this stage's is present | `handed-off` |
| 2 | a waiting label present | `needs-human` |
| 3 | this stage's label present | if a handoff comment for this stage was created after the run started: `handed-off` (a bounce to the same stage); else `declined` (the session stopped before claiming, e.g. a WIP limit) |
| 4 | none of the above | `no-handoff` |

Three cases leave GitHub untouched, because the session can be resumed (`claude --resume`). When rows 3-4 would give `declined` or `no-handoff`: if the user stopped the run, the outcome is `stopped`; if the process died without a `result` line (a shutdown, a kill, a crash), it is `interrupted`; if the `result` line has `is_error: true` (a usage limit, an API failure), it is `failed`, and the status carries the result text as its reason. In all three the issue shows `interrupted` and nothing runs again by itself.

Otherwise only `no-handoff` (the session ended by itself without handing off) is repaired, and only like this, in this order (so the Slack notification fired by the waiting label finds the comment already there):

1. Comment on the issue:

   ```
   ## <Stage>: waiting

   softdev-manager: the <Stage> session ended without handing off, so the stage label was put back and the issue is waiting for a person.

   - Result: <result subtype, or "no result (the process died)">, exit code <code or "unknown">
   - Refused commands: <none | one line per permission denial: tool and input, cut to 200 characters>
   - Session: `<sessionId>` (run from <cwd>: `claude --resume <sessionId>`)

   Remove `<repairWaiting>` or comment `/resume` to run the stage again.
   ```
2. Add this stage's label.
3. Add the configured `repairWaiting` label.

**Resume run** clears `issue.json.paused`, then starts a headless run with `--resume <sessionId>` in place of `--session-id`, the same profile, model and effort as the interrupted run, and a fixed prompt telling the session to re-read the issue and finish the stage; its `meta.json` has `resumeOf: <runId>`. **Restart stage** clears the pause, adds the stage label back if the issue has none, then starts a fresh run of the stage.

If a repair call fails, the issue shows an error and the repair is retried at the next poll until the snapshot no longer matches row 4.

These, and the label added by **Restart stage**, are the only writes the issue pipeline ever makes to GitHub. A PM session in Full auto may additionally comment, label, create or merge as the authenticated user; see §10.4.

### 7.5 Start-up reconciliation

On owner start, for every journal run without `endedAt`:

- alive → keep watching it;
- not alive, headless → finish it as in §7.2 step 5 (exit code unknown) and classify it (§7.4): without a `result` line it is `interrupted` and can be resumed. A `no-handoff` outcome is repaired only if no handoff comment of any stage was created after the run started; if one was, someone else has moved the issue since, so record the outcome, repair nothing, and let the status be `elsewhere`;
- not alive, interactive or generic → set `endedAt` to now. An interactive run ended this way has no outcome; if its stage label was already claimed, the issue can show `elsewhere`, and there is no interactive-resume path yet. Planned: resume the same Claude session in a new detached tmux (`claude --resume <sessionId>`) and track it as a new run.

Then resume the loop for every issue with `tracked: true`.

### 7.6 WIP pre-check

Purpose: enforce the project's WIP columns at every start, so the app never starts a session that would add an issue to a full column. The session still does its own check; the owner's check gates automatic starts, and explicit Resume/Restart/Open when the board and limits are readable.

Applies when the pipeline has `wip` and the stage has `entersColumn`:

1. Read the limits: `gh api orgs/<org>/actions/variables/<limitsVariable> --jq .value` → JSON object column → number. Cache for 5 minutes.
2. Read the board (query in §8): for each item, the issue (`owner/name#number`, open or not) and its column.
3. If the issue is already in `entersColumn`: pass.
4. `count` = open issues in `entersColumn` + this tool's live runs whose stage has the same `entersColumn` and whose issue is not yet in that column.
5. Pass when the column has no limit or `count < limit`. Otherwise do not start; the issue shows `deferred` with the reason "`<column>` is at its limit (<count>/<limit>)", and the loop tries again at each poll.

If the limits or the board cannot be read, pass and show a warning (the session will check for itself). This fail-open behaviour is deliberate: availability over strictness. The warning names the missing scope and the `gh auth refresh` command; the live token needs `read:project` for the board and `admin:org` for the Actions variable.

An explicit **Resume run**, **Restart stage** or **Open stage** also checks WIP before spawning. A readable check that denies the start throws an actionable error naming the column and `count/limit`; the console shows it next to the action. An unreadable check warns and proceeds, like an automatic start. The issue is already in the column in the normal resume/restart case, which passes without adding to the count.

Starts are serialised: the orchestrator runs at most one "pre-check then spawn" at a time, across all issues.

### 7.7 Usage records and the budget

Every headless run records the `usage` and `modelUsage` of its last `result` line in `meta.json` (tokens and, when the provider reports it, cost). Token totals use the per-model breakdown when present, because it includes subagent work that the top-level usage can omit. Planner rounds append their terminal decision and usage to `workers/<name>/planner-ledger.jsonl`. Ended PM/interactive sessions are read from the last cumulative `cost-state` line in `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl` (honouring `CLAUDE_CONFIG_DIR`); a live session without that line is usage-pending. Session records are deduplicated by transcript path so a `--resume` does not count twice. Assistant-message usage is never summed.

`pricing.json` at the journal root holds the v2 provider book above, in USD per 1M tokens. When a model has rates, cost is computed from its four token classes; otherwise the record falls back to the provider-reported cost. Lookup tries the run's provider (profile) first, then the `*` provider; another named provider's rates are never used. Within a provider, exact model ids win over a normalized id with `[1m]` and a `:provider` suffix stripped. If the record time falls inside one of the provider's windows, the model's rate for that window is used; a model without one inherits its default. Stage records use their start time; planner rounds use their start time; a resumed PM/interactive transcript is priced at the earliest known start of that session, because its `cost-state` totals are cumulative. The dashboard's by-model rows carry the provider, so the same model under two providers stays split. The summary exposes `costBasis: priced | mixed | reported | none`, `costUsd` (primary) and `reportedCostUsd` (secondary). The console and `softdev usage` aggregate the records by UTC day, model, issue and stage; the dashboard renders full-width daily cost/token charts (two columns only above 1200 px), model/stage cost bars and exact tables in `<details>`. `softdev usage --backfill` reads older runs' `stream.jsonl` once and adds missing usage to their `meta.json`; it never changes an already-recorded value. Planner rounds and PM sessions recorded before this feature are not backfilled.

`budget.json` may set `dailyUsd`, `monthlyUsd`, `dailyTokens` and/or `monthlyTokens`. Planner rounds and PM/interactive session usage count toward the same recorded spend. Immediately before an automatic start, the owner compares the recorded spend for the UTC day/month with those ceilings. At or above a ceiling it does not start the stage: the issue shows `deferred` with the reached limit as its reason, and the reason is published in `owner-view.json`. A session already running is never killed; it finishes and its usage is recorded. The budget is cached for at most 15 seconds and invalidated when a run ends. Manual Resume/Restart bypasses the budget, because they are explicit person actions.

A headless session whose result matches the provider's usage limit is classified `failed`. The owner checks for another usable account. If none can take the work, it remembers the exhausted profile and model in `provider-quota.json`. New stages use the configured fallback until a single new stage on the original model confirms recovery after the reported reset. If there is no reported reset, the owner allows a probe after 20 minutes. The audit and console inbox record the outage and recovery once each. A provider that rejects the login (401/403, a subscription that ended, "please run /login") with no other account that works is handled the same way, for every model of that profile: it is remembered as out (`kind: "auth"`, keyed by profile alone), new stages and the in-progress stage use the fallback, one stage tries the provider again each hour, and the inbox names the provider once. A live generic session that hits it starts again on the fallback with its first prompt (`session.fallback`). A live interactive stage session that hits it, or a usage limit whose remembered outage lasts more than 20 minutes, is stopped (files untouched) and marked `fallbackFor` on its run; the stage becomes a quota continuation (**continuing on** the fallback, then `continueOnFallback`; a fresh start is told the earlier work is kept and to read the state first). Label, holder and claim are kept.

With automatic recovery and a fallback available, the in-progress stage shows **continuing on** the fallback and takes the worker's next slot. Otherwise the owner records `issue.usage-limit` and sets a usage-limit pause unless the issue is already paused. A successful automatic fallback or retry clears a usage-limit pause under the issue lock. A manual pause survives automatic recovery and holds the next stage at handoff. `Continue` clears either pause.

### 7.8 Notifications

When a tracked issue's derived status changes into `human-review`, `blocked`, `interrupted`, `paused` or `invalid`, the owner appends one notification to `notifications.jsonl`. A reached budget appends a `budget` notification once per ceiling per UTC day. The owner never notifies on its first observation after startup, so a restart does not replay the inbox. Notification records stay local and are always available in the console; when `notifications.json` has `enabled: true` and a Slack webhook, the same text is POSTed as `{text}` to the webhook. A failed send is audited and never affects the pipeline. Per-event switches can suppress individual external sends.

The console's Notifications view shows the newest 100 as day-grouped cards with a severity accent, a kind icon and compact icon actions (open in SoftDevry, open on GitHub, toggle read/unread, delete), plus mark-all-read and delete-read. Unread cards have an accent-tinted background, an `Unread` pill, an accent dot and a stronger title; read cards are subdued with a `Read` pill. The per-item icon marks an unread item read and a read item unread (`POST /api/notifications/read` and `/api/notifications/unread`). Its own settings panel edits the webhook and switches and can send a test. The test is also saved in the inbox. The inbox is separate from the factory Configuration page. `softdev notifications [--all] [--json]` prints unread items from a terminal.

## 8. GitHub access

Only through the `gh` CLI (`ghPath`), which the user has already logged in. The complete list of calls the tool makes:

| Purpose | Call |
|---|---|
| Repository identity | `gh repo view --json nameWithOwner` (cwd = repo path) |
| Snapshot | `gh issue view <n> -R <owner/name> --json number,title,state,url,labels,comments` |
| Issues to offer when starting | `gh issue list -R <owner/name> --state open --limit 200 --json number,title,labels` |
| PR readiness (console) | `gh pr list -R <owner/name> --state all --limit 30 --json number,title,url,state,isDraft,mergeable,mergeStateStatus,reviewDecision,baseRefName,headRefName,updatedAt,mergedAt,statusCheckRollup,body,closingIssuesReferences` |
| Linked PRs / PR detail | `gh api graphql … closedByPullRequestsReferences` and `gh pr view <n> -R <owner/name> --json …` (advisor path) |
| Repair: comment | `gh issue comment <n> -R <owner/name> --body-file -` (body on stdin) |
| Repair: label | `gh issue edit <n> -R <owner/name> --add-label <label>` |
| WIP limits | `gh api orgs/<org>/actions/variables/<var> --jq .value` |
| WIP board | `gh api graphql --paginate -f query=<Q> -f org=<org> -F project=<n> -f field=<statusField>` |

`<Q>`:

```graphql
query($org: String!, $project: Int!, $field: String!, $endCursor: String) {
  organization(login: $org) { projectV2(number: $project) { items(first: 100, after: $endCursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      content { ... on Issue { number state repository { nameWithOwner } } }
      status: fieldValueByName(name: $field) { ... on ProjectV2ItemFieldSingleSelectValue { name } }
    } } } } }
```

## 9. App surfaces

There is one runtime owner, `softdev serve`, and two clients: the `softdev` CLI and the local
console/PWA. The owner runs the stages, detached tmux sessions and the request channel. The console
is the three-pane factory workspace described in §10.2; it reads the journal and `factory.json`,
sends control requests, and starts/stops workers and PM sessions. The CLI is the same control plane
for a terminal or an agent. No VS Code extension is shipped or required.

## 10. Agent access: the `softdev` command

An agent (or a person in a terminal) drives softdev-manager with `softdev`. The CLI and the owner use the same core. Install the launcher on `PATH` (the repository build or the installed app) and point agents at it.

**One process runs the stages** (the "owner"): `softdev serve`. It records itself in `<journal>/owner.json` (`{pid, kind, startedAt}`). Every other `softdev` invocation only reads (journal, `gh`) or asks the owner to act.

**Requests.** An action is a file `<journal>/requests/<id>.json` (`{id, action, ref?, overrides?, autonomous?, generic?}`); the owner picks requests up twice a second, acts, and writes `<id>.result.json` (`{id, ok, message}`), which the command prints. With no live owner the command fails at once with "softdev-manager is not running".

| Command | Does |
|---|---|
| `repos`, `profiles`, `issues <repo>`, `list` | What can be started and what is known. `list` also says whether an owner is running. |
| `show <ref>` | Status, stage settings, history of runs, the last run's error or refused commands. Exit code 0 finished, 2 needs a person, 3 an interactive stage waits, 4 still working. |
| `wait <ref> [--timeout SEC]` | Returns when the exit code would no longer be 4 (default timeout 1800 s), printing `show`. |
| `transcript <ref> [runId] [--tail N]` | The rendered transcript (§9.4) of a headless run, default the newest. |
| `usage [--json]` | Recorded tokens and cost for today, this month and all time, with day/model/stage buckets and the `budget.json` status. |
| `notifications [--all] [--json]` | Unread human-action and budget notifications; `--all` includes read ones. |
| `start <ref> --all P,M[,E] [--stage "Name=P,M[,E]"]…` | Saves the stage settings and tracks the issue. Refused unless every stage ends up with a profile and a model. |
| `settings <ref> …` | Saves the stage settings only. |
| `open <ref>` | Starts the waiting interactive stage in detached tmux (§7.3), with Remote Control when eligible. |
| `generic [name] [--cwd PATH] [--profile P]` | Starts a generic session through the current owner (§7.3), with Remote Control when eligible. |
| `stop`, `resume`, `restart`, `continue`, `untrack <ref>` | As the UI commands of §9.2. |
| `serve` | Becomes the owner in the foreground. Headless runs and detached interactive/generic sessions continue without an editor. |
| `worker list [--json]` | Every worker with its project, status, active and parked assignments, last assignment, warning or error. |
| `worker start <name>` | Starts the configured project worker as a separate controller process. Requires a live owner. |
| `worker status <name> [--json]` | Shows the worker's status, active and parked assignments, last completed assignment, and any error or warning. |
| `worker events <name> [--tail N] [--json]` | The append-only audit trail of planner, worker and user actions. |
| `worker pause <name>` | Stops selecting new work; active stage sessions keep running. |
| `worker stop <name>` | Stops the controller; active stage sessions keep running. |
| `worker run <name>` | Internal foreground form used by `worker start`. |
| `console [--host H] [--port N] [--open]` | Serves the authenticated local factory console (default `127.0.0.1:4319`); `--open` opens it in the browser. |
| `service [install\|status\|uninstall]` | Installs systemd **user** units for the owner and console with `Restart=always`, enables them and `loginctl enable-linger`; `status` prints their active/enabled state and linger; `uninstall` disables and removes them. The worker controller is deliberately not managed. |
| `status`, `runs`, `run` | The earlier development commands; `run` must not be used while an owner is running. |

Read commands take `--json`. `<ref>` is `<owner>/<name>#<n>`, or `<name>#<n>` when exactly one configured repo has that name.

### 10.1 Project worker (implemented subset)

This is the first vertical slice of the §11 vision. A worker is configured at `<config dir>/workers/<name>.json`, either by hand or with the console's **Settings** form:

```json
{
  "version": 1,
  "role": "issues",
  "projectId": "acme",
  "teamId": "development",
  "project": "Acme",
  "repos": ["api", "widgets", "client"],
  "profile": "ollama",
  "model": "deepseek-v4.1-flash:cloud[1m]",
  "effort": "medium",
  "pollSeconds": 30,
  "maxActive": 1,
  "activeHours": { "from": "09:00", "to": "19:00", "timezone": "Europe/London", "days": [1, 2, 3, 4, 5] },
  "stages": { "Final review": { "profile": "claude", "model": "claude-opus-5-5" } }
}
```

- `repos` names configured repositories. `profile`, `model` and optional `effort` are the default settings for every stage; `stages.<name>` may override any stage setting. `planner` may override the same three fields for the planner only.
- A project groups one GitHub owner/organisation, a repository catalog and teams. `projectId` and `teamId` are stable ids; `project` remains the display name for older configs. The factory is `<journal>/factory.json` and is managed by `softdev project ...`, `softdev team ...`, the console dialogs and the PM session. When a config has no ids, softdev derives a project/team from `project`, `role` and its repositories; short repository names join a full `owner/name` catalog entry when one exists, and projects that describe the same owner are merged. The worker's repositories remain a subset of the project catalog.
- In the console, **Project / GitHub owner** is the GitHub account or organization that owns the work, and only repositories **configured in the user config** (local checkout + pipeline) are selectable. GitHub repos without a local configuration are shown as not configured; saving is refused until they are removed or added to the user config. Saving writes the owner as `project` and repositories as `owner/name` (short names remain valid and are migrated on save). Provider/model/effort come from the local profiles; the model is a select of that profile's configured models.
- softdev stores no GitHub token. The community authentication model is the user's existing `gh auth login` (`repo`, `read:org`, `read:project` and `admin:org`; the last two are for the WIP board and the org `WIP_LIMITS` variable). When `gh` is missing or unauthenticated, the console shows the setup message and keeps the saved repository list editable.
- `role` is `issues`; workers no longer take advisor/sprint roles. `softdev worker clone <source> <name>` copies a config and creates a stopped state for a second developer.
- `planner` optionally sets the planner's `profile`/`model`/`effort` independently of the stage defaults. The worker **Settings** dialog edits these three fields; provider/model options come from the local profiles, a field left on **Same as worker / Worker default** inherits the corresponding worker setting, and a distinct planner provider requires a model. Planner changes affect issue selection only, never stage sessions. `repos` is the worker's scan scope: a subset of the project catalog, chosen in **Settings → Scope**; the console no longer rewrites it to every project repository. `scope` (a rule builder in the same dialog) is a deterministic pre-planner filter: a list of `{kind, values}` rules, all of which must match, where a rule matches when the issue has any of its values. Kinds are `label`, `type` (GitHub issue type) and `parent` (values are `owner/repo#n`; matches every sub-issue under that issue at any depth and in any repository, read through GitHub sub-issues and cached for a minute); a milestone kind is one entry in `src/core/scope.ts`. An issue outside the scope is excluded as `label` (the historical id) with `detail` such as `requires issue type Sprint 47`, and appears as *outside the scope* in the Selection panel. The older `requiredLabels` still applies and is shown as one label rule each. This is how a worker is pinned to a sprint, whether the project expresses it as a label or an issue type; it is not an LLM instruction. The dialog fills the pickers from `/api/worker-scope-options` and previews the effect through `/api/worker-scope-preview`. `maxActive` (default `1`) counts **working** assignments: issues the worker can actually move. `blocked`/`waiting:*`, **paused**, interrupted and invalid assignments stay active, claimed and visible, but they do not reserve a slot, so two issues waiting on a person cannot idle the worker. The worker may therefore hold more assignments than `maxActive`; it selects while working assignments are below `maxActive` and live sessions are below `maxWorking`. When a passive issue returns, it is already an assignment: the owner starts it directly, or publishes `queued` when the live-session cap is full. `maxWorking` (default: `maxActive`) is how many issues of that worker may have a live Claude session at once. It is both the worker's selection throttle and a hard owner-side cap: when a tracked worker issue would start while `maxWorking` sessions are live, the owner publishes `queued` with the worker and the `running/max` count and starts nothing (an automatic transient retry is queued too; explicit Resume/Restart/Open are user actions and are not blocked). The queue is derived, so the next poll after a session ends starts the stage automatically. A final human-review issue does not count: it completes the assignment and frees the slot and its session. A manual (not worker-owned) issue is never queued. A worker with `maxActive: 1` and one blocked issue is therefore still available for another issue. Audit transitions are `issue.queued` and `issue.queue-released`. The console shows all active assignments and readable worker activity.
- The Configuration page edits a worker’s stage defaults, `maxActive`, `maxWorking` and planner prompt, and shows each configured repository pipeline and prompt path; the worker **Settings** dialog edits provider/model/effort, stage defaults, planner provider/model/effort, poll, slots, hours, repository scope and required labels. The console can create a worker from a creation form (`GET /api/worker-defaults`, `POST /api/workers/create`), edit lifetime settings, and delete one (`POST /api/workers/<name>/delete`). Delete stops the worker, archives its state/logs/reports under `<journal>/workers/archive/<name>-<timestamp>`, removes its config, and audits it. Workers are created inside a team; the project and team are implicit, and the repository scope is selected from the project catalog. A team delete removes its workers.
- Several workers may share a project and role. Before asking the owner to start an issue, a worker claims it in `<journal>/claims/<owner>/<repo>/<number>.json`. Claims have a 10-minute lease, are renewed on each tick, and are released on completion or worker stop; a crashed worker's claim expires. Candidate filtering excludes issues claimed by another worker. Each worker still has one active assignment.
- The file and console edits go through the same validation: version, role, non-empty project/profile/model, known effort, positive poll interval, positive-integer `maxActive` and `maxWorking`, `requiredLabels` as non-empty label strings (deduped), `scope` rules with a known kind and non-empty values, working hours with `HH:MM` bounds in a valid IANA time zone and days `0`–`6` (Sunday–Saturday), and per-stage profile/model/effort overrides. Unknown keys are rejected.
- `prompts.planner` optionally replaces the built-in planner prompt; candidates and the JSON return contract are appended. Stage prompts live in the repository `.softdev/pipeline.json` and are shown read-only on the Configuration page. `activeHours` gates **new issue selection only**. Outside the window the worker keeps housekeeping parked/active assignments, records `waiting: "outside working hours (…)"` in its state, and retries on the next poll. Running stage sessions are never stopped by the schedule. When `to` is earlier than `from` the window runs overnight; `days` names the day the window starts, so `22:00–07:00` on Monday covers Tuesday before 07:00. `from` and `to` must differ.
- The controller reloads the config on every cycle, so saved edits (including `pollSeconds`) apply without restarting the worker. An invalid edit sets status `error` and is retried until fixed.
- The worker is a **separate controller process**, never an owner. It reads GitHub and the journal directly and sends stage actions to the live owner through the request channel.
- On each poll it considers open issues in the configured repositories that have exactly one stage label, are untracked, carry neither a waiting label nor the done label, are not parked or known-blocked, and have no unresolved native GitHub `blocked by` issue. Each scan writes `workers/<name>/selection.json` with every open issue, the candidates and each exclusion's reason (parked, github-blocked, dependency-blocked, tracked, claimed, waiting label, done label, no stage label, more than one stage label), so the console can prove why an issue was or was not considered. The native check is a per-issue GraphQL `blockedBy` query with a short cache, a 30-second `gh` timeout and a one-failure circuit breaker for the rest of that tick; a closed blocker or a merged closing PR resolves it, and a failed/truncated query excludes the candidate safely instead of handing it to the planner.
- The planner's choice is re-checked fresh immediately before the claim and start. A newly opened native blocker records the decision as `blocked` with `githubBlockers` and audits `planner.github-blocked`; it is never written into the planner-declared `state.blocked` map (that map has a manual **Unblock** lifecycle).
- An AI planner session (`-p`, `--permission-mode plan`, no prompts) receives the candidates. It may read GitHub, repository documents, Notion and any linked context available to it, then returns only `{"issue","reason","dependencies"}`. Softdev accepts a bare object, a fenced JSON block, or prose followed by an object, so a short rationale before the JSON does not fail the selection. Softdev does not inject a memory file; Claude Code and the repositories are the context. Each round writes `workers/<name>/planner-decision.json` as `running` before the spawn, then records the resolved profile/model/effort, prompt source and prompt, choice, reason, dependencies, usage/cost, duration and final result (or the failure). The full stream remains `planner-last.jsonl`. Planner rounds have a 5-minute timeout; at most three rounds are attempted per tick. A decline (`issue: null`) also sets `state.plannerCooldownUntil` five minutes ahead and the console shows the next look time; completing an assignment, an automatic or manual unblock, or starting/resuming the worker clears it. A declined planner is not asked again before then, but housekeeping, assignment monitoring and dependency checks continue.
- Softdev validates the choice against the candidate set and validates every dependency ref (a string, in a configured repository, not the issue itself). Every dependency is checked with GitHub's `closedByPullRequestsReferences`; at least one pull request that closed it must be merged, and the per-dependency result is stored in `state.json.blockedChecks`. A choice with unfinished dependencies is recorded in `state.json.blocked` and the decision as `blocked`, not started, and is retried only after a later poll sees a merged prerequisite. An automatically unblocked issue audits `planner.dependency-unblocked`; `POST /api/workers/<name>/unblock` removes a block manually and audits `planner.unblocked` as the user.
- A selected issue is tracked as autonomous. The owner also re-adopts every worker's `state.active` assignments after a restart, so an owner restart does not turn a worker-owned Prepare into **needs you**. Its interactive-labelled stages, including Prepare, run headless with an autonomy instruction: make routine technical/product decisions from authoritative context, record consequential assumptions, and hand off as waiting when a genuine strategic or irreversible decision is missing.
- At `ready-for-review` or `closed`, the worker clears the active assignment, records `lastAssignment` in state and audits `assignment.completed`, then selects the next independent issue without waiting for the human merge. Softdev writes no assignment/memory Markdown; the journal and audit are the record.
- `blocked`, `interrupted`, `paused` and `invalid` assignments are parked. The issue stays tracked so the owner continues it when the person acts; the worker may select unrelated eligible work. `parkedReasons` keeps the reason per assignment, and the console uses it to explain when every assignment slot is waiting for a person.
- Worker state is `<journal>/workers/<name>/state.json`; the eligibility scan is `selection.json`; the last planner round is `planner-decision.json`; terminal planner spend is appended to `planner-ledger.jsonl`; planner output is `planner-last.jsonl`; controller output is `worker.log`. State updates are serialized by a file lock so a console action (rename, toggle, unblock) cannot be lost to a worker tick.
- A temporary owner outage, a GitHub failure, a claim/state lock timeout and a planner failure (spawn, timeout, non-zero exit, invalid JSON or invalid result) are warnings, not terminal errors: the worker remains `running` and retries on the next poll, with the reason in `warning` and the audit log. An unknown planner profile or invalid worker configuration still sets status `error` until `worker start` resumes it.
- Implemented limits: `maxActive` is configurable per worker and multiple workers coordinate by claims; working hours support same-day and overnight windows; the project/role lifecycle wizard and reviewed onboarding are still pending; no per-project routines. Notion access is a PM-session prompt/tool concern, not a worker role. PM full auto is opt-in.

### 10.2 Audit trail and local factory console

Every planner choice, dependency rejection, assignment transition, worker lifecycle change, warning and error appends one JSON object to `<journal>/events.jsonl`:

```
{ at, actor: "worker"|"planner"|"user"|"owner", type, worker?, issue?, stage?, runId?, message?, data? }
```

The file is append-only. Run metadata, `stream.jsonl`, `stderr.log`, `planner-last.jsonl`, assignment summaries and worker state remain the detailed evidence; the event log is the auditable index over them. Sensitive environment values are never written.

The owner runs housekeeping at startup and hourly. A `logs/*.log` file over 5 MiB is copied to `<name>.1`, older archives shift, and the live file is truncated in place (writers hold append-mode descriptors), keeping three archives. An `events.jsonl` over 64 MiB is renamed to `events-<UTC>.jsonl`; `readAudit` merges archives and the live file in time order, and a tail reads the live file first and only the archives it needs. Rotation therefore never drops audit history, and a large journal does not make every console refresh re-read it all.

`softdev console` serves a local, mobile-friendly three-pane factory workspace over the journal:

- **Left pane:** projects (with `live` when a run is active), Dashboard, Notifications, Configuration, Settings and Archive, each with an icon. The Windows launcher opens Chrome maximized. Each project row has a **⋮** menu (Project settings / Remove project) inside the same bordered row. The **«** button collapses the pane on desktop and **» Projects** restores it. Dashboard, Notifications, Configuration, Settings and Archive hide the project hierarchy and its splitter; choosing a project restores it. Switching a project filters the hierarchy and clears the workspace selection; the choice is remembered in the browser.
- **Middle pane:** the project manager sessions, teams and their workers, and the project's active work. PM sessions are grouped by name so a resumed session stays one row; the three-dot menu is inside the session card. The card shows the mode captured at session creation (`Full auto` for `bypassPermissions`, otherwise `Normal`); completed sessions are shaded, dashed and labelled `Completed`. Live session groups sort first and every group is rendered; the list scrolls within a capped height so teams and active work stay visible, and a newly triggered group cannot push a live session out of view. A PM filter row searches the session issue/repo text, filters by repository and by **all/live/ended**; an issue filter row filters by label, **auto on/off**, **tracked/untracked**, and repository. Both persist in `localStorage` (`softdev-pm-filter`, `softdev-issue-filter`) and report `shown of total` when active. **New PM/advisor session** asks for a name and provider only and opens with no prompt; a Normal/Full auto mode switch sits above the list (the project manager has no auto-start). A worker row is its display name (click the text to change the display name inline), an on/off picking toggle and a three-dot menu (settings, log, delete); clicking the row opens the worker page and expands one compact row per assigned issue with its GitHub state. Teams come from `factory.json`; **New team** opens a validated dialog and project settings live in the project **⋮** menu.
- **Right pane:** with nothing selected it is an empty state, not an automatically chosen issue. Selecting an issue shows its actual run sequence with per-run live/done/failed/active markers, its session list, and an embedded terminal for a live tmux session. Repeats are preserved, so `Test → Test review → Test → Test review` is four chips, not two; a failed run remains visible as `✗ Test review · failed`. Typed pipelines append their not-yet-run configured stages after the last run. A stage that needs a person shows `· needs human`; an interactive waiting stage shows `· needs you`. The terminal is polled from `tmux capture-pane` and input goes through `tmux send-keys`; PM sessions use the same panel. Dashboard, Notifications, Configuration and Archive replace the workspace when selected.
- **Worker page:** pressing a worker row opens a lifetime view in the right pane: display name (inline rename), status, project/team, provider/model/effort, the **resolved** planner (profile/model/effort and custom/default prompt), working slots and hours, waiting/error, the active issues (each with a GitHub link), lifetime counts (active, parked, completed, selections, alerts), and a filterable trail of the worker's audit events (selections, assignments, lifecycle, alerts) grouped by day. Open assignments are shown separately from closed ones; a closed assignment stays visible under **Closed assignments · N (cleared on the next worker tick)** until housekeeping removes it. A `running` state whose pid is dead is displayed as `stopped`, not as an error. The slot card is labelled **Slots (max)** and shows the configured limits. A **Selection** panel explains the last round: a why-idle banner (error/paused/stopped, outside hours, working or assignment slots in use and how many assignments wait for a person, no open issue, no eligible issue with a reason breakdown, planner running, declined or failed), the eligible candidates, exclusions grouped by reason with details (including native `github-blocked` issues and their blocker refs), blocked planner dependencies with per-dependency merged state and a confirmed **Unblock** button, and collapsible planner prompt/result with model, duration and cost. `<details>` open state survives the 3-second refresh. Counts cover every audit event; the trail is a balanced recent slice (last 100 selections, 100 assignments, 60 lifecycle, 140 alerts), so a warning storm cannot hide selections. Identical consecutive alerts are grouped as `Warning ×N` with their time range. The page has the picking toggle, Settings (display name, provider/model/effort, planner provider/model/effort, stage defaults, poll, slots and hours), the planner log and the raw actions log. `GET /api/worker?name=` serves the effective state, config, balanced events, all-event counts, `selection` and `plannerDecision`; `POST /api/workers/<name>/unblock` with `{issue}` removes a dependency block under the state lock and audits `planner.unblocked`.
- **Workers:** a minimal row with the display name, a picking on/off toggle and a three-dot menu (settings, log, delete). The id is stable and shown as **Worker ID** in Settings; changing the display name (inline or in Settings) never stops the controller or moves files. Press the row to open the worker page and expand one compact row per assigned issue (including human-review issues that freed their slot); press an issue to open it; press only the name text to change the display name inline. Off stops picking new issues but does not control assigned issues: each issue has its own toggle. Settings include per-stage defaults, `maxActive` and `maxWorking`.
- **Active issues:** cards with current state, stage flow and detail. Selecting one opens its sessions and controls. The Worker attribution names the issue-processing worker whose `state.active` lists the issue; with no such worker it says **Manual**. PM sessions are not attributed to issues. A tracked issue with no session yet is shown so an interactive stage can be opened. The workspace header shows **Continue** for a paused issue, **Resume run** and **Restart stage** for an interrupted one, and **Open <stage>** for an interactive stage; these are the same owner requests as the CLI actions. Switching auto off sets `issue.json.paused` at once; the owner publishes `paused: true` in `owner-view.json` even while the current run is still `running`, so the toggle stays off and the card says **pausing after this step**. Every action posts to `/api/issues/<action>`, disables the pressed button while the owner request is in flight, and shows the result or error inline in the header prefixed with the issue key; selecting another issue/session clears it. **Resume run**/**Restart stage** are shown for an interrupted issue and for a paused issue whose newest non-generic run is `failed`, `stopped` or `interrupted`, so a pause no longer hides a resumable run.
- **Start issue** reproduces the CLI start flow: `GET /api/repos` lists configured repositories, `GET /api/issues?repo=` lists open issues, `POST /api/issues/start` starts with per-stage overrides, and `POST /api/issues/open` opens a waiting interactive stage in detached tmux. Stage settings in the start form use the same profile/model/effort rows and validation as issue settings.
- **Embedded terminal:** a live run started under `serve`/tmux has a real terminal in the workspace. The app loads xterm.js, opens `GET /api/terminal/stream?runId=` (plus `issue=` for an issue run) as a binary stream from `script` + `tmux attach`, and sends raw xterm keystrokes to `POST /api/terminal/input`. The terminal fills its pane, supports keyboard/mouse, and is not a shell. The older `GET /api/terminal` capture-pane endpoint remains for diagnostics. Per-issue controls are one **on/off toggle**, **Force stop**, **Track/Untrack** and **Settings**. On resumes/continues according to the current stage label; off lets the current step finish and starts no next stage; Force stop ends the run now; Track/Untrack adds or removes tracking; Settings edits stage provider/model/effort. Issue cards show a GitHub issue-type pill (Feature/Task/Bug) when available. Restart remains an agent/CLI command but is not shown in the console. The three pane widths are draggable and remembered in the browser; the Refresh button is removed because the view polls automatically.
- **Ended sessions:** selecting an ended session in the terminal pane renders its transcript instead of a note. `GET /api/transcript?runId=` (with an optional `issue=`) serves a headless issue run's `stream.jsonl`, and for PM/generic or interactive runs falls back to the rendered Claude session transcript (`projects/<encoded-cwd>/<sessionId>.jsonl`, honouring `CLAUDE_CONFIG_DIR`), capped to the last 8 MiB. The **Log** action on a session row uses the same endpoint, so a completed PM session is readable from either place. User turns are prefixed **You:**; tool calls are one line and tool results are cut to 200 lines (the console shows the first 8 and expands the rest on click).
- **Settings:** machine-level concerns — GitHub/Claude/MCP/Slack connection status, provider profiles and the usage budget. **Configuration** contains only factory behaviour: PM defaults, workers, prompts and repository pipelines. **Notifications** contains the inbox and Slack delivery settings.
- **MCP health and reconnect:** `GET /api/mcp` runs `claude mcp list` (30-second timeout, 60-second cache; `?refresh=1` bypasses the cache) and returns each server's name, target, transport and state (`connected`, `degraded` when the server answered but its tool list timed out, `failed`, `needs-auth`, `pending`, `disabled`, `unknown`) plus any CLI warning. Settings → Connections lists them with **Check now** and **Reconnect idle sessions**. `POST /api/mcp/reconnect` accepts `{all:true}` for every live generic session or `{runIds:[...]}`; the owner restarts a session with `claude --resume <sessionId>`, which keeps the conversation and reconnects every MCP server in a fresh process. A live session is refused when its transcript was active in the last two minutes unless `force:true` is sent, because restarting active work would interrupt it. Audit: `mcp.session-reconnected`, `mcp.reconnect-requested`. A server that needs authentication still requires `claude mcp login <name>`.
- **Usage and pricing:** `GET /api/state.usage` returns the summary plus `costBasis`, `reportedCostUsd`, per-stage planner/PM buckets and a `charts` object (`dailyCost`, `dailyTokens`, `byModel`, `byStage`, each an inline SVG string). `GET /api/pricing` returns `{ book }` (v2); `POST /api/pricing` accepts `{ providers }` (or the legacy `{ models }` payload), validates every provider, window and rate, rewrites `pricing.json` atomically and audits `pricing.updated`.
- **Delivery metrics:** `GET /api/metrics?days=7|14|30|90&repo=` scans the journal and returns `sessions` (per day, per repo, live), `completions` (per day; an issue counts once when the owner view says `human-review`/`closed` or its cached state is `CLOSED`, dated by its latest run end), `cycle` and overall/stage duration mean and median (handed-off runs only), outcome counts with a failure rate (`failed`, `interrupted`, `declined`, `stopped`, `no-handoff`), queue wait paired from `issue.queued`/`issue.queue-released`, handoff lag from `RunMeta.handoffAt` (the owner persists the first time it observes a handoff label while the process is alive), and per-repo aggregates. It includes four SVG charts (`throughput` line, `stageDurations` and `repoThroughput` bars, `quality` outcomes) and is cached for 30 s per filter. The Dashboard adds KPI tiles (completed in range, median cycle/stage, failure rate, queue wait, handoff lag), a 7/14/30/90-day and repository selector persisted in `localStorage`, labelled axes with gridlines, the validated categorical palette, a legend for multi-series charts, and hover tooltips on every mark via `data-tip`.
- **Pull requests and Follow-ups:** `GET /api/pulls` reads one `gh pr list` per repository with journal issues, caches it for 60 s, and maps PRs to issues through `closingIssuesReferences`, then closing keywords or an issue-number branch prefix. It is separate from `/api/state`, so the 3 s state poll never runs `gh`. Each linked PR is classified as ready, checks failing/pending, changes requested, review required, draft, conflict, behind, blocked, no-checks, follow-ups missing/open, merged or closed. The PR body's exact `## Follow-ups` heading is parsed like the repository gate: the section ends at the next heading, `None.` passes, and every unticked `- [ ]` blocks. Issue cards show a readiness pill, PR link and Follow-ups count; the workspace header adds a badge, GitHub link and Follow-ups dialog; Dashboard adds **PRs ready** and **Follow-ups open**. This is read-only: no merge, checkbox edit or follow-up issue creation.
- **External links:** GitHub and other `http(s)` links are opened through `POST /api/open-url`, which uses the machine's default browser (Firefox on the user's desktop), not the Chrome app window. Only `http`/`https` URLs are accepted.
- **Factory model:** `GET /api/state` includes `factory` (projects, repository catalog, teams), `pmSessions` and per-worker `projectId`/`teamId`. `GET /api/factory` reads it; `POST /api/factory/project` and `POST /api/factory/team` create, edit or delete with the same validation as the CLI; `POST /api/factory/pm` starts a PM generic session in the project working directory (`rootPath`, default common parent of its local repositories). A project or team that still has workers cannot be deleted.
- The issue settings editor shows every stage's effective profile, model and effort (issue override → stage default → profile/default profile). Saving writes the issue's overrides. It applies to stages that have not started; a live run keeps the settings it started with. Changes do not require pausing the worker.
- Worker settings use GitHub-backed pickers: `GET /api/github` returns the authenticated login and accessible owners through `gh api user` and `gh api user/orgs`; `GET /api/github/repos?owner=` lists that owner's repositories through `gh repo list`. The configured `ghPath` is used, no token is stored, and an unauthenticated result carries the `gh auth login` hint.
- Workers can be created, edited and deleted from the console. `GET /api/worker-defaults` supplies profiles/models/efforts for a new form; `POST /api/workers/create` takes `{name, config}`; `POST /api/workers/<name>/delete` stops the worker, archives its journal directory, removes its config and audits the deletion. The form exposes name, provider/model/effort, per-stage defaults, poll, `maxActive`, `maxWorking` and hours; project/team/repositories come from the team.
- Archive: closed issues and ended generic sessions, using GitHub state cached by the owner or a read command. A closed issue is shown as `closed`, not `human review`, even when it still carries the done label.
- Effective status: after every poll the owner publishes `<journal>/owner-view.json` with each issue's status, stage, colour and reason. The console uses that snapshot only when its pid matches the live owner; otherwise it falls back to cached GitHub labels. This is what shows a transient WIP deferral reason (for example `In review is at its limit (4/4)`), an issue paused by the user, `needs you` for a waiting interactive stage, and the difference between `ready`, `ready · owner stopped` and a stale run. The header shows when the status view was last published. When a live stage run's handoff label (another `stage:*` label or the pipeline's done label) is already present, the owner also publishes `handoff: { at, to }`; the card then reads **handed off** with the next stage and how long the session has been finishing, using the first time the owner saw the handoff. The next stage still starts only after the process exits.
- Live is determined by the recorded pid and session id, not merely by a missing `endedAt`. An unreconciled dead run is shown as stale rather than live.
- A live Claude session stopped by a provider usage limit shows **waiting on a limit**. If the owner cannot switch to another account, it records `session.waiting` and nudges the session after the reported reset plus 30 seconds. A Claude login with no readable reset waits 20 minutes.
- Colours distinguish live work, human review, waiting/interrupted failures, paused/queued/deferred/parked work, ready-but-owner-stopped work, and stale runs.
- Audit events: time, actor, action, issue/worker and detail.
- Owner status and recent activity.

The console binds to `127.0.0.1` by default. `--host` may expose it on a private network such as Tailscale. It uses a generated bearer token stored in `<journal>/console-token` (mode `0600`) and prints a URL whose fragment carries the token; every API request requires that token. The token is remembered in browser local storage. The page and API contain no arbitrary shell action. `Ctrl-C` stops only the console; workers, the owner and their runs keep running.

The page is installable as a PWA: `/manifest.webmanifest`, `/icon.svg`, `/console-192.png`, `/console-512.png` and `/sw.js` are public static assets, while all data and controls remain token-protected. The manifest declares 192 and 512 PNG icons and a standalone display. When the browser supports installation, the page shows an **Install app** button. If the token is missing or rejected, the page shows a token-entry form instead of only an error. `console --open` opens the default browser after binding, or reuses an already-running console on that host and port. The console process must be running for the installed app to work.

### 10.3 Shutdowns, outages and restarts

- Journal writes are whole-file or append-only. A shutdown can leave a run without `endedAt`, but cannot corrupt the tracked list or completed records.
- An OS shutdown kills the owner, the worker controller and every detached stage session. `softdev service install` writes systemd **user** units for the owner and console with `Restart=always` and enables linger, so both return after a crash and start when the WSL distro boots; `KillMode=process` leaves detached sessions alone on a unit restart, and `serve` adopts them again. The worker controller stays manual-start by design.
- After the owner starts again, reconciliation (§7.5) marks a dead headless run `interrupted` when it has no result line. The worker parks that interrupted assignment; `Resume` continues the same session, `Restart` starts a fresh one. The worker can select independent work meanwhile.
- A worker's status, parked reasons, blocked dependencies and per-dependency checks, active assignment reference, last eligibility scan and last planner decision survive restart. Its planner context does not: each planning invocation is fresh, and softdev keeps no memory file. A decision file left in `running` by a killed process is shown as an interrupted round once it is older than its timeout. A persisted `running` state whose pid is dead is reported as `stopped` (the controller is simply not running); a genuine `error` state with a live pid is kept.
- GitHub outages are transient: snapshots are retried at the next poll and the worker shows a warning while remaining `running`. Owner outages, claim/state lock timeouts, planner spawn/exit/timeout/invalid-result failures and a rejected start are also warnings with a next-poll retry. An unknown planner profile or invalid worker configuration is the remaining terminal `error` until `worker start` resumes it.
- Provider/API failures during a stage follow §7.4: a result error (`is_error`) is `failed`; a process that dies without a result is `interrupted`. A network/provider outage (`ETIMEDOUT`, `ECONNRESET`, DNS, fetch/socket errors, 502/503/504) is classified as `interrupted` and the owner retries the same session with `--resume` after 1, 5 and 15 minutes while the stage label still points at that stage. Usage-limit, authentication and ordinary task errors are not retried.
- `Pause` stops new worker selections and persists across owner/worker restarts. It never stops stage sessions or prevents tracked/parked issues from being resumed by the owner when their GitHub state changes.

### 10.4 Worker claims and PM sessions

Workers address issues. A worker has a role: `issues` (a **collaborator**) or `manager` (a **Team Manager**, §10.5); the old `advisor` role is legacy and is not
offered by the app. Several collaborators may share a project and team. Before asking the owner to
start an issue, a worker claims it in `<journal>/claims/<owner>/<repo>/<number>.json` with
`{issue, worker, role, project, claimedAt, expiresAt}`. The lease is 10 minutes, renewed on each
tick, and released on completion or stop; an expired claim can be taken over. The owner's
tracked/live state is the final guard against duplicate sessions.

Advice, triage, sprint planning, Notion-to-issues migration and project staffing are **PM/advisor
sessions**. A manual PM session asks for a name and a provider, then starts a normal interactive
Claude Code session in the project working directory with **no initial prompt**: the person writes the
prompt in the session, and model/effort can be changed there. Softdev writes no `PROJECT.md` or
memory files. The PM list has a **⋮** menu with **Resume session** (continues an ended Claude Code
session with `--resume`), **Mark completed** (closes a live tmux server, records `outcome: completed`
and keeps the transcript; Resume is hidden afterwards) and **Delete session** (removes the journal
entry; the transcript stays). Runs are grouped by session name, so a resumed session stays one row;
delete or complete applies to the whole group.

- **Normal mode / Full auto** is a PM-section switch. Manual and triggered sessions created while
  Full auto is on run with `--permission-mode bypassPermissions`, so they can act as the
  authenticated user with `gh` and the `softdev` CLI (comments, labels, issue creation, merges,
  Notion). They also receive an appended system prompt that forbids confirmation questions and
  have `AskUserQuestion` disabled, so a ready PR is merged (with the project merge convention), its
  branch deleted, the issue closed and its worktree removed without a further prompt. The prompt
  stops with a reported blocker when a tool, credential, or authoritative business/product/strategic
  decision is missing; it does not invent an answer. When its assigned step is a decision or a
  relabel that unblocks a stage, it reports and finishes; it does not run `softdev wait` or keep
  waiting for the stage/pipeline, which continue independently. Normal sessions keep the default
  permission prompts and advise. The mode is read when a session is created; an existing session
  keeps it, and a resumed session keeps the stored mode. The PM card shows the mode; the default auto
  trigger prompt authorizes the same irreversible steps.
- **Team Manager auto-start (replaces the old factory-wide PM auto-start, which is gone):** when a team's
  manager is on, the owner starts a full-auto session (the manager's provider/model/effort, session
  `team` recorded) for an issue **held by one of that team's collaborators** that is **tracked, auto-on**, once
  per **transition** into `human-review`, or into a waiting label listed in the pipeline's
  `labels.pmWaiting`. Unlisted waits, and untracked/auto-off issues, only produce the notification/Slack
  message; they are never delegated to a PM. The trigger record in `<journal>/pm-triggers.json`
  stores the status, waiting label and stage; it is cleared when the issue returns to work, so a new
  decision at a later stage triggers again. A live PM is skipped only when it has the **same**
  trigger name (`PM · repo#n · <stage> · <waiting|status>`), not merely the same issue. It audits
  `pm.auto-started` and uses the configured trigger prompt for the mode. A triggered run carries
  that trigger state in its metadata; when the issue leaves the status/waiting/stage, or a newer PM
  supersedes it, the owner marks the run `completed` and audits `pm.auto-completed`. Ended runs are
  completed immediately; live interactive PMs are closed after five quiet minutes without transcript
  activity, or **one quiet minute when the issue is already closed**, so a merge or tool still in
  flight is not interrupted. Manual PMs and triggered PMs whose
  issue is still in the same state stay open for **Mark completed**. Prompts live in
  the team's settings (`factory.json` team `settings.manager.prompts.humanReview` / `needsHuman`; the built-in full-auto text when empty), are editable on Configuration → the team's Team Manager, and support `{issue}`, `{title}`,
  `{status}`, `{stage}`, `{reason}`, `{waiting}` and `{url}`. The full-auto prompt also tells the PM
  to run `softdev continue {issue}` after relabelling an issue so any local pause is cleared.
- PM runs are generic sessions with `project` metadata, shown in the project hierarchy and attached
  to the same xterm terminal.

### 10.5 Teams, Team Managers and collaborators

A project has teams (`factory.json`). A team has **one Team Manager** (worker role `manager`, mandatory:
created with the team from the project's repositories and the default provider/model, or on owner start
for older teams; it cannot be deleted without its team) and **collaborators** (role `issues`, one issue
each: `maxActive`/`maxWorking` 1, from preparation to final review, one worktree per issue).

- **Selection.** The manager runs the planner (scope, labels, working hours, dependency blocks,
  cooldown) and hands each pick to a **free** collaborator: running, no active/parked/requested issue,
  covering the repository. It claims the issue for that collaborator, adds it to the collaborator's
  `requested` (hand assignment), audits `assignment.handed`, and its status reads `no collaborator is running` or `every
  running collaborator has an issue` when it cannot. A collaborator whose team has a manager takes only
  what it is handed (plus hand assignments); a team without one works as before.
- **Migration** (`softdev serve`, once): each running or paused `issues` worker of a team without a
  manager becomes the first collaborator (one slot, selection settings kept as a fallback); a
  `<name>-manager` worker takes its selection settings; `<name>-2..N` collaborators are cloned for its other slots and
  started or paused like the source. Stopped or never-run workers stay standalone. `ensureTeamManagers` then gives every team a manager.
- **Manager sessions.** `+ Session` on the manager row (`POST /api/factory/pm` with `team`) starts a
  full-auto session with the manager's provider/model and an introduction naming the team, its
  collaborators and repositories. Sessions carry `team` and are listed under the manager, not in the project manager list.
- **Team settings** (`factory.json` team `settings`, edited in Configuration; `GET/POST /api/factory/team-settings`):
  `manager.prompts` (humanReview, needsHuman), `manager.mcp/disablePlugins` (its sessions);
  `memberPrompt` (+ `memberPromptTo` worker ids; absent = all) added at the start of every stage prompt of the
  team's collaborators; `mcp`/`disablePlugins` (+ `launchTo`) replacing the pipeline's launch scope for
  those sessions. They are read when each stage session starts (`teamLaunchFor`), by the team of the
  collaborator holding the issue. The manager's selection prompt, provider, model and effort are its worker config.
- **Project manager** sessions are manual only. A project's own PM provider/model/effort/loads are
  `project.pm`, over the factory-wide `pm.json`.
- **Console.** The Work / Issues zone is gone: each team (collapsible by clicking its header, with a
  settings gear) shows its manager and one card per collaborator with its issue; tracked issues no collaborator
  holds appear under "Not on a collaborator". Configuration is a tree per project (Overview, Project
  manager, each team's Team Manager and Collaborators) plus Pipelines.
- **Not implemented:** a pipeline file per team (the owner derives an issue's state from one pipeline per repository).

## 11. Softdev-agent vision (planned)

Softdev-agent evolves the existing system into an autonomous, project-specific software worker. It reuses the softdev-manager core, journal, GitHub snapshot model, stage runner and request channel; it is not a big-bang rewrite. The app is the client of the standalone worker runtime. §10.1 specifies the subset already implemented; the rest of this section is the target design.

The explicit-only and no-board-scanning rules in §2 and §12 apply to the current softdev-manager. Starting a softdev-agent worker explicitly delegates issue selection and execution within that worker's configured project scope; it does not make every open GitHub issue eligible.

### 11.1 Concepts

| Term | Meaning |
|---|---|
| Project | A named unit of work containing one GitHub owner/organisation, a repository catalog, teams, shared conventions, planning sources, integrations, routines and autonomy policy. |
| Team | A grouping of workers inside a project (for example Development). Teams are display/organisation units; workers run the issue workflow. |
| Worker | A durable, configured identity that selects and drives assignments for one project and team. A worker is not one endless model conversation. |
| Project manager (PM) | A discrete interactive Claude Code session that can inspect and staff the project through the factory commands. It is not a persistent loop and has no privileged API. |
| Assignment | One concrete GitHub issue in one project repository, driven by the worker to final human review. |
| Onboarding | A PM-session playbook that discovers the project's environment and produces validated configuration. Context lives in Claude Code and the repositories, not in softdev files. |
| Capability | An optional skill or integration available to a worker, such as a repository-setup skill or Notion access. |
| Routine | Optional project-specific work outside a stage, such as sprint updates, daily notes or documentation maintenance. |
| Escalation | A request for human information or a decision that the worker is not configured or able to make itself. |

A project with several repositories follows their shared principles without coupling softdev-agent to any particular organization. Each assignment remains tied to a concrete repository and issue so the existing stage engine can execute it.

### 11.2 Standalone operation and remote control

- `softdev serve` is the always-on owner; the app is the interface.
- Interactive and generic sessions run in detached terminal sessions such as `tmux`, with Remote Control when eligible.
- Interactive sessions use the `claude` profile without a custom `ANTHROPIC_BASE_URL` until another provider has an equivalent remote-interaction mechanism. Headless stages may use any configured provider.
- A mobile-friendly remote interface lists workers, issues and runs; starts and configures workers; shows transcripts and escalations; and invokes deterministic actions such as start, stop, resume, restart and continue.
- The remote interface uses the owner's request channel (or a successor with the same single-owner guarantee). It never starts a second orchestrator and never exposes arbitrary shell execution.
- Remote access requires authentication and a private or otherwise secured network path. Repository and provider credentials remain on the host running the worker.
- A persistent generic Claude Code session may act as an optional conversational controller, but it is not required for deterministic remote control.

### 11.3 Onboarding and project configuration

Before a worker starts, an onboarding phase discovers and records:

- The project's repositories and their pipelines, instructions, development conventions and branch/worktree rules.
- The GitHub planning sources, active sprint or equivalent scope, priority rules and dependency metadata.
- Strategic and product context in repository documents, linked external documents, or Notion when configured.
- Relevant installed skills and capabilities. For example, a project may make a `setup-repo` skill available without softdev-agent having built-in knowledge of that skill.
- The autonomy policy, provider choices, concurrency limits, integrations and project routines.

Onboarding is a PM session with a setup prompt. Its result is declarative, validated configuration; project context stays in Claude Code, the repositories and Notion. A worker starts only when its configuration is valid and the user explicitly starts it.

Notion and every other external integration are optional. Where enabled, configuration identifies the allowed pages or databases and whether access is read-only or may also update configured content.

### 11.4 Autonomy, decisions and escalation

- Starting a worker delegates selection and execution of eligible issues in its configured scope. The worker need not ask which issue to prepare or request approval for each routine decision.
- Autonomy is configurable per project and may vary by responsibility: issue selection, Prepare decisions, stage execution, recovery from human-action requests, and external routines. Supervised and autonomous operation use the same worker model.
- The worker may accept a recommended technical or product option when sufficient context exists. Consequential decisions and assumptions are recorded in the issue, pull request or project documentation.
- The worker escalates when authoritative information is missing, conflicting, or a genuine strategic or irreversible decision falls outside its delegated authority. It asks through a configured remote interface, issue comment or interactive session, marks the assignment waiting, and resumes after the answer.
- An escalation blocks the affected assignment, not unrelated work in the project or other projects.
- Permissions are granted when the worker is configured or started. An agent cannot expand its own authority, bypass a permission denial, or clear a human-action state without addressing its cause.
- The user can inspect, intervene in, pause or stop a worker at any time.
- Final human review remains the handoff. The console surfaces PR readiness and PR-body Follow-ups read-only; the worker reports that a pull request is ready to merge, and autonomous merging and deployment are not part of this vision (the opt-in full-auto PM session is the explicit exception).

### 11.5 Work selection and assignment lifecycle

A worker repeatedly:

1. Reads current GitHub state, project configuration and relevant authoritative product context.
2. Considers only issues in its configured scope, such as the active sprint. Eligibility, priority and dependency rules are explicit project configuration, not a license to work on arbitrary open issues.
3. Skips issues already claimed or active, waiting for review, waiting for a person, or blocked by unfinished dependencies.
4. Selects the highest-priority eligible issue and drives its pipeline using fresh stage sessions. Prepare may be supervised through Remote Control or autonomous, according to project policy.
5. Handles ordinary interruptions and permitted recovery procedures. It records important assumptions and performs configured project routines.
6. At `ready-for-review`, completes the active assignment, reports the reviewed pull request as ready to merge, and immediately selects another independent issue. It does not wait for the human merge.
7. Watches merges and review outcomes separately from active assignment execution. A requested change makes that issue eligible for further work; a merge can unblock dependents.

A dependency that requires an unmerged pull request remains blocked when that pull request is merely review-ready. Only the configured completion condition—normally the merged pull request—unblocks the dependent issue. Independent issues may proceed while any number of completed pull requests await human merging.

### 11.6 Context and fresh sessions

Claude Code owns conversation memory and resumes its own sessions. Softdev does not maintain a
separate worker/project memory file: every headless stage is a fresh session whose prompt, the
repository and any configured Notion/docs are the context. The journal records execution state,
not learned context. A resumed session is the only continuity beyond what the prompt and sources
provide.

### 11.7 Project routines and external writes

A project may configure event-driven or recurring routines, including:

- Updating a Notion sprint page or writing a daily summary of completed work, active assignments and blockers.
- Updating project documentation when architecture or conventions change.
- Recording decisions, assumptions, handoffs and lessons after an assignment.

Each routine specifies its trigger, destination and allowed operations. External writes, including Notion updates, occur only when explicitly enabled for that project. A project without Notion or recurring documentation needs no such configuration and follows only its issue pipeline.

### 11.8 Concurrency and limits

- A worker belongs to one project, which may contain several repositories. Initially a worker has one active assignment; parked assignments waiting for a person do not prevent it from taking unrelated eligible work.
- Multiple workers and projects may run concurrently on the same host, subject to configured global and per-project limits. A later project policy may allow multiple active assignments per worker.
- Claims, per-issue locks and serialized start/pre-check operations prevent duplicate starts. Existing WIP limits still apply.
- Concurrent assignments must obey the repository's branch and worktree conventions. Cross-repository dependencies within a project use the same merge-gating rule as local dependencies.
- Worker policy includes retry, concurrency and optional provider-spending safeguards. Reaching a safeguard pauses the affected work and tells the user; it never silently stops. Implemented today: `budget.json` ceilings on daily/monthly tokens or USD defer new stages before they start and publish the reason on the issue; a provider usage-limit result pauses that issue (§7.7).

### 11.9 Required end-to-end scenarios for the vision

Before the vision is considered implemented, real-use and automated scenarios cover:

1. Minimal onboarding of a one-repository project with no Notion integration or routines.
2. Onboarding a multi-repository project with shared conventions, a repository-setup skill, Notion access and sprint/daily routines.
3. Automatic selection and completion of an eligible issue without routine human approvals.
4. An exceptional question that pauses only its assignment and resumes after the human answers.
5. Memory surviving fresh sessions and a daemon restart without becoming authoritative execution state.
6. A review-ready assignment releasing its worker for independent work before merging, while its dependents stay blocked until the merge.
7. Human-requested changes returning the issue to work, and multiple projects progressing concurrently within their limits.

## 12. Current softdev-manager scope limits

- Scanning the board and starting issues by itself.
- Merging, closing, removing labels, moving cards, editing issue bodies.
- Killing an in-flight run solely because of cost: limits are checked before a stage starts; a running session finishes. Interactive/PM usage is read from the transcript's cumulative `cost-state` line after the session writes it; a live session before that line is shown as usage pending.
- Showing sessions started on other machines (only their handoff comments appear).
- Creating worktrees or branches (the session does it).
- Windows without WSL.
