import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AGY_MODELS, agyArgv, agyModelId, agyConversationId, agyUsage, ensureAgyMcp, isAgyStream, parseAgyResult, renderAgyStream } from '../src/core/agy'
import { renderTranscript } from '../src/core/transcript'

const stream = [
  { event: 'init', conversation_id: 'c-1', init: { model: 'gemini-3.8-flash-low', tools: [] } },
  { event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls' } } } },
  { event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Two ' } },
  { event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: 'files.' } },
  { event: 'result', result: { conversation_id: 'c-1', status: 'SUCCESS', response: 'Two files.', duration_seconds: 2.5, num_turns: 2, usage: { input_tokens: 14502, output_tokens: 301, thinking_tokens: 20, cache_read_tokens: 10074, total_tokens: 14803 } } },
].map((line) => JSON.stringify(line)).join('\n')

let home: string
afterEach(() => home && rmSync(home, { recursive: true, force: true }))

describe('the agy harness', () => {
  it('runs one prompt in print mode, unattended, continuing a conversation when given one', () => {
    const argv = agyArgv({ prompt: 'Prepare o/r#42', model: 'gemini-4-argon-medium', effort: 'high', conversation: 'c-1', logFile: '/j/agy-s1.log' })
    expect(argv[0]).toBe('--print')
    expect(argv[1]).toContain('You are running unattended')
    expect(argv[1].endsWith('Prepare o/r#42')).toBe(true)
    expect(argv.slice(2)).toEqual(['--output-format', 'stream-json', '--dangerously-skip-permissions', '--log-file', '/j/agy-s1.log', '--conversation', 'c-1', '--model', 'gemini-4-argon-high'])
  })

  it("picks agy's model id from a model and an effort, within what the model allows", () => {
    expect(agyModelId('gemini-4-neon', 'xhigh')).toBe('gemini-4-neon-xhigh')
    expect(agyModelId('gemini-4-carbon', 'xhigh')).toBe('gemini-4-carbon-high')
    expect(agyModelId('gpt-oss-120b', 'high')).toBe('gpt-oss-120b-medium')
    expect(agyModelId('gemini-3.8-flash')).toBe('gemini-3.8-flash-medium')
    expect(agyModelId('gemini-3.8-flash-low')).toBe('gemini-3.8-flash-low')
    expect(agyModelId('claude-opus-5-5', 'max')).toBe('claude-opus-5-5-high')
    expect(AGY_MODELS.map((model) => model.id)).not.toContain('gemini-pro-orchestrator')
  })

  it('reads the conversation, the result and the tokens from the stream', () => {
    expect(isAgyStream(stream)).toBe(true)
    expect(isAgyStream('{"type":"system"}')).toBe(false)
    expect(agyConversationId(stream)).toBe('c-1')
    expect(parseAgyResult(stream)).toMatchObject({ subtype: 'success', isError: false, numTurns: 2, durationMs: 2500, costUsd: 0, text: 'Two files.', usage: { inputTokens: 14502, outputTokens: 321, cacheReadTokens: 10074, cacheCreationTokens: 0 } })
    expect(agyUsage(`${stream}\n${stream}`)).toMatchObject({ turns: 4, model: 'gemini-3.8-flash-low', usage: { inputTokens: 29004, outputTokens: 642 } })
    expect(parseAgyResult(stream.split('\n').slice(0, 3).join('\n'))).toBeUndefined()
    expect(parseAgyResult(`${stream.split('\n')[0]}\n{"event":"result","result":{"status":"FAILED","error":"quota"}}`)).toMatchObject({ isError: true, subtype: 'error_failed' })
  })

  it('shows a readable log in the console', () => {
    const text = renderTranscript(stream)
    expect(text).toBe(renderAgyStream(stream))
    expect(text).toContain('• run_command {"CommandLine":"ls"}')
    expect(text).toContain('Two files.')
  })

  it("adds the app's MCP servers to agy's global config, keeping the person's own", () => {
    home = mkdtempSync(join(tmpdir(), 'agy-home-'))
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true })
    const file = join(home, '.gemini', 'config', 'mcp_config.json')
    writeFileSync(file, JSON.stringify({ mcpServers: { mine: { url: 'https://x/mcp' } } }))
    expect(ensureAgyMcp('/usr/bin/node', '/app/cli.js', home)).toBe('added')
    expect(ensureAgyMcp('/usr/bin/node', '/app/cli.js', home)).toBe('present')
    const config = JSON.parse(readFileSync(file, 'utf8'))
    expect(Object.keys(config.mcpServers)).toEqual(['mine', 'softdev-slack', 'softdev-meeting'])
    expect(config.mcpServers['softdev-slack']).toEqual({ command: '/usr/bin/node', args: ['/app/cli.js', 'slack-mcp'] })
  })
})
