import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * Decisions the app makes by a rule, logged with what a small decision model would have chosen (shadow). The model is
 * never acted on: the log measures how often it agrees, and how often it says it is unsure, before anyone trusts it.
 * Order of trust for any decision: a written rule, then a small decision model that may abstain, then an LLM, then a
 * person.
 *
 * The model is reached over HTTP (`deciderUrl` in the user config), so any engine fits behind a small adapter
 * (`scripts/laya-decider.py` for laya):
 *   POST { task, text, choices: [{ id, label }] }  ->  { choice: id | null, route: 'auto' | 'review', confidence? }
 * `route: 'review'` (or a null choice) is the model abstaining.
 */
export interface DecisionChoice {
  id: string
  label: string
}

export interface ModelAnswer {
  choice: string | null
  route: 'auto' | 'review'
  confidence?: number
  error?: string
  ms?: number
}

export interface DecisionRecord {
  at: string
  /** What is decided, e.g. `slack-pipeline`: which of a worker's pipelines a Slack request starts. */
  kind: string
  worker?: string
  text: string
  choices: DecisionChoice[]
  /** The app's own rule. */
  rule: string
  model?: ModelAnswer
  /** Joins a later `outcome` record (for `tier`: the session's run id). */
  id?: string
  /** What the model's choice decided, when it was used (`use` mode). */
  used?: boolean
}

/** What a decision turned out to be, learnt after the fact (for `tier`: whether the job was small). */
export interface OutcomeRecord {
  at: string
  kind: 'outcome'
  id: string
  outcome: string
  /** How it was learnt, e.g. `handed over`, `cost 0.12 USD`. */
  how: string
}

/**
 * The tier of a job: small (a look on the worker's small model, which only decides and hands real work over) or real
 * work (the normal model). The labels are what the decision model reads.
 */
export const TIER_TASK = 'Is this job small (a check, a short answer, a yes or no, nothing to write or decide) or real work?'
export const TIER_CHOICES: DecisionChoice[] = [
  { id: 'cheap', label: 'A small job: a check, a status question, a short answer, a yes or no; nothing to write, plan, review or decide' },
  { id: 'normal', label: 'Real work: writing or changing records or code, planning, reviewing, deciding, escalating, several steps' },
]
/** A session on the normal model that cost at most this was, in hindsight, a small job. */
export const CHEAP_COST_USD = 0.3

export function appendOutcome(root: string, id: string, outcome: string, how: string, at = new Date().toISOString()): Promise<void> {
  return appendDecision(root, { at, kind: 'outcome', id, outcome, how } as unknown as DecisionRecord)
}

const fileOf = (root: string): string => join(root, 'decisions.jsonl')

export async function appendDecision(root: string, record: DecisionRecord): Promise<void> {
  const file = fileOf(root)
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, `${JSON.stringify(record)}\n`)
}

export async function readDecisions(root: string): Promise<DecisionRecord[]> {
  try {
    return (await readFile(fileOf(root), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as DecisionRecord]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

/** Asks the decision model; never throws (an error is part of the answer). */
export async function askDecider(url: string, question: { task: string; text: string; choices: DecisionChoice[] }, fetcher: typeof fetch = fetch, timeoutMs = 15_000): Promise<ModelAnswer> {
  const started = Date.now()
  try {
    const response = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(question), signal: AbortSignal.timeout(timeoutMs) })
    const body = (await response.json()) as { choice?: unknown; route?: unknown; confidence?: unknown }
    const choice = typeof body.choice === 'string' && question.choices.some((entry) => entry.id === body.choice) ? body.choice : null
    return {
      choice,
      route: body.route === 'auto' && choice !== null ? 'auto' : 'review',
      ...(typeof body.confidence === 'number' ? { confidence: body.confidence } : {}),
      ms: Date.now() - started,
    }
  } catch (err) {
    return { choice: null, route: 'review', error: (err as Error).message, ms: Date.now() - started }
  }
}


export interface DecisionSummary {
  kind: string
  total: number
  asked: number
  answered: number
  agreed: number
  disagreements: { at: string; text: string; rule: string; model: string }[]
  /** For decisions whose outcome is learnt later (`tier`): how often the rule and the model matched it. */
  outcomes?: { known: number; ruleRight: number; modelAnswered: number; modelRight: number; wrong: { at: string; text: string; model: string; outcome: string; how: string }[] }
}

export function summarizeDecisions(records: DecisionRecord[]): DecisionSummary[] {
  const byKind = new Map<string, DecisionRecord[]>()
  const outcomes = new Map<string, OutcomeRecord>()
  for (const record of records) {
    if (record.kind === 'outcome') {
      const outcome = record as unknown as OutcomeRecord
      if (!outcomes.has(outcome.id)) outcomes.set(outcome.id, outcome)
      continue
    }
    byKind.set(record.kind, [...(byKind.get(record.kind) ?? []), record])
  }
  return [...byKind.entries()].map(([kind, list]) => {
    const known = list.filter((record) => record.id && outcomes.has(record.id))
    const judged = known.filter((record) => record.model?.route === 'auto' && record.model.choice)
    const outcomeOf = (record: DecisionRecord) => outcomes.get(record.id as string) as OutcomeRecord
    const learnt = known.length
      ? {
          outcomes: {
            known: known.length,
            ruleRight: known.filter((record) => record.rule === outcomeOf(record).outcome).length,
            modelAnswered: judged.length,
            modelRight: judged.filter((record) => record.model?.choice === outcomeOf(record).outcome).length,
            wrong: judged
              .filter((record) => record.model?.choice !== outcomeOf(record).outcome)
              .slice(-10)
              .map((record) => ({ at: record.at, text: record.text.slice(0, 120), model: record.model?.choice ?? '', outcome: outcomeOf(record).outcome, how: outcomeOf(record).how })),
          },
        }
      : {}
    const asked = list.filter((record) => record.model && !record.model.error)
    const answered = asked.filter((record) => record.model?.route === 'auto' && record.model.choice)
    const agreed = answered.filter((record) => record.model?.choice === record.rule)
    return {
      kind,
      total: list.length,
      asked: asked.length,
      answered: answered.length,
      agreed: agreed.length,
      disagreements: answered
        .filter((record) => record.model?.choice !== record.rule)
        .slice(-10)
        .map((record) => ({ at: record.at, text: record.text.slice(0, 120), rule: record.rule, model: record.model?.choice ?? '' })),
      ...learnt,
    }
  })
}

/**
 * When the decision model may be trusted with a kind of decision (`tierDecider: "use"` for `tier`), measured, not
 * guessed. For a decision whose outcome is learnt later (`tier`): at least `MIN_SAMPLES` jobs with a known outcome; the
 * model sure (not abstaining) on at least 60% of them; right on at least 90% of those it was sure of; and no worse than
 * the rule on the same jobs. For a decision with no outcome (which pipeline): `MIN_SAMPLES` sure answers agreeing with
 * the rule 95% of the time. Until then it stays in shadow.
 */
export const READY = { minSamples: 50, minSure: 0.6, minRight: 0.9, minAgree: 0.95 }

export interface Readiness {
  kind: string
  ready: boolean
  /** What is measured so far, in words. */
  measured: string
  /** What is still missing, in words (empty when ready). */
  missing: string[]
}

export function decisionReadiness(summary: DecisionSummary): Readiness {
  const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '–')
  const missing: string[] = []
  if (summary.outcomes) {
    const learnt = summary.outcomes
    const sure = learnt.known ? learnt.modelAnswered / learnt.known : 0
    const right = learnt.modelAnswered ? learnt.modelRight / learnt.modelAnswered : 0
    const ruleRight = learnt.known ? learnt.ruleRight / learnt.known : 0
    if (learnt.known < READY.minSamples) missing.push(`${READY.minSamples - learnt.known} more jobs with a known outcome`)
    if (sure < READY.minSure) missing.push(`sure on ${pct(learnt.modelAnswered, learnt.known)} (needs ${READY.minSure * 100}%)`)
    if (right < READY.minRight) missing.push(`right on ${pct(learnt.modelRight, learnt.modelAnswered)} of its sure answers (needs ${READY.minRight * 100}%)`)
    if (learnt.modelAnswered && right < ruleRight) missing.push(`worse than the rule (${pct(learnt.ruleRight, learnt.known)})`)
    return { kind: summary.kind, ready: missing.length === 0, measured: `${learnt.known} jobs known; sure on ${pct(learnt.modelAnswered, learnt.known)}, right on ${pct(learnt.modelRight, learnt.modelAnswered)} of those; the rule was right on ${pct(learnt.ruleRight, learnt.known)}`, missing }
  }
  const agree = summary.answered ? summary.agreed / summary.answered : 0
  if (summary.answered < READY.minSamples) missing.push(`${READY.minSamples - summary.answered} more sure answers`)
  if (agree < READY.minAgree) missing.push(`agrees with the rule on ${pct(summary.agreed, summary.answered)} (needs ${READY.minAgree * 100}%)`)
  return { kind: summary.kind, ready: missing.length === 0, measured: `${summary.total} decisions; sure on ${summary.answered}, agreeing with the rule on ${pct(summary.agreed, summary.answered)}`, missing }
}
