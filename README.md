# softdev factory

[![CI](https://github.com/Guilherme-Coimbra/softdev-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/Guilherme-Coimbra/softdev-manager/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)
![Status](https://img.shields.io/badge/status-archived-lightgrey)

**An experiment in running a software team with AI agents.** softdev factory is a local control plane that takes
GitHub issues through a pipeline of AI coding-agent sessions (prepare → test → review → implement → review), with
AI "Team Manager" and "Project Manager" roles coordinating the work over Slack and people stepping in only for
decisions.

I built it to find out how far that idea goes. I used it daily for about a month on real repositories, then stopped.
This README covers what it does, how it is designed, and what I learned, including why I stopped.

> **Archived.** Not maintained. All organisations, people and repositories in the examples and tests (`Acme`,
> `acme-org`, `widgets`, …) are fictional.

## What it does

- **Runs a label-driven pipeline on GitHub issues.** A label such as `stage:test` means "this stage is next". The app
  starts a fresh Claude Code session for that stage, watches it, classifies the outcome, and moves on when the
  session hands off by changing the label. GitHub is the source of truth for work state.
- **Runs team roles, not just tasks.** *Contributors* pick up work. A *Team Manager* hands it out, reviews and
  answers questions. A *Project Manager* plans. *Advisors* join meetings. Any role can be held by an AI worker or by
  a person, and the other participants can't tell which.
- **Talks where the team talks.** One Slack thread per work item. `@name` messages are routed to the right worker's
  session, and replies wake the session that was waiting for them. Multi-party meetings mix AI and human
  participants.
- **Gives a single console for all of it.** A browser console in the style of VS Code, usable from a phone, shows
  projects, teams, workers and every session. You can attach a live terminal to any of them.
- **Keeps running on its own.** It resumes sessions after crashes and reboots, falls back to another provider
  when one hits a usage limit, supervises its workers, catches up on Slack messages missed while offline, and
  guards disk and memory.

## Architecture

```mermaid
flowchart TB
  you["You<br/>browser console · Slack"]
  subgraph services["systemd user services"]
    console["Console<br/>HTTP + bearer token"]
    owner["Owner<br/>the orchestrator"]
  end
  subgraph workers["Worker controllers · one process per worker"]
    contributor["Contributor"]
    tm["Team Manager"]
    pm["Project Manager"]
  end
  subgraph sessions["AI coding-agent sessions"]
    headless["Stage sessions<br/>headless, one per stage"]
    generic["Generic sessions · tmux<br/>requests, reviews, meetings"]
  end
  journal[("Journal<br/>append-only events, run history")]
  outside[("GitHub · Slack")]
  you --> console --> journal
  owner --> journal
  owner -->|supervises| workers
  workers -->|request files| owner
  owner -->|launches| sessions
  sessions -->|MCP tools: Slack, meetings| owner
  owner <-->|gh CLI · Socket Mode| outside
```

The **owner** is the only process that launches sessions or talks to Slack. Workers decide *what* to do and ask
the owner through request files. Everything is written to a local journal, so the system can be stopped,
rebooted and resumed. More diagrams, including what wakes whom and the life of one work item, are in
[docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md).

## Design decisions worth a look

| Decision | Why | Where |
|---|---|---|
| **GitHub labels are the state machine.** The app doesn't know the order of stages; the repository's pipeline file and the issue's labels do. | Work state stays visible and editable by people in GitHub, and the app can be restarted at any time. | `src/core/status.ts`, `examples/acme.pipeline.v2.json` |
| **Code decides *when*, a model decides *what*.** Wake-ups, refills and hand-outs are deterministic code with caps. A model is called only when there is a decision to make. | Cost and predictability: an idle team costs nothing, and loops are capped. | `src/core/nextWork.ts`, `src/core/pmTriggers.ts` |
| **One fresh session per stage**, with the outcome classified from the transcript and the labels. | Small, auditable units of work, and no context carried over by accident. | `src/core/runner.ts`, `src/core/status.ts` |
| **Provider-agnostic profiles with fallbacks.** Each step can use a different model. Usage limits are read and remembered, and work moves to the next provider that has room. | Agents hit rate limits all the time, and an outage shouldn't stop the team. | `src/core/limits.ts`, `src/core/accountFailover.ts` |
| **An append-only audit log** of every event. | Every decision the system made can be traced afterwards. | `src/core/audit.ts` |
| **Zero runtime dependencies.** Node built-ins only, bundled with esbuild. | A small, inspectable surface for a tool that runs unattended with access to your repositories. | `package.json` |

## Engineering

- **TypeScript (strict)**, Node 20+, bundled with esbuild; ~38k lines of source.
- **920 tests** (vitest, ~20k lines). They drive real child processes against fakes of `gh`, `claude` and `tmux`
  (`test/fakes/`), so the whole orchestration is tested end to end without the network or any account.
- **Runs as systemd user services** that restart on failure and start at boot.
- The console is a plain web page served by the app, with xterm.js for live terminals.

```sh
npm ci
npm run check     # typecheck + lint + tests
npm run build     # dist/cli.js
```

Running it for real needs a logged-in `gh`, the Claude Code CLI and `tmux`. See [docs/REFERENCE.md](docs/REFERENCE.md)
for configuration, the CLI and the console.

## What I learned

The app was written almost entirely by AI coding agents, with me directing. I set out to see whether a software
process could run with people only making the high-level calls. Here is what the month taught me.

**1. Speed hides debt.** The project grew to 38k lines in a month: 360 commits, and about a third
of them were fixes. Most behaviour ended up in two files of 6,500 and 8,000 lines. Each
incident became one more rule in those files instead of a simpler design. Every change looked reasonable on its
own. Together they added up to a system nobody fully understood, including me.

**2. The fragile part is the glue to tools you don't own.** Messages reached live agent sessions by typing into
their terminals. Usage limits were read from text printed by other CLIs. That was brittle, and when it broke it
often broke silently.

**3. Keep state in one place.** "Who is working on what" ended up spread across GitHub labels, claims, pipeline
instances, Slack threads and worker state files. Many of the hardest bugs were those stores disagreeing with each
other. One source of truth would have mattered more than any feature I added.

**4. Green tests aren't a working system.** 920 tests passed against fakes, while the real problems were timing
and integration with Slack, GitHub and the model providers, which the fakes could not show.

**5. Autonomy needs isolation first.** Agents ran as my user, often with permission prompts off, reading text from
GitHub and Slack. A serious version would sandbox every session before giving it more autonomy.

**6. Being out of the loop is expensive.** This was the real reason I stopped. I could review what the agents
produced, but I couldn't reason about the system I owned, I wasn't learning, and I wasn't enjoying the work. I
now use AI as a pair: I make the design decisions and write the core logic myself, and I don't merge code I
can't explain.

## Repository map

| Path | What it is |
|---|---|
| `src/cli.ts` | The `softdev` CLI: `serve`, `console`, `worker`, `service`, … |
| `src/core/orchestrator.ts` | The owner: stage runs, Slack routing, team signals, recovery |
| `src/core/workerRuntime.ts`, `worker.ts` | Worker controllers and their configuration |
| `src/core/runner.ts` | Launching and watching agent sessions (headless and tmux) |
| `src/core/console.ts`, `consolePage.ts` | The console's HTTP API and its single-page UI |
| `src/core/slack*.ts`, `meeting*.ts` | Slack connector, Slack and meeting MCP tools |
| `test/`, `test/fakes/` | Tests, and the fake `gh` / `claude` / `tmux` executables they run against |
| `docs/` | [How it works](docs/HOW-IT-WORKS.md) · [Orchestration](docs/ORCHESTRATION.md) · [Pipelines](docs/PIPELINES.md) · [Slack](docs/SLACK.md) · [Meetings](docs/MEETINGS.md) · [Spec](docs/SPEC.md) · [Reference](docs/REFERENCE.md) |
| `docs/history/` | How the first version was built: spec → plan → report ([read more](docs/history/README.md)) |

## License

[MIT](LICENSE) © 2026 Guilherme Coimbra
