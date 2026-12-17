import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'

/**
 * The computer's memory, as the app sees it from inside WSL. When little is left, the app starts no new session or
 * stage (running ones go on) and says so in its channel.
 * It never stops a running session and never restarts anything.
 */
export interface MemoryReading {
  totalMb: number
  availableMb: number
}

/** The share of memory that must stay available before a new session starts. */
export const MIN_AVAILABLE_SHARE = 0.15

export function parseMeminfo(text: string): MemoryReading | undefined {
  const value = (name: string): number | undefined => {
    const match = new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, 'm').exec(text)
    return match ? Number(match[1]) / 1024 : undefined
  }
  const total = value('MemTotal')
  const available = value('MemAvailable')
  return total && available !== undefined ? { totalMb: Math.round(total), availableMb: Math.round(available) } : undefined
}

export function readMemory(file = '/proc/meminfo'): MemoryReading | undefined {
  try {
    return parseMeminfo(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/** Why no new session may start now, or undefined when there is room. */
export function memoryLowReason(reading: MemoryReading | undefined, share = MIN_AVAILABLE_SHARE): string | undefined {
  if (!reading || reading.availableMb >= reading.totalMb * share) return undefined
  const gb = (mb: number): string => (mb / 1024).toFixed(1)
  return `memory low: ${gb(reading.availableMb)} of ${gb(reading.totalMb)} GB free (new sessions wait until ${Math.round(share * 100)}% is free)`
}

/** Below this share the computer is close to freezing. */
export const CRITICAL_AVAILABLE_SHARE = 0.08

export function memoryCritical(reading: MemoryReading | undefined): boolean {
  return Boolean(reading && reading.availableMb < reading.totalMb * CRITICAL_AVAILABLE_SHARE)
}

/**
 * Stops the build tools' background daemons, which keep gigabytes after a build ends.
 * A build running in one fails and its stage runs it again; that is better than the whole computer freezing.
 */
export function stopBuildDaemons(): Promise<number> {
  return new Promise((resolve) => {
    execFile('pkill', ['-f', '-e', 'GradleDaemon|KotlinCompileDaemon'], (_error, stdout) => {
      resolve(String(stdout).split('\n').filter((line) => line.includes('killed')).length)
    })
  })
}

