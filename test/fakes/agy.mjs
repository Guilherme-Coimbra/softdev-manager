#!/usr/bin/env node
// Fake `agy` (Google's agent harness) for the tests: records argv, cwd and the SOFTDEV_* environment, then prints a
// stream-json turn like agy's print mode (init, a text step, a result with usage).
import { updateJson } from './state.mjs'

const argv = process.argv.slice(2)
const valueOf = (flag) => (argv.indexOf(flag) >= 0 ? argv[argv.indexOf(flag) + 1] : undefined)
const record = process.env.FAKE_AGY_RECORD
if (record) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) if (key.startsWith('SOFTDEV_') && key !== 'SOFTDEV_MANAGER_CONFIG' && key !== 'SOFTDEV_LOGIN_ENV') env[key] = value
  updateJson(record, (records) => void records.push({ argv, cwd: process.cwd(), env }), [])
}
const conversation = valueOf('--conversation') ?? 'conv-1'
const emit = (line) => process.stdout.write(`${JSON.stringify(line)}\n`)
emit({ event: 'init', conversation_id: conversation, init: { model: valueOf('--model') ?? 'gemini-default', cwd: process.cwd(), tools: [] } })
emit({ event: 'step_update', step_update: { conversation_id: conversation, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'gh issue view 42' } } } })
emit({ event: 'step_update', step_update: { conversation_id: conversation, step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: 'Done.' } })
if (process.env.FAKE_AGY_ERROR) {
  // The provider refuses the turn at once, as agy prints it.
  emit({ event: 'result', result: { conversation_id: conversation, status: 'ERROR', response: '', error: process.env.FAKE_AGY_ERROR, duration_seconds: 0, num_turns: 1, usage: { input_tokens: 0, output_tokens: 0 } } })
} else if (process.env.FAKE_AGY_CUT !== '1') {
  emit({ event: 'result', result: { conversation_id: conversation, status: 'SUCCESS', response: 'Done.', duration_seconds: 1.5, num_turns: 2, usage: { input_tokens: 1000, output_tokens: 50, thinking_tokens: 10, cache_read_tokens: 9000, total_tokens: 1060 } } })
}
