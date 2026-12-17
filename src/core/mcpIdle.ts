import { createInterface } from 'node:readline'

/**
 * An MCP server with no tools: what the app's servers are in a session they have nothing to offer to (agy loads them
 * for every session, `agy.ts`: a person's own sessions, or a look for the meeting tool).
 */
export async function serveNoTools(name: string): Promise<void> {
  const lines = createInterface({ input: process.stdin })
  for await (const line of lines) {
    let request: { id?: number | string; method?: string; params?: { protocolVersion?: string } }
    try {
      request = JSON.parse(line)
    } catch {
      continue
    }
    if (request.id === undefined) continue
    const result =
      request.method === 'initialize'
        ? { protocolVersion: request.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name, version: '1' } }
        : request.method === 'tools/list'
          ? { tools: [] }
          : {}
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result })}\n`)
  }
}
