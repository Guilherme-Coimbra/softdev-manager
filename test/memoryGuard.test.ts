import { describe, expect, it } from 'vitest'
import { memoryLowReason, parseMeminfo } from '../src/core/memoryGuard'

describe('memory guard', () => {
  it('MG1 reads total and available memory', () => {
    expect(parseMeminfo('MemTotal:       20482828 kB\nMemFree: 1 kB\nMemAvailable:   13493744 kB\n')).toEqual({ totalMb: 20003, availableMb: 13177 })
  })
  it('MG2 holds new sessions below 15% available, not above', () => {
    expect(memoryLowReason({ totalMb: 14336, availableMb: 1500 })).toMatch(/memory low: 1\.5 of 14\.0 GB free/)
    expect(memoryLowReason({ totalMb: 14336, availableMb: 4000 })).toBeUndefined()
    expect(memoryLowReason(undefined)).toBeUndefined()
  })
})

describe('memory nearly gone', () => {
  it('MG3 is critical below 8% available (0.6 of 14 GB)', async () => {
    const { memoryCritical } = await import('../src/core/memoryGuard')
    expect(memoryCritical({ totalMb: 14336, availableMb: 600 })).toBe(true)
    expect(memoryCritical({ totalMb: 14336, availableMb: 2000 })).toBe(false)
  })
})
