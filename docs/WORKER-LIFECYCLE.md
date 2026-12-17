# Projects, teams, workers and PM sessions

Status: **implemented core, with the lifecycle wizard still to come.** This is the model the app
uses today. `SPEC.md` remains authoritative for behaviour; this file explains the shape.

## 1. Entities

- **Project** — one GitHub owner/organisation with a stable `id`, a display name, a repository
  catalog and teams. Stored in `<journal>/factory.json`.
- **Team** — a named group of workers inside a project (for example Development). A team has a
  stable `id`, a display name and an optional description; deleting it deletes its workers.
- **Worker** — one role attached to exactly one project and team. Workers only address issues
  (`role: issues`). They have a stable name (the state directory), a mutable set of repositories
  from the project catalog, provider/model/effort defaults, optional per-stage overrides, working
  hours and `maxActive`.
- **PM session** — a named, configurable generic Claude Code session with a prompt. Advice,
  human-review triage, sprint planning, Notion-to-issues migration and staffing are PM sessions,
  not worker roles. Softdev writes no `PROJECT.md` or memory files: Claude Code, the repositories
  and the project's Notion/docs are the context.

## 2. Stable ids and renames

- Project and team ids use lowercase letters, numbers and dashes. Display names can change; ids do
  not.
- Worker names are the journal directory identity and can be renamed while the worker is stopped.
  Press the name in the app to rename.
- A worker belongs to one project and team. Moving it to another project means deleting it and
  creating a new worker there.
- Older configs with only `project` and short repository names are placed automatically; short
  names join the full catalog and projects describing the same owner are merged.

## 3. Claims and concurrency

Several issue workers may share a project and team. Before starting an issue, a worker claims it in
`<journal>/claims/<owner>/<repo>/<number>.json` with a 10-minute lease. Claims are renewed each
tick and released on completion or stop; an expired claim can be taken over. `maxActive` controls
how many **working** issues one worker drives at once; issues waiting on a person, interrupted,
invalid or paused stay assigned but do not reserve one of those slots, and `maxWorking` caps live
sessions.

## 4. Worker on/off

The worker row is intentionally minimal: name, on/off toggle and a three-dot menu (active issues,
settings, log, delete).

- **Off** stops selecting new issues and pauses the next stage of the worker's active issues. The
  current run is allowed to finish. Use the issue's **Stop** to end a session immediately.
- **On** continues those issues and allows new selections.
- Settings cover provider/model/effort defaults, per-stage overrides, repositories, poll interval,
  `maxActive` and working hours.
- Deleting a team deletes its workers; state and logs are archived.

## 5. PM sessions

- Created from the app with a name, prompt, profile, model and effort; started in a project
  repository. Auto-start can create one when an issue reaches human review or needs a human.
- **Full auto** is a toggle read at creation. Sessions created while it is on may act as the
  authenticated user with `gh` and the `softdev` CLI (comments, labels, issue creation, merges,
  Notion updates). Otherwise they advise only. Existing sessions keep their mode.
- PM runs are generic sessions with `project` metadata, listed under the project and attached to the
  same terminal.

## 6. Remaining lifecycle work

- A project creation wizard and editable display names in the UI.
- An explicit all-vs-selected repository access review for workers.
- PM playbooks for sprint migration, human-review triage and staffing, including Notion tools.
- Reviewed onboarding is a PM-session playbook; softdev does not write memory files.
