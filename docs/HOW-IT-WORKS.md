# How the app works

Three pictures: the processes, what wakes whom, and one work item from start to merge. They describe the app; the way
of working itself is the company's, in its repositories (e.g. `CONTRIBUTING.md`), and the app follows it.
Update this page in the same change as the code it describes.

## 1. Processes and where things live

```mermaid
flowchart TB
  you["You<br/>the console in a browser · Slack"]
  subgraph services["systemd user services · restart always"]
    console["Console<br/>softdev console · port 4319"]
    owner["Owner<br/>softdev serve · the orchestrator"]
  end
  subgraph workers["Worker controllers · softdev worker run, one per worker"]
    contributor["Contributor<br/>picks next work, claims it"]
    tm["Team Manager<br/>hands work out by a rule"]
    pm["Project Manager"]
    advisor["Advisor"]
  end
  subgraph sessions["Claude Code sessions"]
    headless["Stage sessions · headless<br/>one per stage of an item"]
    generic["Generic sessions · tmux<br/>requests, reviews, meetings"]
  end
  stores[("Journal and config<br/>~/.local/share · ~/.config")]
  outside[("GitHub · Slack")]
  you --> console
  console --> stores
  owner --> stores
  owner -->|supervises| workers
  workers -->|requests| owner
  owner -->|launches| sessions
  sessions -->|Slack and meeting tools| owner
  owner <-->|gh · Socket Mode| outside
```

- The **owner** is the only process that launches sessions and talks to Slack. Workers ask it through request files.
- An **Advisor's** session has no built-in tools and only the meeting tool, in one empty folder (docs/MEETINGS.md).
- Everything survives a reboot: the services restart, sessions that died mid-turn are resumed, and Slack messages
  missed while offline are caught up (up to a day back).

## 2. What wakes whom

Every session starts for a reason the app can name. Nothing runs in a loop looking for work.

```mermaid
flowchart TB
  subgraph Events
    label["GitHub label<br/>(stage:*, waiting, ready-for-review)"]
    comment["Comment on a waiting issue"]
    request["Slack: @name request<br/>or a reply in an item's thread"]
    low["Code: fewer items marked than<br/>Contributors on"]
    signals["Code: issue opened · item stuck 3 days<br/>· waiting 1 day"]
    clock["Clock: the team's hour"]
    meeting["Meeting: someone is asked,<br/>or it is due"]
  end
  label -->|stage label| contributorStage["Contributor: the stage's session"]
  label -->|ready-for-review| review["TM: Review"]
  label -->|waiting| decide["TM: Answer a waiting item"]
  comment --> resume["The waiting session resumes"]
  request --> addressed["The addressed worker's session<br/>(Contributor, TM or PM)"]
  low --> choose["TM: Choose the next work"]
  signals --> attention["TM: Look at what needs attention"]
  clock --> daily["TM: Write the daily note"]
  meeting --> participant["The participant's meeting session"]
```

Rules that keep this quiet:

- **Code decides when; a model decides what.** Next-work refill, signals and the hand-out are code. The model is
  only asked when there is something to decide.
- **Each signal once.** An unchanged pool of work rests (re-checked once a day). A stuck or waiting item is shown once
  for the state it is in. Wakes are capped: one an hour and six a day for signals, twelve a day for next work.
- **A person-held role starts nothing.** Requests for it wait in Slack, and Notifications says so.

## 3. One work item

How the app carries the company's flow (next work, one holder per item, waiting, review). The labels are the repository's.

```mermaid
sequenceDiagram
  participant TM as Team Manager
  participant GH as GitHub
  participant W as Contributor's worker
  participant C as Contributor's sessions
  participant S as Slack (team channel)
  participant PM as Project Manager

  TM->>GH: add stage:prepare (next work)
  W->>GH: sees the label, claims the item
  W->>C: Prepare session
  C->>GH: "Picked by", Assignee
  C->>S: new thread for the item
  loop each stage the repository lists
    C->>GH: work, then the next stage label
    W->>C: the next stage's session
  end
  opt a question
    C->>S: @TM in the item's thread, waiting label
    TM->>S: answers in the thread (or asks PM in the project channel)
    PM-->>S: answers when asked
    S->>C: the reply resumes the waiting session
  end
  C->>GH: ready-for-review, asks in the thread
  TM->>GH: comment review on the pull request
  alt accepted
    TM->>GH: squash-merge into dev, daily note line
  else changes needed
    TM->>GH: stage label back, says what to change in the thread
  end
```
