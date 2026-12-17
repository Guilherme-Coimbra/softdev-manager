import { describe, expect, it } from 'vitest'
import { brokenRuns, qualityMessage } from '../src/core/quality'
import { WORKER_FORBIDDEN, forWorker, isInfraText } from '../src/core/workerSafe'
import { GENERIC_RESUME_FALLBACK_NOTE, INTERACTIVE_FALLBACK_NOTE, NUDGE_MESSAGE, RESUME_FALLBACK_NOTE, RESUME_FALLBACK_MESSAGE, AUTH_FALLBACK_NOTE, repairComment, stuckMessage, twoStagesMessage } from '../src/core/orchestrator'
import { LOOK_RULES, handoverPrompt } from '../src/core/looks'
import { loadPipeline } from '../src/core/config'
import { reviewWakeFor } from '../src/core/reviewWake'

const run = (runId: string, outcome: string, text?: string, extra: Record<string, unknown> = {}) => ({
  runId, kind: 'headless', stage: 'Implement', outcome, startedAt: `2026-12-11T10:0${runId.length}:00Z`,
  ...(text !== undefined ? { result: { isError: true, text } } : {}), ...extra,
})

describe('quality counts only breaks the team can act on', () => {
  it('leaves out provider errors, shutdown cuts and declines', () => {
    const runs = [
      run('a', 'failed', 'API Error: 429 rate limit exceeded. Resets in 2h'),
      run('bb', 'failed', 'Your usage limit was reached; quota resets at 5pm'),
      run('ccc', 'failed', 'Invalid authentication credentials (401)'),
      run('dddd', 'failed', 'OAuth token has expired'),
      run('eeeee', 'no-handoff', "API Error: Can't reach the API server (EAI_AGAIN)"),
      run('ffffff', 'interrupted'),
      run('ggggggg', 'declined'),
      run('hhhhhhhh', 'failed', 'ollama: model gemini-4 returned 503'),
    ]
    expect(brokenRuns('o/r#1', runs)).toEqual([])
  })

  it('still counts a session that ended without handing off while the provider worked', () => {
    const runs = [run('a', 'no-handoff'), run('bb', 'no-handoff', 'I could not find the failing test'), run('ccc', 'failed', 'tests failed: 3 assertions')]
    expect(brokenRuns('o/r#1', runs)).toHaveLength(3)
  })
})

describe('what the app tells a worker never names the infrastructure', () => {
  const pipeline = loadPipeline(new URL('../examples/acme.pipeline.v2.json', import.meta.url).pathname)
  const stage = pipeline.stages[0]
  const dirty = 'API Error: 429 quota exceeded for Ollama / Gemini; Claude OAuth token has expired (Anthropic), subscription ended'
  const messages = [
    qualityMessage('3 stage sessions broke (failed or ended without handing off)'),
    stuckMessage('o/r#1', 'Implement', dirty, 3),
    stuckMessage('o/r#1', 'Implement', '', 3),
    INTERACTIVE_FALLBACK_NOTE, RESUME_FALLBACK_NOTE, RESUME_FALLBACK_MESSAGE, GENERIC_RESUME_FALLBACK_NOTE, AUTH_FALLBACK_NOTE, NUDGE_MESSAGE,
    LOOK_RULES, handoverPrompt('write the weekly note'),
    twoStagesMessage('o/r#1', ['stage:prepare', 'stage:implement']),
    ...[{}, { mergeStateStatus: 'BEHIND' }, { checks: [{ name: 'pipeline', state: 'failure' as const }] }].map((patch) => reviewWakeFor({ number: 1, title: 't', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', baseRefName: 'dev', checks: [{ name: 'pipeline', state: 'success' as const }], ...patch })?.text ?? ''),
    repairComment({ runId: 'r', kind: 'headless', stage: stage.name, sessionId: '11111111-1111-4111-8111-111111111111', cwd: '/repo', name: 'n', startedAt: '2026-12-11T10:00:00Z', result: { subtype: 'error_during_execution', isError: true, numTurns: 1, durationMs: 1, costUsd: 0, text: dirty } }, stage, pipeline),
  ]
  it.each(messages.map((text, index) => [index, text]))('message %i', (_index, text) => {
    expect(text).not.toMatch(WORKER_FORBIDDEN)
  })

  it('recognises and drops error text from a model provider', () => {
    expect(isInfraText(dirty)).toBe(true)
    expect(isInfraText('Cannot find module ./foo')).toBe(false)
    expect(forWorker(dirty)).toBe('')
    expect(forWorker('The build fails on line 4')).toBe('The build fails on line 4')
  })
})
