import { access, copyFile, readdir, rename, rm, stat, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { auditArchiveName, auditPath } from './audit'

/** Rotate a log before it reaches this size; the console refresh keeps its own files small. */
export const LOG_ROTATE_BYTES = 5 * 1024 * 1024
export const LOG_ARCHIVES_KEPT = 3

/**
 * The audit file is append-only history, so it rotates far later than logs. Once it passes
 * this size the owner renames it to `events-<UTC>.jsonl` and `readAudit` reads the archives.
 */
export const AUDIT_ROTATE_BYTES = 64 * 1024 * 1024

export interface HousekeepingOptions {
  maxLogBytes?: number
  keepLogArchives?: number
  maxAuditBytes?: number
  now?: () => Date
}

export interface HousekeepingResult {
  rotatedLogs: string[]
  rotatedAudit?: string
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * Rotate oversized files under the journal root. Logs are copied then truncated because their
 * writers hold an append-mode file descriptor and would otherwise keep writing to the renamed
 * inode. The audit file is opened per append, so it is renamed and recreated by the next write.
 */
export async function runHousekeeping(
  root: string,
  options: HousekeepingOptions = {},
): Promise<HousekeepingResult> {
  const maxLogBytes = options.maxLogBytes ?? LOG_ROTATE_BYTES
  const keep = Math.max(1, options.keepLogArchives ?? LOG_ARCHIVES_KEPT)
  const maxAuditBytes = options.maxAuditBytes ?? AUDIT_ROTATE_BYTES
  const result: HousekeepingResult = { rotatedLogs: [] }

  const logsDir = join(root, 'logs')
  try {
    const names = (await readdir(logsDir)).filter((name) => name.endsWith('.log')).sort()
    for (const name of names) {
      const file = join(logsDir, name)
      try {
        if ((await stat(file)).size <= maxLogBytes) continue
        await rm(`${file}.${keep}`, { force: true })
        for (let index = keep - 1; index >= 1; index -= 1) {
          try {
            await rename(`${file}.${index}`, `${file}.${index + 1}`)
          } catch {
            // no archive at that depth yet
          }
        }
        await copyFile(file, `${file}.1`)
        await truncate(file, 0)
        result.rotatedLogs.push(name)
      } catch {
        // a file removed between readdir and stat is not an error
      }
    }
  } catch {
    // no logs directory yet
  }

  const live = auditPath(root)
  try {
    if ((await stat(live)).size > maxAuditBytes) {
      const stamp = auditArchiveName((options.now ?? (() => new Date()))())
      const base = stamp.slice(0, -'.jsonl'.length)
      let name = stamp
      let index = 2
      while (await exists(join(root, name))) {
        name = `${base}-${index}.jsonl`
        index += 1
      }
      await rename(live, join(root, name))
      result.rotatedAudit = name
    }
  } catch {
    // no audit file yet
  }

  return result
}
