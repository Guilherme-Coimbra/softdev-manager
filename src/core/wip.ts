import type { WipConfig, Stage } from './config'
import type { GitHub } from './github'
import type { IssueRef } from './journal'

export interface WipLiveRun {
  issue: IssueRef
  /** The column the run's stage enters, when its pipeline defines one. */
  entersColumn?: string
}

export interface WipCheckRequest {
  wip: WipConfig
  stage: Stage
  issue: IssueRef
  /** This tool's live runs, so in-flight work counts against a column's limit. */
  liveRuns: WipLiveRun[]
}

export interface WipCheckResult {
  allowed: boolean
  reason?: string
  warning?: string
}

const LIMITS_CACHE_MS = 5 * 60_000

const repoKey = (issue: IssueRef): string => `${issue.owner}/${issue.repo}`

/**
 * The advisory WIP pre-check of §7.6: read the column limits (cached five
 * minutes) and the board, count the open issue in the column plus this tool's
 * runs heading there, and pass unless the column is full. When the limits or the
 * board cannot be read it passes with a warning: the session checks for itself.
 */
export class WipChecker {
  private readonly limits = new Map<string, { at: number; value: Record<string, number> }>()

  constructor(
    private readonly github: GitHub,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async check(request: WipCheckRequest): Promise<WipCheckResult> {
    const column = request.stage.entersColumn
    if (!column) return { allowed: true }

    let limits: Record<string, number>
    try {
      limits = await this.readLimits(request.wip.org, request.wip.limitsVariable)
    } catch (err) {
      return {
        allowed: true,
        warning: `WIP limits unreadable: ${(err as Error).message} (grant admin:org: gh auth refresh -h github.com -s admin:org,read:project)`,
      }
    }

    let board: Awaited<ReturnType<GitHub['wipBoard']>>
    try {
      board = await this.github.wipBoard(request.wip.org, request.wip.project, request.wip.statusField)
    } catch (err) {
      return {
        allowed: true,
        warning: `WIP board unreadable: ${(err as Error).message} (grant read:project: gh auth refresh -h github.com -s read:project)`,
      }
    }

    const inColumn = (issue: IssueRef): boolean =>
      board.some((item) => item.repo === repoKey(issue) && item.number === issue.number && item.column === column)

    if (inColumn(request.issue)) return { allowed: true }

    let count = board.filter((item) => item.column === column && item.state === 'OPEN').length
    for (const live of request.liveRuns) {
      if (live.entersColumn !== column) continue
      if (!inColumn(live.issue)) count += 1
    }

    const limit = limits[column]
    if (limit === undefined) return { allowed: true }
    if (count < limit) return { allowed: true }
    return { allowed: false, reason: `${column} is at its limit (${count}/${limit})` }
  }

  private async readLimits(org: string, variable: string): Promise<Record<string, number>> {
    const cacheKey = `${org}/${variable}`
    const cached = this.limits.get(cacheKey)
    const now = this.clock().getTime()
    if (cached && now - cached.at < LIMITS_CACHE_MS) return cached.value
    const value = await this.github.wipLimits(org, variable)
    this.limits.set(cacheKey, { at: now, value })
    return value
  }
}
