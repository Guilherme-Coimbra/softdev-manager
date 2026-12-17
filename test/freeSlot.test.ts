import { describe, expect, it } from 'vitest'
import { hasFreeSlot } from '../src/core/workerRuntime'

describe('a Contributor\'s free slot', () => {
  it('FS1 an item that waits on another open issue does not keep its holder idle', () => {
    // One item waits on a person, another waits on an issue in progress elsewhere.
    expect(hasFreeSlot([['blocked', 'blocked'], ['elsewhere', 'elsewhere']], 2, 1)).toBe(true)
    expect(hasFreeSlot([['blocked', 'blocked'], [undefined, 'dependency']], 2, 1)).toBe(true)
  })

  it('FS2 items that wait on people still stop at twice the limit', () => {
    expect(hasFreeSlot([['blocked', 'blocked'], ['blocked', undefined]], 2, 1)).toBe(false)
    expect(hasFreeSlot([['blocked', 'blocked']], 1, 1)).toBe(true)
  })

  it('FS3 an item being worked on takes the slot', () => {
    expect(hasFreeSlot([[undefined, 'running']], 1, 1)).toBe(false)
  })
})
