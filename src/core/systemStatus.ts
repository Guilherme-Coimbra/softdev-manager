import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { stat as statFile, statfs } from 'node:fs/promises'
import { freemem, hostname, totalmem } from 'node:os'
import { guessWslDistro, isWsl } from './platform'

/** Free space below this is shown as a warning, and below LOW as critical. */
export const DISK_WARN_BYTES = 15 * 1024 ** 3
export const DISK_LOW_BYTES = 5 * 1024 ** 3

export type StatusLevel = 'ok' | 'warn' | 'low'

export interface VolumeStatus {
  label: string
  path: string
  totalBytes: number
  usedBytes: number
  freeBytes: number
  level: StatusLevel
}

/** A WSL distribution's disk file on a Windows drive. */
export interface WslFile {
  name: string
  current: boolean
  sizeBytes: number
}

export interface SystemStatus {
  at: string
  host: { kind: 'wsl' | 'linux'; name: string }
  /** The disks that can actually run out: the Windows drives under WSL (the Linux disk lives inside one), or the home volume. */
  volumes: VolumeStatus[]
  /** WSL only: the Linux disk inside the distribution's file. `totalBytes` is the file's maximum, not what C: can hold. */
  linux?: { totalBytes: number; usedBytes: number; freeBytes: number }
  /** WSL only: the distributions' disk files and how much of this one could be reclaimed by compacting it. */
  wslFiles?: WslFile[]
  reclaimableBytes?: number
  memory: { totalBytes: number; freeBytes: number; level: StatusLevel }
}

export interface SystemStatusOptions {
  env?: NodeJS.ProcessEnv
  /** Contents of /proc/mounts and /proc/version; read from the system when omitted. */
  mounts?: string
  version?: string
  /** Contents of /etc/os-release, to tell which distribution this is when WSL_DISTRO_NAME is missing. */
  osRelease?: string
  home?: string
  statfsImpl?: (path: string) => Promise<{ blocks: number; bavail: number; bfree: number; bsize: number }>
  /** Output of `reg.exe query HKCU\\...\\Lxss /s`; read from Windows when omitted. */
  registry?: string
  fileSize?: (path: string) => Promise<number>
  memory?: { total: number; free: number }
}

function diskLevel(free: number): StatusLevel {
  return free < DISK_LOW_BYTES ? 'low' : free < DISK_WARN_BYTES ? 'warn' : 'ok'
}

function memoryLevel(total: number, free: number): StatusLevel {
  const ratio = total > 0 ? free / total : 1
  return ratio < 0.05 ? 'low' : ratio < 0.12 ? 'warn' : 'ok'
}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** Windows drives WSL mounts (C: appears as /mnt/c), from /proc/mounts. */
export function windowsDrives(mounts: string): { letter: string; path: string }[] {
  const out: { letter: string; path: string }[] = []
  for (const line of mounts.split('\n')) {
    const [, path, type] = line.split(' ')
    const match = /^\/mnt\/([a-z])$/.exec(path ?? '')
    if (match && (type === '9p' || type === 'drvfs')) out.push({ letter: match[1].toUpperCase(), path })
  }
  return out
}

/** Distributions registered with WSL: name, and the Linux path of their disk file. */
export function parseLxss(registry: string): { name: string; file: string }[] {
  const out: { name: string; file: string }[] = []
  for (const block of registry.replace(/\r/g, '').split(/\n(?=HKEY_)/)) {
    const field = (key: string): string | undefined => new RegExp(`^\\s+${key}\\s+REG_\\w+\\s+(.*)$`, 'm').exec(block)?.[1]?.trim()
    const name = field('DistributionName')
    const base = field('BasePath')
    const vhd = field('VhdFileName')
    const drive = base ? /^(?:\\\\\?\\)?([A-Za-z]):\\(.*)$/.exec(base) : null
    if (!name || !vhd || !drive) continue
    out.push({ name, file: `/mnt/${drive[1].toLowerCase()}/${drive[2].replace(/\\/g, '/')}/${vhd}` })
  }
  return out
}

let lxssCache: { at: number; text: string } | undefined

function queryLxss(): Promise<string> {
  if (lxssCache && Date.now() - lxssCache.at < 10 * 60_000) return Promise.resolve(lxssCache.text)
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss', '/s'],
      { timeout: 4000, windowsHide: true },
      (error, stdout) => {
        const text = error ? '' : stdout
        lxssCache = { at: Date.now(), text }
        resolve(text)
      },
    )
  })
}

/** A read-only look at the machine, for the console's status bar. */
export async function readSystemStatus(options: SystemStatusOptions = {}): Promise<SystemStatus> {
  const env = options.env ?? process.env
  const version = options.version ?? read('/proc/version')
  const wsl = isWsl(env, version)
  const stat =
    options.statfsImpl ??
    (async (path: string) => {
      const s = await statfs(path)
      return { blocks: Number(s.blocks), bavail: Number(s.bavail), bfree: Number(s.bfree), bsize: Number(s.bsize) }
    })
  const targets: { label: string; path: string }[] = wsl
    ? windowsDrives(options.mounts ?? read('/proc/mounts')).map((drive) => ({ label: `${drive.letter}:`, path: drive.path }))
    : [{ label: 'Disk', path: options.home ?? env.HOME ?? '/' }]
  const volumes: VolumeStatus[] = []
  for (const target of targets) {
    try {
      const s = await stat(target.path)
      const free = s.bavail * s.bsize
      volumes.push({ ...target, totalBytes: s.blocks * s.bsize, usedBytes: (s.blocks - s.bfree) * s.bsize, freeBytes: free, level: diskLevel(free) })
    } catch {
      // an unreadable drive is left out rather than shown wrong
    }
  }
  let distro: string | undefined
  let linux: SystemStatus['linux']
  let wslFiles: WslFile[] | undefined
  let reclaimableBytes: number | undefined
  if (wsl) {
    try {
      const root = await stat('/')
      linux = { totalBytes: root.blocks * root.bsize, usedBytes: (root.blocks - root.bfree) * root.bsize, freeBytes: root.bavail * root.bsize }
    } catch {
      // the Linux disk is left out rather than shown wrong
    }
    const size = options.fileSize ?? (async (path: string) => (await statFile(path)).size)
    const entries = parseLxss(options.registry ?? (await queryLxss()))
    distro = guessWslDistro(entries.map((entry) => entry.name), env, options.osRelease ?? read('/etc/os-release'))
    const current = distro
    const files: WslFile[] = []
    for (const entry of entries) {
      try {
        files.push({ name: entry.name, current: entry.name === current, sizeBytes: await size(entry.file) })
      } catch {
        // a distribution whose file cannot be read is left out
      }
    }
    if (files.length > 0) wslFiles = files
    const own = files.find((file) => file.current)
    if (own && linux) reclaimableBytes = Math.max(0, own.sizeBytes - linux.usedBytes)
  }
  const total = options.memory?.total ?? totalmem()
  const free = options.memory?.free ?? freemem()
  return {
    at: new Date().toISOString(),
    host: { kind: wsl ? 'wsl' : 'linux', name: wsl ? (distro ?? 'WSL') : hostname() },
    volumes,
    ...(linux ? { linux } : {}),
    ...(wslFiles ? { wslFiles } : {}),
    ...(reclaimableBytes !== undefined ? { reclaimableBytes } : {}),
    memory: { totalBytes: total, freeBytes: free, level: memoryLevel(total, free) },
  }
}
