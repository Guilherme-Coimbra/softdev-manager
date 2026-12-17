import { describe, expect, it } from 'vitest'
import { renderTranscript } from '../src/core/transcript'

function jsonl(...lines: unknown[]): string {
  return `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`
}

describe('S3.20 renderTranscript', () => {
  const resultLines = Array.from({ length: 250 }, (_, i) => `result line ${i + 1}`)

  const fixture = jsonl(
    { type: 'system', subtype: 'init', session_id: 'abc', model: 'fake-model', permissionMode: 'auto', cwd: '/repo' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Starting the work.' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', id: 't1', input: { command: 'ls' } }] } },
    {
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: resultLines.join('\n') }] }],
      },
    },
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      num_turns: 3,
      duration_ms: 1200,
      permission_denials: [{ tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'rm -rf /' } }],
    },
  )

  const out = renderTranscript(fixture)

  it('S3.20 renders the header from the init line', () => {
    expect(out).toContain('fake-model')
    expect(out).toContain('auto')
    expect(out).toContain('/repo')
  })

  it('S3.20 renders assistant text as a paragraph', () => {
    expect(out).toContain('Starting the work.')
  })

  it('S3.20 renders each tool call as one line', () => {
    const toolLines = out.split('\n').filter((line) => line.startsWith('> **Bash**'))
    expect(toolLines).toHaveLength(1)
    expect(toolLines[0]).toContain('"command":"ls"')
  })

  it('S3.20 cuts the tool result to 200 lines', () => {
    expect(out).toContain('result line 200')
    expect(out).not.toContain('result line 201')
    expect(out).toContain('50 more lines')
  })

  it('S3.20 renders the footer and lists refused commands', () => {
    expect(out).toContain('success')
    expect(out).toContain('3 turns')
    expect(out).toContain('1200 ms')
    expect(out).toContain('Bash')
    expect(out).toContain('rm -rf /')
  })
})

describe('S3.22 session transcript', () => {
  it('renders plain user turns, assistant text and tool results', () => {
    const out = renderTranscript(
      jsonl(
        { type: 'user', message: { role: 'user', content: 'Please fix the build.' } },
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'Looking at it.' },
              { type: 'tool_use', name: 'Bash', input: { command: 'make' } },
            ],
          },
        },
        { type: 'user', message: { content: [{ type: 'tool_result', content: 'build ok' }] } },
        { type: 'summary', summary: 'ignored' },
      ),
    )
    expect(out).toContain('**You:** Please fix the build.')
    expect(out).toContain('Looking at it.')
    expect(out).toContain('> **Bash**')
    expect(out).toContain('build ok')
  })
})

describe('S3.21 renderTranscript edge cases', () => {
  it('S3.21 skips thinking blocks and unknown line types', () => {
    const out = renderTranscript(
      jsonl(
        { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'a secret plan' }] } },
        { type: 'rate_limit_event', whatever: true },
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Visible text.' }] } },
      ),
    )
    expect(out).not.toContain('a secret plan')
    expect(out).toContain('Visible text.')
  })

  it('S3.21 shows a malformed line in a code span', () => {
    const out = renderTranscript('not json at all\n')
    expect(out).toContain('`not json at all`')
  })

  it('S3.21 returns an empty transcript for empty input', () => {
    expect(renderTranscript('')).toBe('')
    expect(renderTranscript('\n\n')).toBe('')
  })
})
