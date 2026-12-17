import { classifyApiError } from './sessionUsage'
import { isTransientFailure } from './status'

/**
 * What the company's workers must never read from the app: which provider, model, subscription or tool runs them, or
 * the error text one of those gave. Those are the app's problems and the founder's (the app's inbox), never the
 * team's. Everything the app sends to a worker is kept clear of this; a test scans the built messages for it.
 */
export const WORKER_FORBIDDEN =
  /ollama|gemini|claude|anthropic|openai|\bagy\b|oauth|\b429\b|\b40[13]\b|quota|rate.?limit|usage limit|subscription|\bproviders?\b|\bharness\b|\bmodels?\b|token (?:has )?expired|api error|api server|--resume|EAI_AGAIN|ECONN|ENOTFOUND/i

/** Whether a session's last words are an infrastructure error: a limit, a refused or lapsed login, the network, a provider's own error. */
export function isInfraText(text: string | undefined): boolean {
  if (!text) return false
  return classifyApiError(text) !== 'other' || isTransientFailure({ kind: 'headless', result: { isError: true, text } } as never) || WORKER_FORBIDDEN.test(text)
}

/** Text taken from a session for a worker to read: dropped (empty) when it is infrastructure error text. */
export function forWorker(text: string | undefined): string {
  return !text || isInfraText(text) ? '' : text
}
