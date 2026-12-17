export function lock(path: string): () => void
export function writeJson(path: string, value: unknown): void
export function updateJson<T>(path: string, mutate: (current: T) => T | void, initial?: T): void
