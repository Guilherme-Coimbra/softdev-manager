import { describe, expect, it } from 'vitest'
import { severityMark } from '../src/core/severity'

describe('severity marks in the app channel', () => {
  it('shows one to three red marks on a scale of three', () => {
    expect(severityMark(1)).toBe(':red_circle::white_circle::white_circle:')
    expect(severityMark(3)).toBe(':red_circle::red_circle::red_circle:')
  })
})
