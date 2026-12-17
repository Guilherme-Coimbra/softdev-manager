import { mkdir, open, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * A cooperative cross-process lock next to a file. Used by issue claims and worker
 * state so two processes cannot lose each other's read-merge-write.
 */
export async function withFileLock<T>(
  path: string,
  fn: () => Promise<T>,
  label = 'file',
): Promise<T> {
  const lock = `${path}.lock`
  await mkdir(dirname(lock), { recursive: true })
  const deadline = Date.now() + 2_000
  for (;;) {
    try {
      const handle = await open(lock, 'wx')
      try {
        return await fn()
      } finally {
        await handle.close()
        await rm(lock, { force: true })
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      try {
        const info = await stat(lock)
        if (Date.now() - info.mtimeMs > 5_000) {
          await rm(lock, { force: true })
          continue
        }
      } catch {
        // The lock disappeared between the open and the stat; retry.
      }
      if (Date.now() > deadline) throw new Error(`${label} lock timeout`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
}
