import type { AuditEvent } from './audit'

/**
 * The app's daily health line in its own channel: what went wrong in the last 24 hours, counted
 * from the audit log, so a problem that fixed itself is still seen. All zero is said in one short line.
 */
export const HEALTH_COUNTS: { label: string; types: string[] }[] = [
  { label: 'replies found late by the safety net', types: ['escalation.answer-found'] },
  { label: 'slow Slack messages', types: ['slack.slow'] },
  { label: 'loops held', types: ['issue.loop-held'] },
  { label: 'stalls', types: ['work.stalled'] },
  { label: 'checks over 10 min', types: ['owner.lock-overdue'] },
  { label: 'stages declined 3 times', types: ['stage.declined-thrice'] },
  { label: 'memory guard acted', types: ['memory.low', 'memory.freed'] },
  { label: 'disk guard acted', types: ['disk.low', 'disk.critical', 'disk.cleaned'] },
]

export function healthLine(events: AuditEvent[], now: number, waitingSlack = 0): { text: string; problems: number } {
  const since = now - 24 * 60 * 60 * 1000
  const recent = events.filter((event) => Date.parse(event.at) >= since)
  const counts = HEALTH_COUNTS.map((entry) => ({ label: entry.label, count: recent.filter((event) => entry.types.includes(event.type)).length }))
  const woken = recent.filter((event) => event.type === 'issue.woken').length
  const problems = counts.reduce((sum, entry) => sum + entry.count, 0) + waitingSlack
  const found = counts.filter((entry) => entry.count > 0).map((entry) => `${entry.label} ${entry.count}`)
  if (waitingSlack) found.push(`Slack requests waiting now ${waitingSlack}`)
  const text = problems
    ? `Health, last 24 h: ${found.join(' · ')}. Comments delivered to waiting stages: ${woken}.`
    : `Health, last 24 h: nothing went wrong. Comments delivered to waiting stages: ${woken}.`
  return { text, problems }
}

/** Whether the daily line is due: once a day, at or after `hourUtc`, and not yet posted that day. */
export function healthDue(now: Date, hourUtc: number, lastDay: string | undefined): boolean {
  return now.getUTCHours() >= hourUtc && now.toISOString().slice(0, 10) !== lastDay
}
