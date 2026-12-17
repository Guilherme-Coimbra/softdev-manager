import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runPlanner } from '../src/core/workerRuntime'

interface FakeChild extends EventEmitter {
  stdout: EventEmitter
  stderr: EventEmitter
  kill: (signal?: string) => boolean
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = vi.fn(() => true)
  return child
}

function fakeSpawn(child: FakeChild): typeof import('node:child_process').spawn {
  return (() => child) as unknown as typeof import('node:child_process').spawn
}

const settings = (cwd: string) => ({
  profile: 'claude',
  model: 'claude-test',
  effort: 'medium',
  cwd,
  env: {},
})

describe('planner process', () => {
  it('times out a hung planner, kills it and keeps the collected stream', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-planner-'))
    const child = fakeChild()
    const started = Date.now()
    try {
      const pending = runPlanner({
        claudePath: 'claude',
        settings: settings(root),
        prompt: 'choose an issue',
        name: 'acme',
        root,
        timeoutMs: 50,
        spawn: fakeSpawn(child),
      })
      child.stdout.emit('data', Buffer.from('{"type":"system","subtype":"init"}\n'))
      await expect(pending).rejects.toThrow(/timed out after 50 ms/)
      // Well below the fake child's 10 s hang; leave room for a loaded test machine.
      expect(Date.now() - started).toBeLessThan(2000)
      expect(child.kill).toHaveBeenCalledWith('SIGTERM')
      expect(readFileSync(join(root, 'workers', 'acme', 'planner-last.jsonl'), 'utf8')).toContain('"system"')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('parses a choice and its usage from a successful planner stream', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-planner-'))
    const child = fakeChild()
    try {
      const pending = runPlanner({
        claudePath: 'claude',
        settings: settings(root),
        prompt: 'choose an issue',
        name: 'acme',
        root,
        timeoutMs: 1000,
        spawn: fakeSpawn(child),
      })
      child.stdout.emit('data', Buffer.from(`${JSON.stringify({
        type: 'result',
        result: '{"issue":"o/r#1","reason":"next","dependencies":["o/r#2"]}',
        total_cost_usd: 0.25,
        usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30 },
      })}\n`))
      child.emit('close', 0)
      const result = await pending
      expect(result.choice).toEqual({ issue: 'o/r#1', reason: 'next', dependencies: ['o/r#2'] })
      expect(result.usage).toEqual({ costUsd: 0.25, inputTokens: 10, outputTokens: 20, cacheReadTokens: 30 })
      expect(result.durationMs).toBeGreaterThanOrEqual(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a planner result with a non-string dependency', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdm-planner-'))
    const child = fakeChild()
    try {
      const pending = runPlanner({
        claudePath: 'claude',
        settings: settings(root),
        prompt: 'choose an issue',
        name: 'acme',
        root,
        timeoutMs: 1000,
        spawn: fakeSpawn(child),
      })
      child.stdout.emit('data', Buffer.from(`${JSON.stringify({
        type: 'result',
        result: '{"issue":"o/r#1","reason":"next","dependencies":[1]}',
      })}\n`))
      child.emit('close', 0)
      await expect(pending).rejects.toThrow(/issue, reason and dependencies/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
