import { listWorkerConfigs, type WorkerConfig } from './worker'

export interface ResolvedPersona {
  /** The name shown on the worker's Slack messages: its display name unless a persona overrides it. */
  name: string
  /** The main word people write after `@` to address it. */
  handle: string
  /** Other words that also reach it. */
  aliases: string[]
  icon?: string
}

const handleFrom = (text: string): string =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31).replace(/-+$/g, '') || 'worker'

/** A worker's Slack identity: its own settings, else its display name, else its id. */
export function personaOf(workerName: string, config: Pick<WorkerConfig, 'persona'> | undefined, displayName?: string): ResolvedPersona {
  const name = config?.persona?.name ?? displayName ?? workerName
  return {
    name,
    handle: config?.persona?.handle ?? handleFrom(name),
    aliases: config?.persona?.aliases ?? [],
    ...(config?.persona?.icon ? { icon: config.persona.icon } : {}),
  }
}

/** Every word that reaches the worker. */
export function handlesOf(persona: ResolvedPersona): string[] {
  return [persona.handle, ...persona.aliases]
}

/**
 * Two workers of a project must not answer to the same word: a message would reach whichever came first. Throws,
 * naming the other worker, when one of this worker's handles or aliases is already taken.
 */
export async function assertHandlesFree(worker: string, config: WorkerConfig): Promise<void> {
  const mine = [...(config.persona?.handle ? [config.persona.handle] : []), ...(config.persona?.aliases ?? [])].map((entry) => entry.toLowerCase())
  if (mine.length === 0) return
  for (const other of await listWorkerConfigs()) {
    if (other.name === worker) continue
    if ((other.config.projectId ?? other.config.project).toLowerCase() !== (config.projectId ?? config.project).toLowerCase()) continue
    const taken = [other.name, ...handlesOf(personaOf(other.name, other.config))].map((entry) => entry.toLowerCase())
    const clash = mine.find((entry) => taken.includes(entry))
    if (clash) throw new Error(`@${clash} already reaches ${other.name}: two workers of a project cannot share a name`)
  }
}
