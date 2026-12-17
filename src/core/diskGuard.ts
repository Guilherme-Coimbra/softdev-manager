import { execFile } from 'node:child_process'
import { readdir, rm, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Disk space. WSL's disk is one file on Windows' C: drive that grows with what WSL writes, and a worktree's native
 * build output can take many GB. The app keeps the build output of
 * finished items from piling up, frees rebuildable caches when C: runs low, and holds new stages when it is nearly
 * full. It never deletes source, a worktree, or anything of an open item, and never restarts anything.
 */
export const DISK_LOW_GB = 20
export const DISK_CRITICAL_GB = 10

/** Free space of Windows' C: drive in GB, read through PowerShell; undefined off Windows or when it fails. */
export function windowsFreeGb(timeoutMs = 60_000): Promise<number | undefined> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', '[math]::Round((Get-PSDrive C).Free/1GB,1)'], { timeout: timeoutMs }, (error, stdout) => {
      const value = Number(String(stdout).trim())
      resolve(error || !Number.isFinite(value) ? undefined : value)
    })
  })
}

/**
 * Size of this WSL distribution's disk file on Windows, in GB (from the registry's BasePath); undefined off WSL.
 * The file only grows: space freed inside WSL stays in it and is reused before the file grows again.
 */
export function wslDiskFileGb(distro = process.env.WSL_DISTRO_NAME, timeoutMs = 60_000): Promise<number | undefined> {
  if (distro && !/^[\w.-]+$/.test(distro)) return Promise.resolve(undefined)
  // A service has no WSL_DISTRO_NAME: then the default distribution, the one this machine runs.
  const lxss = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
  const pick = distro ? `Where-Object DistributionName -eq '${distro}'` : `Where-Object PSChildName -eq (Get-ItemProperty ${lxss}).DefaultDistribution`
  const command = `$d = Get-ChildItem ${lxss} | Get-ItemProperty | ${pick}; [math]::Round((Get-Item (Join-Path $d.BasePath 'ext4.vhdx')).Length/1GB,1)`
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', command], { timeout: timeoutMs }, (error, stdout) => {
      const value = Number(String(stdout).trim())
      resolve(error || !Number.isFinite(value) || value <= 0 ? undefined : value)
    })
  })
}

/** Space used inside WSL's own disk, in GB. */
export async function localUsedGb(path = '/'): Promise<number | undefined> {
  try {
    const fs = await statfs(path)
    return Math.round((((fs.blocks - fs.bfree) * fs.bsize) / 1024 ** 3) * 10) / 10
  } catch {
    return undefined
  }
}

/**
 * The room WSL has to write before Windows' C: fills (C:'s free space alone understates it when WSL's disk
 * file holds space it can reuse). It is C:'s free space plus the part of the disk
 * file WSL no longer uses, and never more than WSL's own free space.
 */
export function wslRoomGb(input: { windowsFree?: number; diskFile?: number; localUsed?: number; localFree?: number }): number | undefined {
  const { windowsFree, diskFile, localUsed, localFree } = input
  const reusable = diskFile !== undefined && localUsed !== undefined ? Math.max(0, diskFile - localUsed) : 0
  const room = windowsFree !== undefined ? windowsFree + reusable : undefined
  const known = [room, localFree].filter((value): value is number => value !== undefined)
  return known.length ? Math.round(Math.min(...known) * 10) / 10 : undefined
}

/** Free space where WSL itself writes, in GB. */
export async function localFreeGb(path = '/'): Promise<number | undefined> {
  try {
    const fs = await statfs(path)
    return Math.round(((fs.bavail * fs.bsize) / 1024 ** 3) * 10) / 10
  } catch {
    return undefined
  }
}

/** The free space that limits WSL: the smaller of C: and WSL's own disk. */
export function diskLevel(freeGb: number | undefined): 'ok' | 'low' | 'critical' {
  if (freeGb === undefined || freeGb >= DISK_LOW_GB) return 'ok'
  return freeGb < DISK_CRITICAL_GB ? 'critical' : 'low'
}

/** Build output folders (rebuildable) a worktree may hold (`target`, `.gradle`, `node_modules`). */
const BUILD_DIRS = new Set(['target', 'node_modules', '.gradle'])

async function sizeOf(path: string): Promise<number> {
  let total = 0
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full)
      else total += (await stat(full).catch(() => ({ size: 0 }))).size
    }
  }
  await walk(path)
  return total
}

export interface CleanedFolder {
  path: string
  bytes: number
}

/**
 * Deletes the build output in the worktrees (`<repo>/.worktrees/<number>-…`) whose item is closed and that nothing
 * wrote to for `quietMs`. `isClosed` answers for an item number of the repository; undefined keeps the worktree.
 */
export async function cleanFinishedBuilds(
  repoPath: string,
  isClosed: (issue: number) => Promise<boolean | undefined>,
  now: number,
  quietMs = 60 * 60 * 1000,
): Promise<CleanedFolder[]> {
  const cleaned: CleanedFolder[] = []
  const root = join(repoPath, '.worktrees')
  for (const worktree of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!worktree.isDirectory()) continue
    const number = /^(\d+)-/.exec(worktree.name)?.[1]
    if (!number || (await isClosed(Number(number))) !== true) continue
    const base = join(root, worktree.name)
    // Build folders at the top of the worktree and one level down (backend/target, frontend/node_modules).
    const candidates: string[] = []
    for (const entry of await readdir(base, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue
      if (BUILD_DIRS.has(entry.name)) candidates.push(join(base, entry.name))
      else if (!entry.name.startsWith('.')) {
        for (const inner of await readdir(join(base, entry.name), { withFileTypes: true }).catch(() => [])) {
          if (inner.isDirectory() && BUILD_DIRS.has(inner.name)) candidates.push(join(base, entry.name, inner.name))
        }
      }
    }
    for (const path of candidates) {
      const info = await stat(path).catch(() => undefined)
      if (!info || now - info.mtimeMs < quietMs) continue
      const bytes = await sizeOf(path)
      await rm(path, { recursive: true, force: true })
      cleaned.push({ path, bytes })
    }
  }
  return cleaned
}

/** Rebuildable Docker caches: the build cache and stopped containers (images in use and volumes stay). */
export function pruneDockerCaches(timeoutMs = 120_000): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('docker', ['builder', 'prune', '-f'], { timeout: timeoutMs }, (error, stdout) => {
      resolve(error ? undefined : (/Total(?: reclaimed space)?:\s*(\S+)/.exec(String(stdout))?.[1] ?? '0B'))
    })
  })
}
