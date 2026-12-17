import { isAgyStream, renderAgyStream } from './agy'
const TOOL_INPUT_LIMIT = 300
const TOOL_RESULT_LINE_LIMIT = 200

interface StreamLine {
  type?: string
  subtype?: string
  session_id?: string
  model?: string
  permissionMode?: string
  cwd?: string
  num_turns?: number
  duration_ms?: number
  permission_denials?: { tool_name?: string; tool_input?: unknown }[]
  message?: { content?: ContentBlock[] | string }
}

interface ContentBlock {
  type?: string
  text?: string
  thinking?: string
  name?: string
  input?: unknown
  content?: unknown
}

function cut(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((block) => (block && typeof block === 'object' && typeof (block as ContentBlock).text === 'string' ? (block as ContentBlock).text : ''))
      .filter((part) => part !== '')
      .join('\n')
  }
  return ''
}

function cutLines(text: string, limit: number): string {
  const lines = text.split('\n')
  if (lines.length <= limit) return text
  return `${lines.slice(0, limit).join('\n')}\n… (${lines.length - limit} more lines)`
}

/**
 * Renders a run's `stream.jsonl` as Markdown (§9.4): header from the init line,
 * assistant text, one line per tool call, tool results cut to 20 lines, and a
 * footer from the result line. Thinking blocks and unknown lines are skipped; a
 * malformed line is shown as-is in a code span, never an exception.
 */
export function renderTranscript(streamJsonl: string): string {
  if (streamJsonl.trim() === '') return ''
  if (isAgyStream(streamJsonl)) return renderAgyStream(streamJsonl)

  const parts: string[] = []
  let header: string[] = []
  let result: StreamLine | undefined
  const body: string[] = []

  for (const raw of streamJsonl.split(/\r?\n/)) {
    if (raw.trim() === '') continue
    let line: StreamLine
    try {
      line = JSON.parse(raw) as StreamLine
    } catch {
      body.push(`\`${raw}\``)
      continue
    }
    if (line === null || typeof line !== 'object') {
      body.push(`\`${raw}\``)
      continue
    }

    if (line.type === 'system' && line.subtype === 'init') {
      header = [
        `## Session ${line.session_id ?? 'unknown'}`,
        '',
        `model \`${line.model ?? 'unknown'}\` · permission mode \`${line.permissionMode ?? 'unknown'}\` · cwd \`${line.cwd ?? 'unknown'}\``,
      ]
      continue
    }

    if (line.type === 'assistant' || line.type === 'user') {
      // A Claude Code session transcript stores some user turns as a plain string.
      const content = line.message?.content
      const blocks: ContentBlock[] = typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? [])
      for (const block of blocks) {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
          const text = block.text.trim()
          body.push(line.type === 'user' ? `**You:** ${text}` : text)
        } else if (block.type === 'tool_use') {
          body.push(`> **${block.name ?? 'unknown'}** ${cut(JSON.stringify(block.input ?? {}), TOOL_INPUT_LIMIT)}`)
        } else if (block.type === 'tool_result') {
          const text = toolResultText(block.content).trim()
          if (text !== '') body.push(['```', cutLines(text, TOOL_RESULT_LINE_LIMIT), '```'].join('\n'))
        }
        // thinking and unknown block types are skipped
      }
      continue
    }

    if (line.type === 'result') {
      result = line
      continue
    }
    // unknown line types are skipped
  }

  if (header.length > 0) parts.push(header.join('\n'))
  if (body.length > 0) parts.push(body.join('\n\n'))
  if (result) {
    const footer: string[] = [
      '---',
      '',
      `**Result:** ${result.subtype ?? 'unknown'} · ${result.num_turns ?? 0} turns · ${result.duration_ms ?? 0} ms`,
    ]
    const denials = result.permission_denials ?? []
    if (denials.length > 0) {
      footer.push('', '**Refused commands:**', '')
      for (const denial of denials) {
        footer.push(`- ${denial.tool_name ?? 'unknown'}: ${cut(JSON.stringify(denial.tool_input ?? {}), TOOL_INPUT_LIMIT)}`)
      }
    }
    parts.push(footer.join('\n'))
  }

  return parts.join('\n\n')
}
