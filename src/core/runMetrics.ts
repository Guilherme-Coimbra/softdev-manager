import { readFile } from 'node:fs/promises'
import type { IssueRef, Journal } from './journal'
import { transcriptPath } from './sessionUsage'
import type { RunMeta } from './status'

const keyOf = (ref: IssueRef): string => `${ref.owner}/${ref.repo}#${ref.number}`

/** What one session did, measured from its own stream or transcript. */
export interface RunMetrics {
  runId: string
  issue: string
  stage?: string
  kind: string
  model?: string
  startedAt: string
  /** Model calls (one per assistant message). */
  calls: number
  /** Context sent on the first and the last call, and the largest, in tokens (input + cache). */
  startContext: number
  endContext: number
  peakContext: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  costUsd?: number
  durationMs?: number
}

interface StreamLine {
  type?: string
  total_cost_usd?: number
  duration_ms?: number
  message?: {
    id?: string
    model?: string
    usage?: {
      input_tokens?: number
      output_tokens?: number
      cache_read_input_tokens?: number
      cache_creation_input_tokens?: number
    }
  }
}

/** Reads a stream.jsonl or a Claude session transcript. One call is written as several lines with the same message id; the last wins. */
export function measureStream(text: string): Omit<RunMetrics, 'runId' | 'issue' | 'kind' | 'startedAt' | 'stage'> {
  const byMessage = new Map<string, NonNullable<NonNullable<StreamLine['message']>['usage']>>()
  const order: string[] = []
  let model: string | undefined
  let costUsd: number | undefined
  let durationMs: number | undefined
  let anonymous = 0
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue
    let line: StreamLine
    try {
      line = JSON.parse(raw) as StreamLine
    } catch {
      continue
    }
    if (line.type === 'result') {
      if (typeof line.total_cost_usd === 'number') costUsd = line.total_cost_usd
      if (typeof line.duration_ms === 'number') durationMs = line.duration_ms
      continue
    }
    if (line.type !== 'assistant' || !line.message?.usage) continue
    const id = line.message.id ?? `anonymous-${anonymous++}`
    if (!byMessage.has(id)) order.push(id)
    byMessage.set(id, line.message.usage)
    if (line.message.model && line.message.model !== '<synthetic>') model = line.message.model
  }
  const contexts = order.map((id) => {
    const usage = byMessage.get(id)!
    return (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
  })
  const sum = (pick: (usage: NonNullable<NonNullable<StreamLine['message']>['usage']>) => number | undefined): number =>
    order.reduce((total, id) => total + (pick(byMessage.get(id)!) ?? 0), 0)
  return {
    ...(model ? { model } : {}),
    calls: order.length,
    startContext: contexts[0] ?? 0,
    endContext: contexts[contexts.length - 1] ?? 0,
    peakContext: contexts.length ? Math.max(...contexts) : 0,
    inputTokens: sum((usage) => usage.input_tokens),
    outputTokens: sum((usage) => usage.output_tokens),
    cacheReadTokens: sum((usage) => usage.cache_read_input_tokens),
    cacheCreationTokens: sum((usage) => usage.cache_creation_input_tokens),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  }
}

async function textOf(journal: Journal, run: RunMeta, ref?: { owner: string; repo: string; number: number }): Promise<string | undefined> {
  try {
    if (run.kind === 'headless' && ref) return await journal.readStream(ref, run.runId)
    const path = await transcriptPath(run.cwd, run.sessionId)
    return path ? await readFile(path, 'utf8') : undefined
  } catch {
    return undefined
  }
}

/** The newest runs first, each measured from its own stream or transcript. */
export async function collectRunMetrics(journal: Journal, limit: number): Promise<RunMetrics[]> {
  const candidates: { run: RunMeta; issue: string; ref?: { owner: string; repo: string; number: number } }[] = []
  for (const ref of await journal.listIssueRefs()) {
    for (const run of (await journal.listRuns(ref)).runs) candidates.push({ run, issue: keyOf(ref), ref })
  }
  for (const run of (await journal.listGenericRuns()).runs) candidates.push({ run, issue: run.name })
  candidates.sort((a, b) => Date.parse(b.run.startedAt) - Date.parse(a.run.startedAt))
  const out: RunMetrics[] = []
  for (const { run, issue, ref } of candidates) {
    if (out.length >= limit) break
    const text = await textOf(journal, run, ref)
    if (!text) continue
    const measured = measureStream(text)
    if (measured.calls === 0) continue
    out.push({
      runId: run.runId,
      issue,
      ...(run.stage ? { stage: run.stage } : {}),
      kind: run.kind,
      startedAt: run.startedAt,
      ...measured,
    })
  }
  return out
}
