import type { Stage } from './config'
import type { RunMeta } from './status'

/**
 * Who runs a stage of an item. The company's rule: a change is reviewed by someone other than
 * its author. The pipeline file says which stages are reviews and what each reviews (`reviews`); the app sees who did
 * each stage from its own sessions (all holders share one GitHub account, so GitHub cannot tell).
 */

/** The name a stage session worked under: its role brief's `Name:` line; a resumed session keeps its first run's. */
export function runActor(run: RunMeta, runs: RunMeta[]): string | undefined {
  let current: RunMeta | undefined = run
  for (let hop = 0; current && hop < 20; hop++) {
    const name = current.prompt?.match(/^Name: *(.+)$/m)?.[1]?.trim()
    if (name) return name
    const previous: string | undefined = current.resumeOf
    current = previous ? runs.find((entry) => entry.runId === previous) : undefined
  }
  return undefined
}

export const sameName = (a: string | undefined, b: string | undefined): boolean => Boolean(a && b && a.toLowerCase() === b.toLowerCase())

/** Who did these stages of the item: sessions of them that did not decline, newest first, each name once. */
export function actorsOf(stageNames: string[], runs: RunMeta[]): string[] {
  const wanted = new Set(stageNames.map((name) => name.toLowerCase()))
  const names: string[] = []
  for (const run of [...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt))) {
    if (run.kind !== 'headless' || !run.stage || !wanted.has(run.stage.toLowerCase()) || run.outcome === 'declined') continue
    const name = runActor(run, runs)
    if (name && !names.some((seen) => sameName(seen, name))) names.push(name)
  }
  return names
}

export interface RunnerCandidate {
  /** Worker id. */
  worker: string
  /** The name its sessions work under. */
  name: string
  /** Items it holds or was asked to take. */
  load: number
}

export type RunnerChoice = { to: RunnerCandidate; reason: string } | { nobody: string } | undefined

/**
 * Whether the holder runs `stage`, or who does instead:
 * - a review the holder may not do (it did the work reviewed): another Contributor who did not, preferring one who
 *   reviewed this item before, then the least loaded; `nobody` when there is none;
 * - a work stage of an item whose work the holder reviewed: whoever did the item's work before (this stage first), when
 *   they can, so the reviewer does not become an author;
 * - otherwise undefined: the holder runs it.
 */
export function stageRunner(stage: Stage, stages: Stage[], runs: RunMeta[], holder: string, candidates: RunnerCandidate[]): RunnerChoice {
  const others = candidates.filter((candidate) => !sameName(candidate.name, holder))
  if (stage.reviews?.length) {
    const authors = actorsOf(stage.reviews, runs)
    if (!authors.some((author) => sameName(author, holder))) return undefined
    const allowed = others.filter((candidate) => !authors.some((author) => sameName(author, candidate.name)))
    const reviewedBefore = actorsOf(stages.filter((entry) => entry.reviews?.length).map((entry) => entry.name), runs)
    const pick =
      allowed.find((candidate) => reviewedBefore.some((name) => sameName(name, candidate.name))) ??
      [...allowed].sort((a, b) => a.load - b.load || a.name.localeCompare(b.name))[0]
    return pick
      ? { to: pick, reason: `${holder} did the work it reviews` }
      : { nobody: `${holder} did the work it reviews and no other Contributor of the team who did not is available` }
  }
  // One author per item: a holder who reviewed any of the item's work does not do its next work stage; whoever did
  // the item's work before does (Test by one, its review by the other, then Implement by the first), so a reviewer is
  // left for every review, the final one included.
  const reviewStages = stages.filter((entry) => entry.reviews?.length).map((entry) => entry.name)
  if (!reviewStages.length || !actorsOf(reviewStages, runs).some((name) => sameName(name, holder))) return undefined
  const workStages = stages.filter((entry) => !entry.reviews?.length).map((entry) => entry.name)
  const ownStageFirst = [...actorsOf([stage.name], runs), ...actorsOf(workStages, runs)]
  for (const name of ownStageFirst) {
    const back = others.find((candidate) => sameName(candidate.name, name))
    if (back) return { to: back, reason: `${holder} reviewed this item's work; ${back.name} did its work before` }
  }
  return undefined
}
