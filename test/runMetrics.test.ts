import { describe, expect, it } from 'vitest'
import { measureStream } from '../src/core/runMetrics'

const call = (id: string, input: number, cacheRead: number, cacheCreate: number, output: number) =>
  JSON.stringify({
    type: 'assistant',
    message: { id, model: 'm1', usage: { input_tokens: input, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheCreate, output_tokens: output } },
  })

describe('RM1 per-run measurements from a stream', () => {
  it('counts one call per message id, reads context at the first and last call, and sums tokens', () => {
    const text = [
      JSON.stringify({ type: 'system', subtype: 'init' }),
      call('a', 2, 10000, 5000, 100),
      call('a', 2, 10000, 5000, 120), // the same call written again: the last line wins
      call('b', 3, 20000, 1000, 50),
      call('c', 1, 30000, 2000, 10),
      'not json',
      JSON.stringify({ type: 'result', total_cost_usd: 0.5, duration_ms: 9000 }),
    ].join('\n')
    const out = measureStream(text)
    expect(out.calls).toBe(3)
    expect(out.startContext).toBe(15002)
    expect(out.endContext).toBe(32001)
    expect(out.peakContext).toBe(32001)
    expect(out.inputTokens).toBe(6)
    expect(out.outputTokens).toBe(180)
    expect(out.cacheReadTokens).toBe(60000)
    expect(out.model).toBe('m1')
    expect(out.costUsd).toBe(0.5)
    expect(out.durationMs).toBe(9000)
  })

  it('RM2 an empty stream has no calls', () => {
    expect(measureStream('').calls).toBe(0)
  })
})
