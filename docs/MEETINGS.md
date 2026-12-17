# Meetings

People and AI-driven workers meet in a **room** the app keeps. The meeting itself belongs to the company: its rules
say which meetings exist, who chairs them, what they decide and where the record goes. The app
does not judge or decide; it gives AI holders what people have: being invited, a room, knowing when to speak, leaving.

## The room

One folder per meeting in `<journal>/meetings/<id>/`:

- `meeting.json`: title, project, chair, participants (each **AI**, a worker, or a **person**; the console user is
  "you"), agenda, a link to the company record, time box, state (`open` → `running` → `closed`), and the app's
  bookkeeping (each AI participant's session, what was routed, what each participant has read).
- `transcript.jsonl` (the source) and `transcript.md` (the same, readable): who said what, to whom, when.
- `artifacts/`: files participants attach.

Kept **30 days** from creation, then removed by the owner. The console can download a meeting as a zip or delete it
earlier (a running meeting is closed first).

## Scheduling and readiness

- A worker's session schedules a meeting with the meeting tool (`meeting_schedule`: title, participants by name,
  chair, agenda, time, time box, link to the record), as the company's rules say who calls which meeting. Names
  resolve to the project's role holders (their Slack names); any other name is a person. The app's user is the person
  whose name is set in **Meetings** (stored in `<journal>/me.json`).
- The organizer invites the participants where the company's rules say (Slack). No session is started just to say
  someone is ready: an AI-driven participant is ready at once; a person, or a role a person holds, is marked ready in
  the console (**I'm ready**, or **mark ready** next to their name), and is told so through Notifications.
- At its time, once everyone is ready, the room opens it and the chair gets the turn. When it is due and someone is not
  ready, the room says so once (a notification, a reminder to the AI ones, a note to an AI chair) and waits; the chair
  opens it anyway with `meeting_open` or **Open now**. A meeting without a time is opened by hand.
- Agents are never told who is a person and who is an AI: the room shows names and roles only.

## Turns

- The **chair** runs the meeting: goes through the agenda, gives the turn (`to`), sees that the record is written, and
  closes it. An AI chair is a worker with the meeting tool; a person chairs from the console.
- An entry **addressed** to participants wakes the AI ones among them; an entry addressed to nobody is for the chair.
  Nobody is woken by their own words. People asked get a notification, and the entry is outlined in their view.
- Each AI participant has **one session for the whole meeting**: started the first time it is asked (role brief, the
  meeting, its part), then typed into or resumed with "your turn" each time it is asked again. It reads what is new
  with the tool, speaks, and ends its turn.
- At the end of the time box the room tells the chair to wrap up. When the meeting closes, each session ends once it
  has been quiet for two minutes (the chair may still be writing the record).
- A worker held by a person is not started: the person is notified instead.

## The meeting tool (`softdev meeting-mcp`)

Attached to every meeting session as `softdev-meeting`:

| Tool | What it does |
|---|---|
| `meeting_read` | What was said since you last read (everything, with the agenda, the first time) |
| `meeting_say` | Say something; `to` (names or ids) gives those participants the turn |
| `meeting_attach` | Copy a file into the meeting's artifacts and announce it |
| `meeting_ready` | Say you prepared and are ready |
| `meeting_open` | Chair only: open now, even if not everyone is ready |
| `meeting_close` | Chair only: close with a summary |

Outside a meeting, a Team Manager's or Project Manager's session has the same server for organizing:
`meeting_schedule`, `meeting_list`, `meeting_cancel` (only who scheduled it).

Sessions never write the files directly; the tool does, under a lock, so turns cannot corrupt the transcript.

## In the console

**Meetings** (left navigation): the list, **+ Meeting** (title, participants: you, the project's workers, other people;
chair; agenda; record link; time box), and a meeting's live view: participants, agenda, the transcript as a chat
(refreshed every 2 seconds), artifacts, and **Open**, **Close**, **Download zip**, **Delete**. When you are a
participant of a running meeting, a composer lets you speak to everyone or to whom you tick, and attach a file.
Anyone using the console can follow any meeting.

## People are asked, not summoned

A meeting never opens while a person taking part has not said they can meet. When it is created, AI-driven
participants count as ready; each person is notified in the console and, when they are in the people directory
(Notifications → Founders and escalations), invited in Slack with a mention, in the meeting's project channel (company-level: escalations), as the company's rules say.
They answer by reacting to the invitation (or "ready" in its thread), or press I'm ready in Meetings; only the invited
person's answer counts. Reactions need the Slack app's `reactions:read` scope and `reaction_added` event. The room opens it once everyone is ready and its time has come;
the chair's `meeting_open` is refused before that. A person may still open it early from the console.

## Advisors

An Advisor (worker role `advisor`) is outside the company: the founders consult it about the market and the business.
It has no team, repositories or Slack, and knows nothing of the code, so it is not biased by it.

- **AI-driven:** its meeting session runs in one empty folder of the app's (`<journal>/advisors`, trusted once in the
  Claude configuration so the session does not stop on the trust question), with `--tools ""` (no built-in tools) and
  only the meeting server (`--strict-mcp-config`). It reads the meeting with `meeting_read` and attached files with
  `meeting_file`. Its brief (`ADVISOR_BRIEF`) says what it is; describe what it knows in its own brief.
- **Person-driven:** someone you ask in a chat app (Claude, Gemini, ...). **Copy for <name>** copies its brief, the
  agenda, what was said and the text of attached files (`GET /api/meetings/:id/relay?participant=`); paste their answer
  with **Speak as <name>** (`say` with `as`, allowed only for a participant a person holds). When the chair asks them,
  Notifications says so.

## Not yet

- Calendar invitations outside the app (the organizer posts in Slack as the company's rules say).
