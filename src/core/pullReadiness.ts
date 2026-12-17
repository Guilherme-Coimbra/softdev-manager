import type { PullRequestCheck, PullRequestSummary, RepoRef } from './github'

export type ReadinessState =
  | 'merged'
  | 'closed'
  | 'draft'
  | 'conflict'
  | 'changes-requested'
  | 'checks-failing'
  | 'checks-pending'
  | 'review-required'
  | 'behind'
  | 'follow-ups-missing'
  | 'follow-ups-open'
  | 'no-checks'
  | 'blocked'
  | 'unknown'
  | 'ready'

export interface Readiness {
  state: ReadinessState
  shortLabel: string
  label: string
  detail: string
  tone: 'ok' | 'warn' | 'bad' | 'review' | 'muted'
  ready: boolean
}

export interface ChecksSummary {
  total: number
  passing: number
  failing: number
  pending: number
  skipped: number
  failingNames: string[]
  label: string
  tone: 'ok' | 'warn' | 'bad'
}

export interface FollowUpItem {
  text: string
  checked: boolean
}

export interface FollowUpsSummary {
  present: boolean
  none: boolean
  passed: boolean
  unticked: number
  ticked: number
  items: FollowUpItem[]
  truncated: boolean
  label: string
  tone: 'ok' | 'warn' | 'muted'
}

export interface PullRequestView {
  number: number
  title: string
  url: string
  state: string
  isDraft: boolean
  mergeable: string
  mergeStateStatus?: string
  reviewDecision?: string
  baseRefName?: string
  headRefName?: string
  updatedAt?: string
  mergedAt?: string
  readiness: Readiness
  checks: ChecksSummary
  followUps: FollowUpsSummary
}

export interface IssuePullsView {
  issue: string
  pullRequests: PullRequestView[]
  primary: PullRequestView | null
  readiness: Readiness | null
  multiple: boolean
  openCount: number
  followUpsOpen: number
  missingFollowUps: boolean
}

/** A repeated check name often carries an older failure and a newer success; only the latest counts. */
export function latestChecks(checks: PullRequestCheck[]): PullRequestCheck[] {
  const byName = new Map<string, { check: PullRequestCheck; index: number }>()
  checks.forEach((check, index) => {
    const current = byName.get(check.name)
    if (!current) {
      byName.set(check.name, { check, index })
      return
    }
    const next = Date.parse(check.updatedAt ?? '')
    const previous = Date.parse(current.check.updatedAt ?? '')
    if (!Number.isNaN(next) && !Number.isNaN(previous)) {
      if (next >= previous) byName.set(check.name, { check, index })
    } else if (index > current.index) {
      byName.set(check.name, { check, index })
    }
  })
  return [...byName.values()].map((entry) => entry.check)
}

/**
 * Mirrors the repository gate: an exact `## Follow-ups` heading, ending at the
 * next Markdown heading. `- [ ]` is unticked and `- [x]` is ticked.
 */
export function parseFollowUps(body: string | undefined): FollowUpsSummary {
  const all: FollowUpItem[] = []
  let present = false
  let inSection = false
  let none = false
  for (const line of (body ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const heading = /^(#{1,6})\s+(.*?)\s*$/.exec(line)
    if (heading) {
      if (!present && heading[2] === 'Follow-ups') {
        present = true
        inSection = true
        continue
      }
      if (inSection) break
      continue
    }
    if (!inSection) continue
    if (/^\s*None\.?\s*$/i.test(line)) {
      none = true
      continue
    }
    const item = /^\s*[-*]\s+\[([ xX])\]\s*(.*)$/.exec(line)
    if (!item) continue
    const text = item[2].trim().replace(/\[([^\]]+)\]\((?:https?:\/\/)[^)]+\)/g, '$1')
    all.push({
      checked: item[1].toLowerCase() === 'x',
      text: text.length > 240 ? `${text.slice(0, 239)}…` : text,
    })
  }
  const unticked = all.filter((item) => !item.checked).length
  const ticked = all.length - unticked
  const passed = present && unticked === 0
  const label = !present ? 'missing' : unticked > 0 ? `${unticked} open` : ticked > 0 ? `${ticked} done` : 'none'
  const tone: FollowUpsSummary['tone'] = !present ? 'warn' : unticked > 0 ? 'warn' : ticked > 0 ? 'ok' : 'muted'
  return {
    present,
    none,
    passed,
    unticked,
    ticked,
    items: all.slice(0, 50),
    truncated: all.length > 50,
    label,
    tone,
  }
}

export function checksSummary(checks: PullRequestCheck[]): ChecksSummary {
  const latest = latestChecks(checks)
  const failing = latest.filter((check) => check.state === 'failure')
  const pending = latest.filter((check) => check.state === 'pending')
  const skipped = latest.filter((check) => check.state === 'skipped')
  const passing = latest.filter((check) => check.state === 'success' || check.state === 'neutral').length
  const total = latest.length
  const tone: ChecksSummary['tone'] = failing.length > 0 ? 'bad' : pending.length > 0 || total === 0 ? 'warn' : 'ok'
  const label =
    total === 0
      ? 'no checks'
      : failing.length > 0
        ? `${failing.length} failing`
        : pending.length > 0
          ? `${pending.length} pending`
          : `${passing + skipped.length}/${total} green`
  return {
    total,
    passing,
    failing: failing.length,
    pending: pending.length,
    skipped: skipped.length,
    failingNames: failing.slice(0, 5).map((check) => check.name),
    label,
    tone,
  }
}

function readiness(
  state: ReadinessState,
  shortLabel: string,
  label: string,
  detail: string,
  tone: Readiness['tone'],
): Readiness {
  return { state, shortLabel, label, detail, tone, ready: state === 'ready' }
}

export function readinessFor(
  pr: PullRequestSummary,
  checks: ChecksSummary,
  followUps: FollowUpsSummary,
): Readiness {
  if (pr.state === 'MERGED') return readiness('merged', 'merged', 'Merged', 'The pull request is merged.', 'muted')
  if (pr.state === 'CLOSED') return readiness('closed', 'closed', 'Closed', 'The pull request closed without merging.', 'muted')
  if (pr.state === 'UNKNOWN') return readiness('unknown', 'unknown', 'Checking', 'GitHub has not reported the pull request state yet.', 'warn')
  if (pr.isDraft) return readiness('draft', 'draft', 'Draft', 'A draft pull request is not ready for review.', 'muted')
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') {
    return readiness('conflict', 'conflict', 'Merge conflict', `The branch conflicts with ${pr.baseRefName ?? 'the base branch'}.`, 'bad')
  }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    return readiness('changes-requested', 'changes', 'Changes requested', 'A review requested changes.', 'bad')
  }
  if (checks.failing > 0) {
    const names = checks.failingNames.length > 0 ? `: ${checks.failingNames.join(', ')}` : ''
    return readiness('checks-failing', 'failing', 'Checks failing', `Failing checks${names}.`, 'bad')
  }
  if (checks.pending > 0) {
    return readiness('checks-pending', 'pending', 'Checks running', 'Checks are still running.', 'warn')
  }
  if (pr.reviewDecision === 'REVIEW_REQUIRED') {
    return readiness('review-required', 'review', 'Review needed', 'A review is required before merging.', 'review')
  }
  if (pr.mergeStateStatus === 'BEHIND') {
    return readiness('behind', 'behind', 'Behind base', `The branch is behind ${pr.baseRefName ?? 'the base branch'}.`, 'warn')
  }
  if (!followUps.present) {
    return readiness(
      'follow-ups-missing',
      'follow-ups',
      'Follow-ups missing',
      'The PR body has no Follow-ups section; the repository gate blocks this.',
      'warn',
    )
  }
  if (followUps.unticked > 0) {
    return readiness(
      'follow-ups-open',
      'follow-ups',
      'Follow-ups open',
      `${followUps.unticked} follow-up${followUps.unticked === 1 ? '' : 's'} still open.`,
      'warn',
    )
  }
  if (checks.total === 0) {
    return readiness('no-checks', 'no checks', 'No checks', 'No checks reported; the merge gate requires at least one green check.', 'warn')
  }
  if (pr.mergeable === 'UNKNOWN' || pr.mergeStateStatus === 'UNKNOWN' || pr.mergeStateStatus === 'HAS_HOOKS') {
    return readiness('unknown', 'unknown', 'Checking', 'GitHub has not computed mergeability yet.', 'warn')
  }
  if (pr.mergeStateStatus === 'BLOCKED' || pr.mergeStateStatus === 'UNSTABLE') {
    return readiness('blocked', 'blocked', 'Blocked', 'Merge is blocked by repository rules.', 'bad')
  }
  return readiness('ready', 'ready', 'Ready to merge', 'Checks, review and Follow-ups are clear.', 'ok')
}

function prUrl(pr: PullRequestSummary, repo: RepoRef): string {
  return pr.url ?? `https://github.com/${repo.owner}/${repo.name}/pull/${pr.number}`
}

export function buildPullRequestView(pr: PullRequestSummary, repo: RepoRef): PullRequestView {
  const checks = checksSummary(pr.checks)
  let followUps = parseFollowUps(pr.body)
  if (pr.state !== 'OPEN' && !followUps.present) followUps = { ...followUps, tone: 'muted' }
  return {
    number: pr.number,
    title: pr.title,
    url: prUrl(pr, repo),
    state: pr.state,
    isDraft: pr.isDraft,
    mergeable: pr.mergeable,
    ...(pr.mergeStateStatus ? { mergeStateStatus: pr.mergeStateStatus } : {}),
    ...(pr.reviewDecision ? { reviewDecision: pr.reviewDecision } : {}),
    ...(pr.baseRefName ? { baseRefName: pr.baseRefName } : {}),
    ...(pr.headRefName ? { headRefName: pr.headRefName } : {}),
    ...(pr.updatedAt ? { updatedAt: pr.updatedAt } : {}),
    ...(pr.mergedAt ? { mergedAt: pr.mergedAt } : {}),
    readiness: readinessFor(pr, checks, followUps),
    checks,
    followUps,
  }
}

function stripCode(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`]*`/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
}

/**
 * The PR's same-repo closing references win. Otherwise accept a closing keyword
 * in the body or an issue-number branch prefix such as `41-deliver-to-...`.
 */
export function linkedIssueKeys(pr: PullRequestSummary, repo: RepoRef): string[] {
  const closes = (pr.closes ?? []).filter(
    (ref) => ref.owner === repo.owner && ref.repo === repo.name && ref.number > 0,
  )
  if (closes.length > 0) return [...new Set(closes.map((ref) => `${ref.owner}/${ref.repo}#${ref.number}`))]

  const keys = new Set<string>()
  const body = stripCode(pr.body ?? '')
  for (const match of body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+(?:([\w.-]+)\/([\w.-]+))?#(\d+)\b/gi)) {
    const owner = match[1] ?? repo.owner
    const name = match[2] ?? repo.name
    if (owner === repo.owner && name === repo.name) keys.add(`${owner}/${name}#${match[3]}`)
  }
  for (const match of body.matchAll(/https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)/gi)) {
    const owner = match[1]
    const name = match[2]
    if (owner === repo.owner && name === repo.name) keys.add(`${owner}/${name}#${match[3]}`)
  }
  if (keys.size > 0) return [...keys]

  const head = /^(?:[A-Za-z]+[/-])?(?:issue[-/])?(\d+)(?:[-/]|$)/.exec(pr.headRefName ?? '')
  return head ? [`${repo.owner}/${repo.name}#${head[1]}`] : []
}

const PR_RANK: Record<string, number> = { OPEN: 3, MERGED: 2, CLOSED: 1 }

function comparePullRequests(a: PullRequestView, b: PullRequestView): number {
  const rank = (PR_RANK[a.state] ?? 0) - (PR_RANK[b.state] ?? 0)
  if (rank !== 0) return -rank
  const aTime = Date.parse(a.updatedAt ?? a.mergedAt ?? '')
  const bTime = Date.parse(b.updatedAt ?? b.mergedAt ?? '')
  if (!Number.isNaN(aTime) && !Number.isNaN(bTime) && aTime !== bTime) return bTime - aTime
  return b.number - a.number
}

export function buildIssuePullsView(issue: string, pullRequests: PullRequestSummary[], repo: RepoRef): IssuePullsView {
  const views = pullRequests.map((pr) => buildPullRequestView(pr, repo)).sort(comparePullRequests)
  const primary = views[0] ?? null
  return {
    issue,
    pullRequests: views,
    primary,
    readiness: primary?.readiness ?? null,
    multiple: views.length > 1,
    openCount: views.filter((pr) => pr.state === 'OPEN').length,
    followUpsOpen: primary?.followUps.unticked ?? 0,
    missingFollowUps: primary?.state === 'OPEN' && !primary.followUps.present,
  }
}
