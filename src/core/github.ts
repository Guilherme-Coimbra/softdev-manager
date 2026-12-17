import { execFileSync, spawn } from 'node:child_process'
import type { IssueDependency, Snapshot } from './status'

export interface RepoRef {
  owner: string
  name: string
}

export interface OpenIssue {
  number: number
  title: string
  labels: string[]
  url?: string
  /** Logins the issue is assigned to; empty when nobody has it. */
  assignees?: string[]
  /** Last change on the issue (a comment, a label...). */
  updatedAt?: string
}

export interface BoardItem {
  repo: string
  number: number
  state: string
  column: string
  /** The project's Scope and Priority fields for this item, when the project has them. */
  scope?: string
  priority?: string
}

export interface RepositorySummary {
  nameWithOwner: string
  owner: string
  name: string
  isPrivate: boolean
  description?: string
}

export type MergeMethod = 'merge' | 'squash' | 'rebase'

export interface PullRequestCheck {
  name: string
  state: 'success' | 'pending' | 'failure' | 'neutral' | 'skipped'
  /** When this run finished/updated; used to pick the latest run of a repeated check. */
  updatedAt?: string
}

export interface PullRequestClosingReference {
  owner: string
  repo: string
  number: number
}

export interface PullRequestSummary {
  number: number
  title: string
  url?: string
  state: string
  isDraft: boolean
  mergeable: string
  mergeStateStatus?: string
  reviewDecision?: string
  baseRefName?: string
  headRefName?: string
  updatedAt?: string
  mergedAt?: string
  body?: string
  /** Same-repo issues this PR closes, from GitHub's closing references. */
  closes?: PullRequestClosingReference[]
  /** The patch, fetched separately with `gh pr diff`. */
  diff?: string
  checks: PullRequestCheck[]
}

interface PullRequestJson {
  number?: unknown
  title?: unknown
  url?: unknown
  state?: unknown
  isDraft?: unknown
  mergeable?: unknown
  mergeStateStatus?: unknown
  reviewDecision?: unknown
  baseRefName?: unknown
  headRefName?: unknown
  updatedAt?: unknown
  mergedAt?: unknown
  body?: unknown
  statusCheckRollup?: unknown
  closingIssuesReferences?: unknown
}

function closingReferences(raw: unknown): PullRequestClosingReference[] {
  if (!Array.isArray(raw)) return []
  const out = new Map<string, PullRequestClosingReference>()
  for (const value of raw) {
    const ref = value as {
      number?: unknown
      repository?: {
        name?: unknown
        owner?: { login?: unknown }
        nameWithOwner?: unknown
      }
    }
    const repository = ref.repository
    let owner: string | undefined
    let repo: string | undefined
    if (repository && typeof repository.name === 'string' && typeof repository.owner?.login === 'string') {
      owner = repository.owner.login
      repo = repository.name
    } else if (repository && typeof repository.nameWithOwner === 'string') {
      const [nextOwner, nextRepo] = repository.nameWithOwner.split('/')
      owner = nextOwner
      repo = nextRepo
    }
    if (owner && repo && typeof ref.number === 'number' && ref.number > 0) {
      out.set(`${owner}/${repo}#${ref.number}`, { owner, repo, number: ref.number })
    }
  }
  return [...out.values()]
}

function pullRequestFromJson(parsed: PullRequestJson, fallbackNumber: number): PullRequestSummary {
  const closes = closingReferences(parsed.closingIssuesReferences)
  return {
    number: typeof parsed.number === 'number' ? parsed.number : fallbackNumber,
    title: typeof parsed.title === 'string' ? parsed.title : '',
    ...(typeof parsed.url === 'string' ? { url: parsed.url } : {}),
    state: typeof parsed.state === 'string' ? parsed.state : 'UNKNOWN',
    isDraft: parsed.isDraft === true,
    mergeable: typeof parsed.mergeable === 'string' ? parsed.mergeable : 'UNKNOWN',
    ...(typeof parsed.mergeStateStatus === 'string' ? { mergeStateStatus: parsed.mergeStateStatus } : {}),
    ...(typeof parsed.reviewDecision === 'string' ? { reviewDecision: parsed.reviewDecision } : {}),
    ...(typeof parsed.baseRefName === 'string' ? { baseRefName: parsed.baseRefName } : {}),
    ...(typeof parsed.headRefName === 'string' ? { headRefName: parsed.headRefName } : {}),
    ...(typeof parsed.updatedAt === 'string' ? { updatedAt: parsed.updatedAt } : {}),
    ...(typeof parsed.mergedAt === 'string' ? { mergedAt: parsed.mergedAt } : {}),
    ...(typeof parsed.body === 'string' ? { body: parsed.body } : {}),
    ...(closes.length > 0 ? { closes } : {}),
    checks: normalizeChecks(parsed.statusCheckRollup),
  }
}

export interface IssueContext {
  title: string
  body?: string
  url?: string
  updatedAt?: string
  comments: { body: string; createdAt: string }[]
}

export interface IssueStateSummary {
  title: string
  state: 'OPEN' | 'CLOSED'
  labels: string[]
  url?: string
}

function normalizeChecks(raw: unknown): PullRequestCheck[] {
  if (!Array.isArray(raw)) return []
  return raw.map((value) => {
    const check = value as {
      __typename?: string
      name?: string
      context?: string
      status?: string
      conclusion?: string
      state?: string
      startedAt?: string
      completedAt?: string
      createdAt?: string
      updatedAt?: string
    }
    const name = check.name ?? check.context ?? 'check'
    const updatedAt = check.completedAt ?? check.startedAt ?? check.updatedAt ?? check.createdAt
    const timestamp = updatedAt ? { updatedAt } : {}
    if (check.__typename === 'StatusContext' || check.state !== undefined) {
      const state = (check.state ?? '').toUpperCase()
      return {
        name,
        ...timestamp,
        state:
          state === 'SUCCESS' ? 'success' : state === 'NEUTRAL' ? 'neutral' : state === 'PENDING' ? 'pending' : 'failure',
      }
    }
    if ((check.status ?? '').toUpperCase() !== 'COMPLETED') return { name, ...timestamp, state: 'pending' }
    const conclusion = (check.conclusion ?? '').toUpperCase()
    return {
      name,
      ...timestamp,
      state:
        conclusion === 'SUCCESS'
          ? 'success'
          : conclusion === 'NEUTRAL'
            ? 'neutral'
            : conclusion === 'SKIPPED'
              ? 'skipped'
              : 'failure',
    }
  })
}

export interface GitHub {
  /** The authenticated GitHub login (`gh api user`). */
  viewer(): Promise<string>
  /** Organizations the authenticated user belongs to. */
  organizations(): Promise<string[]>
  /** Repositories the authenticated user can list for one owner. */
  repositories(owner: string): Promise<RepositorySummary[]>
  /** Title, body and update time for advisor analysis. */
  issueContext(ref: RepoRef, number: number): Promise<IssueContext>
  /** Pull request numbers linked through the issue's closing references. */
  linkedPullRequestNumbers(ref: RepoRef, number: number): Promise<number[]>
  /** Comments written on the item's open pull requests (conversation, reviews, inline), each marked with its PR. */
  pullRequestComments?(ref: RepoRef, number: number): Promise<{ body: string; createdAt: string; where: string }[]>
  /** The paths a pull request changes. */
  pullRequestFiles(ref: RepoRef, number: number): Promise<string[]>
  /** Pull requests merged since a date (YYYY-MM-DD), with their size. */
  mergedSince(ref: RepoRef, since: string): Promise<{ number: number; title: string; url: string; additions: number; deletions: number; mergedAt: string }[]>
  pullRequest(ref: RepoRef, number: number): Promise<PullRequestSummary>
  /** Recent pull requests with checks and closing references, in one call. */
  listPullRequests(ref: RepoRef, limit?: number): Promise<PullRequestSummary[]>
  pullRequestDiff(ref: RepoRef, number: number): Promise<string>
  /** Which merge methods the repository allows. */
  mergeMethods(ref: RepoRef): Promise<Record<MergeMethod, boolean>>
  mergePullRequest(ref: RepoRef, number: number, method?: MergeMethod): Promise<void>
  commentPullRequest(ref: RepoRef, number: number, body: string): Promise<void>
  repoIdentity(repoPath: string): Promise<string>
  snapshot(ref: RepoRef, number: number): Promise<Snapshot>
  /** Title, state and labels for every issue in a repository, in one call. */
  issueStates(ref: RepoRef): Promise<Record<number, IssueStateSummary>>
  /** Issue types by issue number (only issues that have one). */
  issueTypes(ref: RepoRef, state?: 'all' | 'open'): Promise<Record<number, string>>
  labelNames(ref: RepoRef): Promise<string[]>
  /** Direct sub-issues of an issue, as owner/repo#n (they can live in other repositories). */
  subIssues(ref: RepoRef, number: number): Promise<string[]>
  /** Open issues that have sub-issues: the candidates for a parent-issue scope. */
  parentCandidates(ref: RepoRef): Promise<{ number: number; title: string; subIssues: number }[]>
  issueTypeNames(owner: string): Promise<string[]>
  listOpenIssues(ref: RepoRef): Promise<OpenIssue[]>
  comment(ref: RepoRef, number: number, body: string): Promise<void>
  addLabel(ref: RepoRef, number: number, label: string): Promise<void>
  removeLabel(ref: RepoRef, number: number, label: string): Promise<void>
  /** Label changes of one issue, oldest first. */
  labelEvents(ref: RepoRef, number: number): Promise<{ at: string; event: 'labeled' | 'unlabeled'; label: string }[]>
  wipLimits(org: string, variable: string): Promise<Record<string, number>>
  wipBoard(org: string, project: number, statusField: string, fields?: { scope?: string; priority?: string }): Promise<BoardItem[]>
  /** Numbers of merged pull requests that closed this issue. */
  mergedPullRequests(ref: RepoRef, number: number): Promise<number[]>
  /** Native GitHub "blocked by" links for one issue. */
  blockedBy(ref: RepoRef, number: number): Promise<{ nodes: IssueDependency[]; truncated: boolean }>
}

/** A failed `gh` call: carries the stderr text and the command name, never the stdin body. */
export class GhError extends Error {
  readonly command: string
  readonly stderr: string

  constructor(command: string, stderr: string) {
    super(`gh ${command}: ${stderr}`)
    this.name = 'GhError'
    this.command = command
    this.stderr = stderr
  }
}

export const WIP_BOARD_QUERY = `query($org: String!, $project: Int!, $field: String!, $scopeField: String!, $priorityField: String!, $endCursor: String) {
  organization(login: $org) { projectV2(number: $project) { items(first: 100, after: $endCursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      content { ... on Issue { number state repository { nameWithOwner } } }
      status: fieldValueByName(name: $field) { ... on ProjectV2ItemFieldSingleSelectValue { name } }
      scope: fieldValueByName(name: $scopeField) { ... on ProjectV2ItemFieldSingleSelectValue { name } ... on ProjectV2ItemFieldTextValue { text } ... on ProjectV2ItemFieldNumberValue { number } ... on ProjectV2ItemFieldIterationValue { title } }
      priority: fieldValueByName(name: $priorityField) { ... on ProjectV2ItemFieldSingleSelectValue { name } ... on ProjectV2ItemFieldTextValue { text } ... on ProjectV2ItemFieldNumberValue { number } ... on ProjectV2ItemFieldIterationValue { title } }
    } } } } }`

export const MERGED_PRS_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { issue(number: $number) {
    closedByPullRequestsReferences(first: 10) { nodes { number state merged } }
  } } }`

export const LINKED_PRS_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { issue(number: $number) {
    closedByPullRequestsReferences(first: 10) { nodes { number } }
  } } }`

/** Comments on the item's open pull requests: conversation comments, review summaries and inline review comments. */
export const PR_COMMENTS_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { issue(number: $number) {
    closedByPullRequestsReferences(first: 5, includeClosedPrs: false) { nodes {
      number
      comments(last: 30) { nodes { body createdAt } }
      reviews(last: 20) { nodes { body createdAt comments(first: 20) { nodes { body createdAt path } } } }
    } }
  } } }`

export const BLOCKED_BY_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { issue(number: $number) {
    blockedBy(first: 100) {
      totalCount
      pageInfo { hasNextPage }
      nodes {
        number state url
        repository { nameWithOwner }
        closedByPullRequestsReferences(first: 10) { nodes { number state merged } }
      }
    }
  } } }`

/** Parses one or more concatenated JSON values (gh prints one per page). */
function parseJsonValues(text: string): unknown[] {
  const trimmed = text.trim()
  if (trimmed === '') return []
  try {
    return [JSON.parse(trimmed)]
  } catch {
    // fall through to the scanner
  }
  const values: unknown[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{' || char === '[') {
      if (depth === 0) start = i
      depth++
    } else if (char === '}' || char === ']') {
      depth--
      if (depth === 0 && start >= 0) {
        values.push(JSON.parse(trimmed.slice(start, i + 1)))
        start = -1
      }
    }
  }
  return values
}

interface GhJsonLabel {
  name?: string
}

/** A stuck `gh` must not stall the owner or worker forever. */
export const GH_TIMEOUT_MS = 30_000

/** The `gh` CLI behind the interface of SPEC §8. */
export class GhGitHub implements GitHub {
  constructor(
    private readonly ghPath: string,
    private readonly env: Record<string, string | undefined> = process.env,
    private readonly timeoutMs: number = GH_TIMEOUT_MS,
  ) {}

  private run(args: string[], options: { cwd?: string; input?: string } = {}): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.ghPath, args, {
        cwd: options.cwd,
        env: this.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const command = args.slice(0, 2).join(' ')
      let stdout = ''
      let stderr = ''
      let settled = false
      let killTimer: NodeJS.Timeout | undefined
      const finish = (): boolean => {
        if (settled) return false
        settled = true
        clearTimeout(timeout)
        if (killTimer) clearTimeout(killTimer)
        return true
      }
      const timeout = setTimeout(() => {
        if (!finish()) return
        reject(new GhError(command, `timed out after ${this.timeoutMs} ms`))
        child.kill('SIGTERM')
        killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000)
        killTimer.unref()
      }, this.timeoutMs)
      timeout.unref()
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString()
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })
      child.on('error', (err) => {
        if (finish()) reject(new GhError(command, err.message))
      })
      child.on('close', (code) => {
        if (!finish()) return
        if (code === 0) resolve(stdout)
        else reject(new GhError(command, stderr.trim()))
      })
      // `gh` can exit before reading stdin; that EPIPE must not become an unhandled error.
      child.stdin?.on('error', () => {})
      try {
        child.stdin?.end(options.input ?? '')
      } catch {
        // The child is already gone; its close/error handler reports the result.
      }
    })
  }

  async viewer(): Promise<string> {
    const out = await this.run(['api', 'user'])
    const parsed = JSON.parse(out) as { login?: string }
    if (!parsed.login) throw new GhError('api user', 'no login in the output')
    return parsed.login
  }

  async organizations(): Promise<string[]> {
    const out = await this.run(['api', '--paginate', 'user/orgs'])
    const logins = new Set<string>()
    for (const value of parseJsonValues(out)) {
      if (!Array.isArray(value)) continue
      for (const org of value as { login?: unknown }[]) {
        if (org && typeof org.login === 'string') logins.add(org.login)
      }
    }
    return [...logins].sort((a, b) => a.localeCompare(b))
  }

  async repositories(owner: string): Promise<RepositorySummary[]> {
    if (!/^[A-Za-z0-9_.-]+$/.test(owner)) throw new GhError('repo list', 'invalid owner')
    const out = await this.run(['repo', 'list', owner, '--limit', '500', '--json', 'nameWithOwner,isPrivate,description'])
    const parsed = JSON.parse(out) as { nameWithOwner?: unknown; isPrivate?: unknown; description?: unknown }[]
    const repos: RepositorySummary[] = []
    for (const repo of parsed) {
      if (typeof repo.nameWithOwner !== 'string') continue
      const [repoOwner, name] = repo.nameWithOwner.split('/')
      if (!repoOwner || !name) continue
      repos.push({
        nameWithOwner: repo.nameWithOwner,
        owner: repoOwner,
        name,
        isPrivate: repo.isPrivate === true,
        ...(typeof repo.description === 'string' && repo.description ? { description: repo.description } : {}),
      })
    }
    return repos.sort((a, b) => a.nameWithOwner.localeCompare(b.nameWithOwner))
  }

  async issueContext(ref: RepoRef, number: number): Promise<IssueContext> {
    const out = await this.run([
      'issue',
      'view',
      String(number),
      '-R',
      `${ref.owner}/${ref.name}`,
      '--json',
      'title,body,url,updatedAt,comments',
    ])
    const parsed = JSON.parse(out) as {
      title?: unknown
      body?: unknown
      url?: unknown
      updatedAt?: unknown
      comments?: { body?: unknown; createdAt?: unknown }[]
    }
    return {
      title: typeof parsed.title === 'string' ? parsed.title : '',
      ...(typeof parsed.body === 'string' ? { body: parsed.body } : {}),
      ...(typeof parsed.url === 'string' ? { url: parsed.url } : {}),
      ...(typeof parsed.updatedAt === 'string' ? { updatedAt: parsed.updatedAt } : {}),
      comments: (parsed.comments ?? [])
        .filter((comment): comment is { body: string; createdAt: string } =>
          typeof comment.body === 'string' && typeof comment.createdAt === 'string',
        )
        .map((comment) => ({ body: comment.body, createdAt: comment.createdAt })),
    }
  }

  async mergedSince(ref: RepoRef, since: string): Promise<{ number: number; title: string; url: string; additions: number; deletions: number; mergedAt: string }[]> {
    const out = await this.run(['pr', 'list', '-R', `${ref.owner}/${ref.name}`, '--state', 'merged', '--search', `merged:>=${since}`, '--limit', '100', '--json', 'number,title,url,additions,deletions,mergedAt'])
    const parsed = JSON.parse(out) as { number?: number; title?: string; url?: string; additions?: number; deletions?: number; mergedAt?: string }[]
    return parsed.map((pull) => ({ number: pull.number ?? 0, title: pull.title ?? '', url: pull.url ?? '', additions: pull.additions ?? 0, deletions: pull.deletions ?? 0, mergedAt: pull.mergedAt ?? '' }))
  }

  async pullRequestFiles(ref: RepoRef, number: number): Promise<string[]> {
    const out = await this.run(['pr', 'view', String(number), '-R', `${ref.owner}/${ref.name}`, '--json', 'files'])
    const parsed = JSON.parse(out) as { files?: { path?: string }[] }
    return (parsed.files ?? []).map((file) => file.path ?? '').filter((path) => path !== '')
  }

  async pullRequestComments(ref: RepoRef, number: number): Promise<{ body: string; createdAt: string; where: string }[]> {
    const out = await this.run(['api', 'graphql', '-f', `query=${PR_COMMENTS_QUERY}`, '-f', `owner=${ref.owner}`, '-f', `repo=${ref.name}`, '-F', `number=${number}`])
    type Note = { body?: unknown; createdAt?: unknown; path?: unknown; comments?: { nodes?: Note[] } }
    type Pull = { number?: unknown; comments?: { nodes?: Note[] }; reviews?: { nodes?: Note[] } }
    const found: { body: string; createdAt: string; where: string }[] = []
    for (const value of parseJsonValues(out)) {
      const pulls = (value as { data?: { repository?: { issue?: { closedByPullRequestsReferences?: { nodes?: Pull[] } } } } }).data?.repository?.issue
        ?.closedByPullRequestsReferences?.nodes
      for (const pull of pulls ?? []) {
        const add = (note: Note, where: string) => {
          if (typeof note.body !== 'string' || typeof note.createdAt !== 'string' || !note.body.trim()) return
          found.push({ body: note.body, createdAt: note.createdAt, where: `pull request #${String(pull.number)}${where}` })
        }
        for (const note of pull.comments?.nodes ?? []) add(note, '')
        for (const review of pull.reviews?.nodes ?? []) {
          add(review, ', review')
          for (const note of review.comments?.nodes ?? []) add(note, typeof note.path === 'string' ? `, ${note.path}` : ', review')
        }
      }
    }
    return found
  }

  async linkedPullRequestNumbers(ref: RepoRef, number: number): Promise<number[]> {
    const out = await this.run([
      'api',
      'graphql',
      '-f',
      `query=${LINKED_PRS_QUERY}`,
      '-f',
      `owner=${ref.owner}`,
      '-f',
      `repo=${ref.name}`,
      '-F',
      `number=${number}`,
    ])
    const numbers = new Set<number>()
    for (const value of parseJsonValues(out)) {
      const nodes = (value as {
        data?: { repository?: { issue?: { closedByPullRequestsReferences?: { nodes?: { number?: unknown }[] } } } }
      }).data?.repository?.issue?.closedByPullRequestsReferences?.nodes
      for (const node of nodes ?? []) {
        if (typeof node.number === 'number') numbers.add(node.number)
      }
    }
    return [...numbers].sort((a, b) => a - b)
  }

  async pullRequest(ref: RepoRef, number: number): Promise<PullRequestSummary> {
    const out = await this.run([
      'pr',
      'view',
      String(number),
      '-R',
      `${ref.owner}/${ref.name}`,
      '--json',
      'number,title,url,state,isDraft,mergeable,mergeStateStatus,reviewDecision,baseRefName,headRefName,updatedAt,mergedAt,statusCheckRollup,body,closingIssuesReferences',
    ])
    return pullRequestFromJson(JSON.parse(out) as PullRequestJson, number)
  }

  async listPullRequests(ref: RepoRef, limit = 30): Promise<PullRequestSummary[]> {
    const out = await this.run([
      'pr',
      'list',
      '-R',
      `${ref.owner}/${ref.name}`,
      '--state',
      'all',
      '--limit',
      String(limit),
      '--json',
      'number,title,url,state,isDraft,mergeable,mergeStateStatus,reviewDecision,baseRefName,headRefName,updatedAt,mergedAt,statusCheckRollup,body,closingIssuesReferences',
    ])
    const parsed = JSON.parse(out) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.map((value, index) => pullRequestFromJson(value as PullRequestJson, index + 1))
  }

  async pullRequestDiff(ref: RepoRef, number: number): Promise<string> {
    return this.run(['pr', 'diff', String(number), '-R', `${ref.owner}/${ref.name}`])
  }

  async mergeMethods(ref: RepoRef): Promise<Record<MergeMethod, boolean>> {
    const out = await this.run(['api', `repos/${ref.owner}/${ref.name}`])
    const parsed = JSON.parse(out) as {
      allow_merge_commit?: unknown
      allow_squash_merge?: unknown
      allow_rebase_merge?: unknown
    }
    return {
      merge: parsed.allow_merge_commit === true,
      squash: parsed.allow_squash_merge === true,
      rebase: parsed.allow_rebase_merge === true,
    }
  }

  async mergePullRequest(ref: RepoRef, number: number, method: MergeMethod = 'merge'): Promise<void> {
    await this.run(['pr', 'merge', String(number), '-R', `${ref.owner}/${ref.name}`, `--${method}`])
  }

  async commentPullRequest(ref: RepoRef, number: number, body: string): Promise<void> {
    await this.run(['pr', 'comment', String(number), '-R', `${ref.owner}/${ref.name}`, '--body-file', '-'], {
      input: body,
    })
  }

  async repoIdentity(repoPath: string): Promise<string> {
    // The checkout knows its repository: no network needed, so a GitHub outage does not stop a worker from starting.
    const local = repoFromRemote(repoPath)
    if (local) return local
    let out = ''
    for (let attempt = 0; ; attempt += 1) {
      try {
        out = await this.run(['repo', 'view', '--json', 'nameWithOwner'], { cwd: repoPath })
        break
      } catch (err) {
        if (attempt >= 3 || !/\b5\d\d\b|network|timed out|ECONNRESET|unreachable/i.test((err as Error).message)) throw err
        await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)))
      }
    }
    const parsed = JSON.parse(out) as { nameWithOwner?: string }
    if (!parsed.nameWithOwner) throw new GhError('repo view', 'no nameWithOwner in the output')
    return parsed.nameWithOwner
  }

  /** GitHub's issue type (Feature/Task/Bug); null when the repository has none. */
  async issueType(ref: RepoRef, number: number): Promise<string | undefined> {
    try {
      const out = await this.run(['api', `repos/${ref.owner}/${ref.name}/issues/${number}`, '--jq', '.type.name // empty'])
      const name = out.trim()
      return name || undefined
    } catch {
      return undefined
    }
  }

  /** Issue types for a repository in one paginated REST call (numbers are unique per repo). */
  async issueTypes(ref: RepoRef, state: 'all' | 'open' = 'all'): Promise<Record<number, string>> {
    try {
      const out = await this.run([
        'api',
        `repos/${ref.owner}/${ref.name}/issues?state=${state}&per_page=100`,
        '--paginate',
        '--jq',
        '.[] | [.number, (.type.name // "")] | @tsv',
      ])
      const types: Record<number, string> = {}
      for (const line of out.split(/\r?\n/)) {
        const [number, type] = line.split('\t')
        if (number && type) types[Number(number)] = type
      }
      return types
    } catch {
      return {}
    }
  }

  /** Every label of a repository, for the worker scope pickers. */
  async labelNames(ref: RepoRef): Promise<string[]> {
    const out = await this.run(['api', `repos/${ref.owner}/${ref.name}/labels?per_page=100`, '--paginate', '--jq', '.[].name'])
    return out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  }

  async subIssues(ref: RepoRef, number: number): Promise<string[]> {
    const out = await this.run([
      'api',
      `repos/${ref.owner}/${ref.name}/issues/${number}/sub_issues?per_page=100`,
      '--paginate',
      '--jq',
      '.[] | [.number, .repository_url] | @tsv',
    ])
    const refs: string[] = []
    for (const line of out.split(/\r?\n/)) {
      const [num, repoUrl] = line.split('\t')
      const repo = /repos\/([^/]+\/[^/]+)$/.exec(repoUrl ?? '')?.[1]
      if (num && repo) refs.push(`${repo}#${num}`)
    }
    return refs
  }

  async parentCandidates(ref: RepoRef): Promise<{ number: number; title: string; subIssues: number }[]> {
    const out = await this.run([
      'api',
      `repos/${ref.owner}/${ref.name}/issues?state=open&per_page=100`,
      '--paginate',
      '--jq',
      '.[] | select(.pull_request == null) | select((.sub_issues_summary.total // 0) > 0) | [.number, .title, .sub_issues_summary.total] | @tsv',
    ])
    return out
      .split(/\r?\n/)
      .map((line) => line.split('\t'))
      .filter((cols) => cols[0] && cols[1])
      .map(([number, title, total]) => ({ number: Number(number), title, subIssues: Number(total) }))
  }

  /** The issue types an organization defines (none for a personal account or without access). */
  async issueTypeNames(owner: string): Promise<string[]> {
    try {
      const out = await this.run(['api', `orgs/${owner}/issue-types`, '--jq', '.[].name'])
      return out.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    } catch {
      return []
    }
  }

  async snapshot(ref: RepoRef, number: number): Promise<Snapshot> {
    const out = await this.run([
      'issue',
      'view',
      String(number),
      '-R',
      `${ref.owner}/${ref.name}`,
      '--json',
      'number,title,state,url,labels,comments',
    ])
    const parsed = JSON.parse(out) as {
      number?: number
      title?: string
      state?: string
      url?: string
      labels?: GhJsonLabel[]
      comments?: { body?: string; createdAt?: string }[]
    }
    return {
      number: parsed.number ?? number,
      title: parsed.title,
      state: parsed.state === 'CLOSED' ? 'CLOSED' : 'OPEN',
      url: parsed.url,
      labels: (parsed.labels ?? []).map((label) => label.name ?? '').filter((name) => name !== ''),
      comments: (parsed.comments ?? []).map((comment) => ({
        body: comment.body ?? '',
        createdAt: comment.createdAt ?? '',
      })),
    }
  }

  async issueStates(ref: RepoRef): Promise<Record<number, IssueStateSummary>> {
    const out = await this.run([
      'issue',
      'list',
      '-R',
      `${ref.owner}/${ref.name}`,
      '--state',
      'all',
      '--limit',
      '1000',
      '--json',
      'number,title,state,labels,url',
    ])
    const parsed = JSON.parse(out) as {
      number?: number
      title?: string
      state?: string
      labels?: GhJsonLabel[]
      url?: string
    }[]
    const states: Record<number, IssueStateSummary> = {}
    for (const issue of parsed) {
      if (typeof issue.number !== 'number') continue
      states[issue.number] = {
        title: issue.title ?? '',
        state: issue.state === 'CLOSED' ? 'CLOSED' : 'OPEN',
        labels: (issue.labels ?? []).map((label) => label.name ?? '').filter((name) => name !== ''),
        ...(issue.url ? { url: issue.url } : {}),
      }
    }
    return states
  }

  async listOpenIssues(ref: RepoRef): Promise<OpenIssue[]> {
    const out = await this.run([
      'issue',
      'list',
      '-R',
      `${ref.owner}/${ref.name}`,
      '--state',
      'open',
      '--limit',
      '200',
      '--json',
      'number,title,labels,assignees,updatedAt',
    ])
    const parsed = JSON.parse(out) as { number?: number; title?: string; labels?: GhJsonLabel[]; url?: string; assignees?: { login?: string }[]; updatedAt?: string }[]
    return parsed.map((issue) => ({
      number: issue.number ?? 0,
      title: issue.title ?? '',
      labels: (issue.labels ?? []).map((label) => label.name ?? '').filter((name) => name !== ''),
      url: issue.url,
      assignees: (issue.assignees ?? []).map((entry) => entry.login ?? '').filter((login) => login !== ''),
      ...(issue.updatedAt ? { updatedAt: issue.updatedAt } : {}),
    }))
  }

  async comment(ref: RepoRef, number: number, body: string): Promise<void> {
    await this.run(['issue', 'comment', String(number), '-R', `${ref.owner}/${ref.name}`, '--body-file', '-'], {
      input: body,
    })
  }

  async addLabel(ref: RepoRef, number: number, label: string): Promise<void> {
    await this.run(['issue', 'edit', String(number), '-R', `${ref.owner}/${ref.name}`, '--add-label', label])
  }

  async removeLabel(ref: RepoRef, number: number, label: string): Promise<void> {
    await this.run(['issue', 'edit', String(number), '-R', `${ref.owner}/${ref.name}`, '--remove-label', label])
  }

  async labelEvents(ref: RepoRef, number: number): Promise<{ at: string; event: 'labeled' | 'unlabeled'; label: string }[]> {
    const out = await this.run([
      'api',
      `repos/${ref.owner}/${ref.name}/issues/${number}/timeline`,
      '--paginate',
      '--jq',
      '.[] | select(.event=="labeled" or .event=="unlabeled") | [.created_at, .event, .label.name] | @tsv',
    ])
    return out
      .split('\n')
      .map((line) => line.split('\t'))
      .filter((parts): parts is [string, 'labeled' | 'unlabeled', string] => parts.length === 3 && (parts[1] === 'labeled' || parts[1] === 'unlabeled'))
      .map(([at, event, label]) => ({ at, event, label }))
  }

  async wipLimits(org: string, variable: string): Promise<Record<string, number>> {
    const out = await this.run(['api', `orgs/${org}/actions/variables/${variable}`, '--jq', '.value'])
    let text = out.trim()
    if (text.startsWith('"') && text.endsWith('"')) text = JSON.parse(text) as string
    const parsed = JSON.parse(text) as Record<string, unknown>
    const limits: Record<string, number> = {}
    for (const [column, value] of Object.entries(parsed)) {
      if (typeof value === 'number') limits[column] = value
    }
    return limits
  }

  async wipBoard(org: string, project: number, statusField: string, fields: { scope?: string; priority?: string } = {}): Promise<BoardItem[]> {
    const out = await this.run([
      'api',
      'graphql',
      '--paginate',
      '-f',
      `query=${WIP_BOARD_QUERY}`,
      '-f',
      `org=${org}`,
      '-F',
      `project=${project}`,
      '-f',
      `field=${statusField}`,
      '-f',
      `scopeField=${fields.scope ?? 'Scope'}`,
      '-f',
      `priorityField=${fields.priority ?? 'Priority'}`,
    ])
    const items: BoardItem[] = []
    for (const value of parseJsonValues(out)) {
      const nodes = (value as { data?: { organization?: { projectV2?: { items?: { nodes?: unknown[] } } } } }).data
        ?.organization?.projectV2?.items?.nodes
      for (const node of nodes ?? []) {
        const typed = node as {
          content?: { number?: number; state?: string; repository?: { nameWithOwner?: string } } | null
          status?: { name?: string } | null
          scope?: { name?: string; text?: string; number?: number; title?: string } | null
          priority?: { name?: string; text?: string; number?: number; title?: string } | null
        }
        const valueOf = (field?: { name?: string; text?: string; number?: number; title?: string } | null): string | undefined => {
          const value = field?.name ?? field?.text ?? field?.title ?? (typeof field?.number === 'number' ? String(field.number) : undefined)
          return value ? value : undefined
        }
        if (!typed.content?.repository?.nameWithOwner) continue
        items.push({
          repo: typed.content.repository.nameWithOwner,
          number: typed.content.number ?? 0,
          state: typed.content.state ?? 'OPEN',
          column: typed.status?.name ?? '',
          ...(valueOf(typed.scope) ? { scope: valueOf(typed.scope) } : {}),
          ...(valueOf(typed.priority) ? { priority: valueOf(typed.priority) } : {}),
        })
      }
    }
    return items
  }

  async mergedPullRequests(ref: RepoRef, number: number): Promise<number[]> {
    const out = await this.run([
      'api', 'graphql',
      '-f', `query=${MERGED_PRS_QUERY}`,
      '-f', `owner=${ref.owner}`,
      '-f', `repo=${ref.name}`,
      '-F', `number=${number}`,
    ])
    const parsed = JSON.parse(out) as {
      data?: { repository?: { issue?: { closedByPullRequestsReferences?: { nodes?: { number?: number; merged?: boolean }[] } } } }
    }
    return (parsed.data?.repository?.issue?.closedByPullRequestsReferences?.nodes ?? [])
      .filter((node) => node.merged === true && typeof node.number === 'number')
      .map((node) => node.number as number)
  }

  async blockedBy(ref: RepoRef, number: number): Promise<{ nodes: IssueDependency[]; truncated: boolean }> {
    const out = await this.run([
      'api', 'graphql',
      '-f', `query=${BLOCKED_BY_QUERY}`,
      '-f', `owner=${ref.owner}`,
      '-f', `repo=${ref.name}`,
      '-F', `number=${number}`,
    ])
    const parsed = JSON.parse(out) as {
      data?: {
        repository?: {
          issue?: {
            blockedBy?: {
              pageInfo?: { hasNextPage?: boolean }
              nodes?: {
                number?: number
                state?: string
                url?: string
                repository?: { nameWithOwner?: string } | null
                closedByPullRequestsReferences?: { nodes?: { number?: number; merged?: boolean }[] } | null
              }[]
            }
          }
        }
      }
    }
    const connection = parsed.data?.repository?.issue?.blockedBy
    const nodes: IssueDependency[] = []
    for (const node of connection?.nodes ?? []) {
      if (typeof node.number !== 'number') continue
      const repo = node.repository?.nameWithOwner ?? `${ref.owner}/${ref.name}`
      const state = node.state === 'CLOSED' ? 'CLOSED' : 'OPEN'
      const mergedPullRequests = (node.closedByPullRequestsReferences?.nodes ?? [])
        .filter((pull) => pull.merged === true && typeof pull.number === 'number')
        .map((pull) => pull.number as number)
      nodes.push({
        ref: `${repo}#${node.number}`,
        state,
        resolved: state === 'CLOSED' || mergedPullRequests.length > 0,
        ...(node.url ? { url: node.url } : {}),
        ...(mergedPullRequests.length > 0 ? { mergedPullRequests } : {}),
      })
    }
    return { nodes, truncated: connection?.pageInfo?.hasNextPage === true }
  }
}

/** `owner/name` from the checkout's `origin` remote (github.com, https or ssh), without the network. */
export function repoFromRemote(repoPath: string): string | undefined {
  try {
    const url = execFileSync('git', ['-C', repoPath, 'remote', 'get-url', 'origin'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim()
    const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url)
    return match ? `${match[1]}/${match[2]}` : undefined
  } catch {
    return undefined
  }
}
