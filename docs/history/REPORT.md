# Implementation report

`PLAN.md` was implemented in order; every step ends with `npm run check`
(typecheck + lint + all tests) green and one commit (`feat: step <n> <title>`).
Nothing outside this folder was touched. Tests never call the real `gh` or
`claude`; they use `test/fakes/` and temporary directories.

Final state: **142 tests, all passing** (`npm test`), `npm run build` produces
`dist/extension.js` and `dist/cli.js`, `npm run package` produces
`softdev-manager-0.1.0.vsix` (13 files, only `dist/`, `examples/`, `resources/`,
`README.md`, `CHANGELOG.md`, `LICENSE`, `package.json`).

## Per step

| Step | Files | Test ids passing |
|---|---|---|
| 1 scaffold | `package.json`, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, `esbuild.mjs`, `resources/icon.svg`, `src/cli.ts` (usage), `src/extension/extension.ts` (stub) | S1.1 (1 test). S1.2 verified by hand: `npm run build` makes both bundles and `node dist/cli.js` with no arguments prints the usage and exits 1. |
| 2 configuration | `src/core/config.ts` | S2.1, S2.2 (×6), S2.3, S2.4 (×4), S2.5 (×4), S2.6 (×2), S2.7 (×4), S2.8 (×4) — 26 tests |
| 3 fakes + pure logic | `test/fakes/gh.mjs`, `test/fakes/claude.mjs`, `test/helpers.ts`, `src/core/status.ts`, `src/core/transcript.ts` | S3.1 (×6), S3.2, S3.3, S3.4, S3.5, S3.6 (×3), S3.7, S3.8, S3.9 (×2), S3.10 (×2), S3.11, S3.12 (×3), S3.13, S3.14, S3.15 (×2), S3.16, S3.17, S3.18, S3.19, S3.20 (×5), S3.21 (×3) — 39 tests |
| 4 GitHub + journal | `src/core/github.ts`, `src/core/journal.ts` | S4.1 (×5 + WIP calls), S4.2 (×2), S4.3 (×3), S4.4 (×2), S4.5, S4.6 — 15 tests |
| 5 runner | `src/core/runner.ts` | S5.1 (×2), S5.2, S5.3, S5.4, S5.5, S5.6, S5.7 (×3), S5.8 — 11 tests |
| 6 orchestrator + CLI | `src/core/orchestrator.ts`, `src/cli.ts` | S6.1, S6.2, S6.3, S6.4, S6.5, S6.6, S6.7, S6.8, S6.9, S6.10, S6.11, S6.12, S6.13, S6.14 (×2), S6.15, S6.16 (×4), S6.17 (×4), S6.18 — 25 tests |
| 7 WIP pre-check | `src/core/wip.ts` (wired into the orchestrator and the CLI) | S7.1, S7.2, S7.3, S7.4, S7.5, S7.6 (×2), S7.7, S7.8 (×2), S7.9 — 11 tests |
| 8 extension | `src/core/view.ts`, `src/extension/tree.ts`, `src/extension/transcriptDoc.ts`, `src/extension/extension.ts` | S8.1 (×3), S8.2, S8.3 (×3), S8.4 (×2), S8.5 — 10 tests |
| 9 packaging and docs | `README.md`, `examples/config.example.json`, `CHANGELOG.md`, `LICENSE`, `.vscodeignore` | S9.1 (×4) — 4 tests |

Tests can be found by their id: `npx vitest run -t "S6.4"`.

## What is automated and what is only checked by hand

- Everything in `src/core/**` and the CLI is covered by the ids above, including
  the whole loop through the fakes (S6.x, S7.x) and the CLI end to end, which runs
  `node dist/cli.js` from the built bundle (S6.16–S6.18, S9.1).
- The `vscode` glue (`src/extension/**`) is not executed by the tests; its logic
  lives in `src/core/view.ts`, which is (S8.1–S8.4), and S8.5 checks that the
  extension imports nothing outside `src/core` and does not spawn anything.
- **M1 hand-check** (`status` and `run --once` against a real issue) and **M3
  hand-check** (`npm run package`, install the `.vsix`, use the tree) are the
  reviewer's, as the plan says. They were not run here: the implementer rules
  forbid touching the network, real `gh`/`claude`, `~/.config` or `~/.local/share`.
  `npm run package` itself was run and its contents asserted (S9.1).

## Changes and deviations from the plan

All of them are recorded with their reasoning in `QUESTIONS.md`; in short:

1. `deriveStatus` takes one extra optional argument for `paused` and the last
   `stream.jsonl` growth (§6 needs both but the signature omits them).
2. `buildTimeline` takes the pipeline (and an optional `now`), so it can tell
   handoff comments from ordinary ones.
3. A run id that already exists gets a `-2`, `-3`, … suffix (two runs of one stage
   can start inside the same second, and the spec's format has one-second
   resolution). Live runs are keyed by issue + run id in the orchestrator.
4. Liveness is also checked at the start of every poll, not only every 2 seconds,
   so `run --once` and the tests do not wait two seconds for a finished run.
5. `resources/icon.svg` ships in the `.vsix` (the view container requires an icon);
   no sourcemaps are generated.
6. *Open configuration* writes the commented example the plan asks for, which is
   not valid JSON until the comments are removed.
7. `--once` uses an internal `stopStarting()` flag, and a WIP refusal is
   remembered per issue so the status can be `deferred` with a reason (§7.6).
8. A classification whose `gh` snapshot fails is retried at the next poll instead
   of being written off, so a network blip cannot cause a silent stop.

Three defects found by the tests and fixed rather than worked around:

- `isAlive` treated a just-forked process (empty `/proc/<pid>/cmdline`) and a
  zombie as dead/alive wrongly; it now also reads the process state and treats an
  empty command line as "not exec'd yet".
- Live runs were keyed by run id alone, which collided between two issues whose
  runs started in the same second.
- A poll could take a snapshot in the middle of a repair and then act on it, which
  could start a run for a stage that was about to be marked `needs-human-action`.
  Classification and repair now run under the same per-issue lock as the polls.

## Things deliberately not done

- No feature, option or abstraction that `SPEC.md` does not ask for: there is no
  scanning for work, no merging, no label removal, no time limit, no Windows
  support, and no runtime dependency.
- The trivial test from step 1 (`test/scaffold.test.ts`) is kept; it is the only
  test that does not carry a plan id.
