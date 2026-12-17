import type { IssueStatus, TimelineEntry } from './status'

/**
 * Whether all the work has stopped: no stage session runs, none started for `quietMs`, and yet items are open. Then
 * the app says what each item waits on, so someone can move it.
 */
export const STALL_QUIET_MS = 2 * 60 * 60 * 1000

export interface StallView {
  key: string
  status: IssueStatus
  timeline: TimelineEntry[]
  tracked: boolean
}

export function stallReport(views: StallView[], now: number, quietMs = STALL_QUIET_MS): string[] | undefined {
  const stageRuns = views.flatMap((view) => view.timeline.filter((entry) => entry.kind === 'headless' || entry.kind === undefined))
  if (stageRuns.some((entry) => entry.running)) return undefined
  const lastStart = Math.max(0, ...stageRuns.map((entry) => Date.parse(entry.startedAt)))
  // No session ever ran (a new setup): nothing to compare with.
  if (!lastStart || now - lastStart < quietMs) return undefined
  const open = views.filter((view) => view.tracked && view.status.status !== 'closed' && view.status.status !== 'elsewhere')
  if (!open.length) return undefined
  return open.map((view) => {
    const why = view.status.reason ?? view.status.message ?? (view.status.waitingLabel ? `label ${view.status.waitingLabel}` : '')
    return `${view.key}: ${view.status.status}${view.status.stage ? ` at ${view.status.stage}` : ''}${why ? ` (${why})` : ''}`
  })
}
