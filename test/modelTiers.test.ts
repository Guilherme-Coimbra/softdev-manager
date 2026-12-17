import { describe, expect, it } from 'vitest'
import { wantsStrong } from '../src/core/orchestrator'

describe('task-based model tiers', () => {
  it('sends planning work to the strong model and routine work to the normal one', () => {
    expect(wantsStrong('Plan Sprint 2 for the Widgets project, with scope and capacity.')).toBe(true)
    expect(wantsStrong('Decide the architecture for the offline sync and write a strategy.')).toBe(true)
    expect(wantsStrong('Sprint 2 preparation meeting')).toBe(true)
    expect(wantsStrong('Fix the button label in api#242.')).toBe(false)
    expect(wantsStrong('What is the status of Ray’s request?')).toBe(false)
    expect(wantsStrong('Choose the next issue for Alice.')).toBe(false)
    expect(wantsStrong(undefined)).toBe(false)
  })
})
