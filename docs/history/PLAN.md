# softdev-manager: implementation plan

Read `SPEC.md` first; it defines every behaviour named here. This plan gives the order, the files, and the tests that prove each step.

## Rules for the implementer

- Work only inside this folder (`softdev-manager/`). Never edit, commit to, or run sessions against any other repository.
- Tests never call the real `gh` or the real `claude`, and never touch the network, `~/.config` or `~/.local/share`. They use the fakes of step 3 and temporary directories, with `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `SOFTDEV_MANAGER_CONFIG` pointed into them.
- Do the steps in order. A step is done when its tests pass and `npm run check` (typecheck + lint + all tests) is green. Commit after each step: `feat: step <n> <title>`.
- Write each test before the code it tests. Test names start with the id given here (`S1.3 ...`) so they can be found.
- No runtime dependencies. Dev dependencies: `typescript`, `vitest`, `esbuild`, `eslint` (+ `typescript-eslint`), `@types/node`, `@types/vscode`, `@vscode/vsce`.
- `src/core/**` and `src/cli.ts` must not import `vscode`. Add a lint rule (`no-restricted-imports`) that enforces it.
- No feature, option or abstraction that `SPEC.md` does not ask for. If the spec is unclear or seems wrong, do not guess: write the question in `QUESTIONS.md`, take the simplest reading, mark it there, and go on.
- No sleeps in tests longer than 50 ms: every interval (`pollSeconds`, the 2-second liveness check, `quietMinutes`) and the clock are injected so tests can make them tiny or fake.

## Layout

```
package.json  tsconfig.json  eslint.config.js  vitest.config.ts  esbuild.mjs
examples/acme.pipeline.json  examples/config.example.json
src/core/config.ts        load + validate pipeline file and user config; profile → env
src/core/status.ts        parseHandoff, deriveStatus, classifyOutcome, buildTimeline (pure)
src/core/transcript.ts    renderTranscript (pure)
src/core/github.ts        the gh calls of SPEC §8, behind the interface GitHub
src/core/journal.ts       read/write of SPEC §5
src/core/runner.ts        spawn headless run, liveness, finish; build interactive/generic command lines
src/core/wip.ts           WIP pre-check
src/core/orchestrator.ts  the loop, repair, reconciliation; emits change events
src/cli.ts
src/extension/extension.ts  activation, commands, terminals, notifications
src/extension/tree.ts       TreeDataProvider over the orchestrator's view model
src/extension/transcriptDoc.ts
test/fakes/gh.mjs  test/fakes/claude.mjs  test/helpers.ts
test/*.test.ts
```

## Step 1: scaffold

`package.json` scripts: `build` (esbuild → `dist/extension.js` and `dist/cli.js`, CommonJS, `vscode` external), `typecheck`, `lint`, `test`, `check`, `package` (`vsce package`). TypeScript `strict`. Extension manifest: name `softdev-manager`, `main: dist/extension.js`, `extensionKind: ["workspace"]`, `engines.vscode: ^1.95.0`, the setting `softdevManager.configPath`, and the view container, view and commands of SPEC §9 (commands may be stubs until step 8).

- S1.1 `npm run check` passes with one trivial test.
- S1.2 `npm run build` produces both bundles; `node dist/cli.js` with no arguments prints usage and exits 1.

## Step 2: configuration (`config.ts`)

- S2.1 Loads `examples/acme.pipeline.json`: 7 stages, Prepare interactive, labels and `entersColumn` as SPEC §4.1.
- S2.2 Pipeline errors, each naming file and key: `version` ≠ 1; missing `labels.done`; duplicate stage name; duplicate stage label; unknown key; unknown placeholder `{foo}` in a prompt.
- S2.3 `renderPrompt` fills `{owner}`, `{repo}`, `{number}`, `{stage}`.
- S2.4 User config: defaults applied (`pollSeconds` 30, `quietMinutes` 10, `maxRunsPerStage` 3, `claudePath`, `ghPath`); `~` expanded in `repos[].path`, `repos[].pipeline`, `envFile`; error when `defaultProfile` names no profile; error on unknown key.
- S2.5 Config path resolution: `SOFTDEV_MANAGER_CONFIG` beats an explicit path argument (the VS Code setting) beats `XDG_CONFIG_HOME` beats `~/.config`.
- S2.6 `parseEnvFile`: `A=1`, `export B=2`, `C="x y"`, `D='z'`, blank and `#` lines; a line without `=` is an error naming the line number, not its content.
- S2.7 `resolveRunSettings(stage, issueOverrides, userConfig)`: override beats `stages.<name>` beats `defaultProfile`; `model`/`effort` fall back to the profile's, else undefined.
- S2.8 `buildEnv(profile, baseEnv)`: removes `ANTHROPIC_*`, `CLAUDE_CODE_*`, `CLAUDECODE` from `baseEnv`; `${VAR}` taken from the env file first, then `baseEnv`; unresolved `${VAR}` throws an error naming the variable; env-file variables not referenced are absent from the result.

## Step 3: fakes and pure logic (`status.ts`, `transcript.ts`)

**Fakes** (Node scripts, executable, used through `ghPath` / `claudePath`):

- `test/fakes/gh.mjs` keeps its world in the JSON file named by `FAKE_GH_STATE`: `{repo: "o/r", issues: {"42": {title, state, url, labels: [], comments: [{body, createdAt}]}}, variables: {...}, board: [{repo, number, state, column}], failNext: 0, calls: []}`. It implements exactly the calls of SPEC §8, appends every invocation's argv to `calls`, prints what the real `gh` prints for those `--json` fields (labels as `[{name}]`, comments as `[{body, createdAt}]`), and exits 1 with a message on stderr while `failNext > 0` (decrementing it) or for any other call.
- `test/fakes/claude.mjs` reads a scenario from the JSON file named by `FAKE_CLAUDE_SCENARIO`: `{steps: [...], result?: {...}, exitCode: 0, hang?: bool}`. It requires `-p`, `--session-id` and `--permission-prompts none` (exit 64 otherwise), records its argv, cwd and the `ANTHROPIC_*` part of its environment into `FAKE_CLAUDE_RECORD`, prints an `init` line with the given session id, applies each step to the fake gh state (`removeLabel`, `addLabel`, `comment`, `close`), prints `assistant` lines, then the `result` line unless `result` is `null`, and exits; with `hang` it waits until killed.
- `test/helpers.ts`: `makeWorld()` creates a temp dir with a repo folder, pipeline file, user config, both state files, and returns paths plus helpers to read `calls` and edit issues.

**`parseHandoff`**

- S3.1 `## Test review: passed` → `{stage: "Test review", verdict: "passed"}`; case-insensitive on stage and verdict; `needs human action` recognised; only the first line counts; a stage name not in the pipeline → null; `### Test: done` → null.

**`deriveStatus`**, one test per row of SPEC §6, plus:

- S3.2 closed beats every label.
- S3.3 two stage labels → `invalid` naming both.
- S3.4 done label → `human-review`, even with a stage label.
- S3.5 needs-human + stage label → `blocked` with that stage.
- S3.6 live run → `running`; `attempt` 1 with no history; `attempt` 2 after one `## Implement: done` comment; `attempt` 3 after two ended local runs and one comment (max, not sum).
- S3.7 `quiet` true when the stream has not grown for `quietMinutes`, false one second before.
- S3.8 `paused` beats a stage label; a live run beats `paused`.
- S3.9 stage label + newest run `declined` for the same stage → `deferred`; newest run `declined` for another stage → `ready`.
- S3.10 interactive stage label → `awaiting-you`; headless → `ready`.
- S3.11 open, no pipeline label, no live run → `elsewhere`.

**`classifyOutcome`**

- S3.12 next stage's label → `handed-off`; done label → `handed-off`; closed → `handed-off`.
- S3.13 needs-human present (with the stage label back) → `needs-human`.
- S3.14 same stage label, no new handoff comment → `declined`.
- S3.15 same stage label, with a handoff comment for this stage created after the run started → `handed-off`; the same comment created before the run started → `declined`.
- S3.16 no pipeline label at all → `no-handoff`.

**`buildTimeline`**

- S3.17 comments only → one entry per handoff comment, oldest first, marked by hand.
- S3.18 a run and a same-stage comment created inside [start, end + 60 s] → one entry carrying both; a comment 61 s after the end → two entries.
- S3.19 a run with no comment shows its outcome; a live run shows `running`.

**`renderTranscript`**

- S3.20 A fixture with init, assistant text, a tool call, a tool result of 50 lines and a result line with one denial → header, text, one `> **Bash** ...` line, result cut to 20 lines, footer listing the refused command.
- S3.21 Thinking blocks and unknown line types are skipped; a malformed line appears in a code span; empty input → empty transcript with no exception.

## Step 4: GitHub adapter and journal (`github.ts`, `journal.ts`)

- S4.1 Against the fake gh: `repoIdentity`, `snapshot` (labels flattened to names), `listOpenIssues`, `comment` (body arrives on stdin, verified in the fake's state), `addLabel`. The recorded argv of each equals SPEC §8 exactly.
- S4.2 A non-zero exit rejects with an error that carries the stderr text and the command name, but never the stdin body.
- S4.3 Journal: creating a run writes `meta.json` at the SPEC §5 path with the `runId` format; `updateRun` merges fields; `listRuns` returns them oldest first; `issue.json` round-trips `tracked`, `paused`, `overrides`.
- S4.4 Writes go through `<file>.tmp` + rename (assert no `.tmp` remains; assert a reader never sees partial JSON by writing 200 times while reading).
- S4.5 A corrupt `meta.json` is skipped with a warning returned to the caller; other runs still load.
- S4.6 `listTrackedIssues` finds every `issue.json` with `tracked: true` across repos.

## Step 5: runner (`runner.ts`)

- S5.1 `startHeadless` spawns the fake claude with exactly the argv of SPEC §7.2 (assert from `FAKE_CLAUDE_RECORD`), including `--model`/`--effort` only when set; cwd is the repo's main folder; stdin is closed.
- S5.2 The environment the fake saw contains the profile's resolved variables and none of the `ANTHROPIC_*` variables set in the test process.
- S5.3 `stream.jsonl` holds the fake's stdout verbatim; `meta.json` gets `pid`; when the process ends, `endedAt`, `exitCode`, `result`, `permissionDenials` (inputs cut to 500 characters) are filled.
- S5.4 Scenario with no result line and exit code 1 → `result` undefined, `exitCode` 1.
- S5.5 `isAlive`: true for a hanging fake; false after it is killed; false for a live pid whose command line lacks the session id (use the test runner's own pid).
- S5.6 `stop` sends SIGTERM, sets `stoppedByUser`, and the run finishes.
- S5.7 `interactiveCommand` and `genericCommand` return the argv and env of SPEC §7.3 (no `-p`, no `--permission-prompts`; generic has no `--permission-mode`); `resumeCommand` returns `claude --resume <id>` with the run's cwd and profile env.
- S5.8 An unresolved `${VAR}` in the profile: nothing is spawned, no run directory is left behind, the error names the variable.

## Step 6: orchestrator, single issue, and CLI (`orchestrator.ts`, `cli.ts`) — milestone M1

The orchestrator takes its dependencies (GitHub, journal, runner, clock, intervals) as constructor arguments. Tests use the real journal and runner with the fakes.

- S6.1 Happy path: issue with `agent:ready-to-test`; scenarios make each fake session remove its label, comment `## <Stage>: done|passed`, add the next label; the loop runs Test → Test review → Implement → Implementation review → Final review and stops at `ready-for-human-review` with `tracked: false`. Five runs in the journal, each `handed-off`. The fake gh's `calls` contain **no** write from the tool.
- S6.2 Review bounce: Test review fails back to `agent:ready-to-test`; the loop runs Test again; status during that run has `attempt` 2.
- S6.3 Session asks for a person (comment, label back, needs-human): outcome `needs-human`, status `blocked`, no new run while the label is there, no write from the tool. Removing the label in the fake state → the stage runs again at the next poll.
- S6.4 No handoff: session removes the label and exits with one permission denial. The tool's writes, in this order: comment (body starts `## Test: needs human action`, contains the denial and the session id), add `agent:ready-to-test`, add `needs-human-action`. Status `blocked`.
- S6.5 Crash: no result line, exit code 1, label removed → same repair; the comment says "no result (the process died)".
- S6.6 Repair retry: `failNext: 1` on the comment call → error shown on the issue; next poll completes all three writes; the comment is posted once.
- S6.7 Declined: session exits leaving the label untouched → outcome `declined`, status `deferred`, no write, no second run (no `wip` configured).
- S6.8 `maxRunsPerStage`: three no-handoff runs of the same stage (clearing needs-human in between) → the fourth is not started, `paused` is set. `continue()` clears it and starts one run.
- S6.9 Interactive stage: `agent:ready-to-prepare` → status `awaiting-you`, nothing spawned.
- S6.10 Stage done by hand: the issue is `blocked` at Test (stage label + needs-human). The test then acts as a person: removes both labels, adds a `## Test: done` comment and `agent:ready-to-test-review` → at the next poll the loop runs Test review; the timeline shows Test as a by-hand entry.
- S6.11 Stop by user: hanging session that already removed its label → `stop` → outcome `stopped`, only the stage label is added back (no comment, no needs-human), `paused` set.
- S6.12 `gh` failure during a poll (`failNext: 1`): a warning event, nothing started, next poll proceeds.
- S6.13 Reconciliation, alive: start a hanging run with orchestrator A, drop A, create orchestrator B on the same journal → B reports `running` and does not start a second session.
- S6.14 Reconciliation, dead: a journal run without `endedAt` whose pid is gone, issue unlabelled, no comment since → repair as S6.4. Same, but a handoff comment was created after the run started → no write, status `elsewhere`.
- S6.15 Two stage labels → `invalid`, nothing spawned.
- S6.16 CLI `status o/r#42` prints the status JSON; `r#42` resolves when one configured repo is named `r`; an ambiguous or unknown name exits 1 with a clear message.
- S6.17 CLI `run o/r#42` on the S6.1 world exits 0 and prints one line per status change; on S6.3 exits 2; on S6.9 exits 3 and prints the command and working directory to run; `--once` stops after the first run ends.
- S6.18 CLI `runs o/r#42` prints the timeline.

**M1 hand-check (done by the reviewer, not the implementer):** with a real user config and `examples/acme.pipeline.json` given through `repos[].pipeline`, `node dist/cli.js status` on a real issue, then `run --once` on a real issue at a headless stage.

## Step 7: WIP pre-check and several issues (`wip.ts`) — milestone M2

- S7.1 Limits parsed from the variable's JSON value; cached 5 minutes (one call for two checks; a second call after the fake clock advances).
- S7.2 Issue already in `entersColumn` → pass, whatever the count.
- S7.3 Column below its limit → pass; at its limit → fail with the reason text of SPEC §7.6; closed issues on the board are not counted; a column without a limit → pass.
- S7.4 In-flight count: limit 2, one open issue in the column, one live run of this tool heading to that column whose issue is not there yet → fail.
- S7.5 Limits or board unreadable → pass with a warning.
- S7.6 Stage without `entersColumn`, or pipeline without `wip` → no gh call at all.
- S7.7 Orchestrator: two tracked issues `ready` for `In progress` with one free slot → exactly one session starts; the other is `deferred` with the reason; when the fake board frees a slot, it starts at the next poll.
- S7.8 Orchestrator: a `declined` run on a stage with `entersColumn` is retried when the pre-check passes; without `entersColumn` it is not (S6.7 still holds).
- S7.9 Two tracked issues in different stages run at the same time, each with its own journal folder, and both reach the done label.

## Step 8: extension (`src/extension/*`) — milestone M3

Keep the extension a thin shell. Everything it shows comes from one pure function in the core, `buildViewModel(issues, genericRuns)`, returning the tree of SPEC §9.1 (labels, descriptions, colour names, context values that enable commands). Test that function with vitest; the `vscode` glue is checked by hand.

- S8.1 View model: an issue per status → the label, description (`<status>: <stage>`, "(2nd run)" when `attempt` is 2) and colour of SPEC §6; `quiet` turns a running issue yellow.
- S8.2 View model: children equal `buildTimeline`'s entries, oldest first, with profile and duration for local runs and "by hand" for the others.
- S8.3 View model: context values. `awaiting-you` enables Start interactive stage; `paused`/`deferred` enable Continue; a live headless run enables Stop run; an ended run with a session id enables Resume and (headless only) Open transcript; untracked issues and ended generic sessions enable Remove from list.
- S8.4 Transition detector (pure): given the previous and the new status of an issue, returns a notification for a change into `blocked`, `paused`, `invalid` or `human-review`, and nothing for a repeat of the same status or for other changes.
- S8.5 The extension bundle does not contain any pipeline logic of its own: `src/extension/**` imports status/outcome functions only from `src/core` (lint rule or a grep test).

Glue to write (no automated test): activation creates one orchestrator and runs reconciliation; `TreeDataProvider` refreshes on orchestrator events; each command of SPEC §9.2; interactive and generic sessions with `vscode.window.createTerminal({name, cwd, env, shellPath, shellArgs, strictEnv: true})` and `onDidCloseTerminal` to end the run and poll; the transcript `TextDocumentContentProvider` (scheme `softdev-run`) that refreshes while the run is alive; notifications of SPEC §9.3; deactivation leaves live runs running.

**M3 hand-check (reviewer):** `npm run package`, install the `.vsix` in the WSL window, then: Open configuration creates the example; Start issue lists issues; a Prepare issue opens a terminal session and the tree updates when it closes; a headless stage shows green, its transcript updates live, Stop run restores the label; reload the window during a run and the run is still shown running; a blocked issue is red and notifies; New generic session and Resume in terminal work with a non-default profile.

## Step 9: packaging and docs

- `README.md`: what it does, requirements (`gh` logged in, `claude` installed), the two config files with the examples, the statuses and colours, the CLI.
- `examples/config.example.json` with a `claude`, a `deepseek` and an `ollama` profile (placeholders, no secrets).
- `CHANGELOG.md`, `LICENSE`, `.vscodeignore` (ship only `dist/`, `examples/`, `README.md`, `CHANGELOG.md`, `LICENSE`, `package.json`).
- S9.1 `npm run package` produces a `.vsix`; a test lists its contents and asserts no `src/`, `test/` or `node_modules/` entry.

## Final report

When done, write `REPORT.md`: per step, the test ids that pass; anything skipped or changed from the spec, and why; the open items in `QUESTIONS.md`.
