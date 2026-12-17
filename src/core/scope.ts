/**
 * A worker's scope: which open issues it may pick. Rules are combined with AND; a rule
 * lists values and matches when the issue has ANY of them. Projects differ in how they
 * express a sprint (a label, an issue type, a milestone), so each way is a "kind".
 *
 * To add a kind (a milestone, say): add an entry to SCOPE_KINDS, put the value in
 * ScopeFacts, fill it where the facts are gathered (workerRuntime) and offer its values
 * in the console's scope options. Nothing else knows the list of kinds.
 */
export interface ScopeRule {
  kind: string
  values: string[]
}

export interface ScopeFacts {
  labels: string[]
  type?: string
  milestone?: string
  /** The scope's parent issues (owner/repo#n) this issue sits under, at any depth. */
  ancestors?: string[]
}

interface ScopeKind {
  title: string
  /** One line for the console, saying what a value of this kind means. */
  hint: string
  /** The issue's values for this kind. */
  read(facts: ScopeFacts): string[]
  /** An error text when a value is malformed. */
  invalid?(value: string): string | undefined
}

export const ISSUE_REF = /^[^/\s#]+\/[^/\s#]+#\d+$/

export const SCOPE_KINDS: Record<string, ScopeKind> = {
  label: { title: 'Label', hint: 'Issues that carry this label.', read: (facts) => facts.labels },
  type: {
    title: 'Issue type',
    hint: 'Issues of this GitHub issue type.',
    read: (facts) => (facts.type ? [facts.type] : []),
  },
  parent: {
    title: 'Parent issue',
    hint: 'Issues under this parent issue (its sub-issues, at any depth), in any repository. Use it to scope a worker to a sprint that is an issue.',
    read: (facts) => facts.ancestors ?? [],
    invalid: (value) => (ISSUE_REF.test(value) ? undefined : 'must look like owner/repo#123'),
  },
}

/** Validates the `scope` of a worker config and returns the normalized rules. */
export function parseScope(raw: unknown, file = 'worker config'): ScopeRule[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new Error(`${file}: scope must be an array of rules`)
  return raw.map((rule, index) => {
    const value = rule as { kind?: unknown; values?: unknown }
    if (typeof rule !== 'object' || rule === null) throw new Error(`${file}: scope[${index}] must be an object`)
    if (typeof value.kind !== 'string' || !(value.kind in SCOPE_KINDS)) {
      throw new Error(`${file}: scope[${index}].kind must be one of ${Object.keys(SCOPE_KINDS).join(', ')}`)
    }
    if (!Array.isArray(value.values) || value.values.length === 0 || value.values.some((v) => typeof v !== 'string' || !v.trim())) {
      throw new Error(`${file}: scope[${index}].values must be a non-empty array of values`)
    }
    const values = [...new Set((value.values as string[]).map((v) => v.trim()))]
    for (const entry of values) {
      const problem = SCOPE_KINDS[value.kind].invalid?.(entry)
      if (problem) throw new Error(`${file}: scope[${index}] value "${entry}" ${problem}`)
    }
    return { kind: value.kind, values }
  })
}

/** The rules a worker config means: its scope plus the older `requiredLabels` (one rule per label). */
export function effectiveScope(config: { scope?: ScopeRule[]; requiredLabels?: string[] }): ScopeRule[] {
  return [
    ...(config.scope ?? []),
    ...(config.requiredLabels ?? []).map((label) => ({ kind: 'label', values: [label] })),
  ]
}

/** Kinds the rules use, so only the facts that are needed get fetched. */
export function scopeKinds(rules: ScopeRule[]): string[] {
  return [...new Set(rules.map((rule) => rule.kind))]
}

export function evaluateScope(rules: ScopeRule[], facts: ScopeFacts): { ok: true } | { ok: false; detail: string } {
  const failed: string[] = []
  for (const rule of rules) {
    const kind = SCOPE_KINDS[rule.kind]
    if (!kind) continue
    const have = kind.read(facts)
    if (rule.values.some((value) => have.includes(value))) continue
    const wanted = rule.values.join(' or ')
    failed.push(rule.kind === 'label' ? `requires ${wanted}` : `requires ${kind.title.toLowerCase()} ${wanted}`)
  }
  return failed.length === 0 ? { ok: true } : { ok: false, detail: failed.join(', ') }
}
