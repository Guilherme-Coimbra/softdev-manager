import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveConfigPath } from './config'
import { defaultPmTriggerPrompt } from './factory'

/** A kind of step the pipeline editor offers: its default name and prompt (docs/PIPELINES.md, step catalogue). */
export interface CatalogueEntry {
  kind: string
  name: string
  prompt: string
  description: string
  interactive?: boolean
  builtin: boolean
}

export function stepCataloguePath(): string {
  return join(dirname(resolveConfigPath()), 'step-catalogue.json')
}

/** Built-in kinds ship with the app; they are the shapes the default pipelines already use. */
export function builtinSteps(): CatalogueEntry[] {
  return [
    { kind: 'custom', name: 'Custom step', prompt: 'Describe what this session should do for {issue} ({title}).', description: 'A blank session you write the prompt for.', builtin: true },
    { kind: 'decide', name: 'Answer a waiting item', prompt: defaultPmTriggerPrompt('needsHuman', true), description: 'Handle an item that waits for an answer, as the Waiting rules say.', builtin: true },
    { kind: 'review', name: 'Review', prompt: defaultPmTriggerPrompt('humanReview', true), description: 'Review and accept an item that is ready for review.', builtin: true },
  ]
}

/**
 * Your own kinds, from `step-catalogue.json` next to the user config: `{ "steps": [{ "kind", "name", "prompt", "description"?, "interactive"? }] }`.
 * A broken file is reported, never silently ignored, and never hides the built-ins.
 */
export function readCatalogue(file = stepCataloguePath()): { steps: CatalogueEntry[]; error?: string } {
  const steps = builtinSteps()
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return { steps }
  }
  try {
    const parsed = JSON.parse(raw) as { steps?: unknown }
    if (!parsed || !Array.isArray(parsed.steps)) throw new Error('steps must be an array')
    for (const [index, entry] of parsed.steps.entries()) {
      const item = entry as Record<string, unknown>
      for (const key of ['kind', 'name', 'prompt']) {
        if (typeof item?.[key] !== 'string' || !(item[key] as string).trim()) throw new Error(`steps[${index}].${key} must be a non-empty string`)
      }
      const kind = item.kind as string
      if (steps.some((known) => known.kind === kind)) throw new Error(`steps[${index}]: kind ${kind} already exists`)
      steps.push({
        kind,
        name: item.name as string,
        prompt: item.prompt as string,
        description: typeof item.description === 'string' ? item.description : '',
        ...(typeof item.interactive === 'boolean' ? { interactive: item.interactive } : {}),
        builtin: false,
      })
    }
    return { steps }
  } catch (err) {
    return { steps: builtinSteps(), error: `${file}: ${(err as Error).message}` }
  }
}
