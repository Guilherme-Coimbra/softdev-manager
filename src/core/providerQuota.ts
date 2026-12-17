import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface QuotaOutage {
  retryAt: number
  probe?: true | string
  /** The provider rejected its login (subscription ended): every model of the profile is out, under `quotaKey({ profile })`. */
  kind?: 'auth'
}

export function quotaKey(settings: { profile?: string; model?: string }): string {
  return JSON.stringify([settings.profile, settings.model])
}

/** Reset times and launched probes survive owner restarts. */
export class ProviderQuota extends Map<string, QuotaOutage> {
  private readonly file: string

  constructor(root: string) {
    super()
    this.file = join(root, 'provider-quota.json')
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, QuotaOutage>
      for (const [key, outage] of Object.entries(saved)) {
        if (Number.isFinite(outage?.retryAt)) {
          this.set(key, { retryAt: outage.retryAt, ...(typeof outage.probe === 'string' ? { probe: outage.probe } : {}), ...(outage.kind === 'auth' ? { kind: 'auth' as const } : {}) })
        }
      }
    } catch {
      // An absent or unreadable cache starts empty.
    }
  }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const saved = Object.fromEntries([...this].filter(([, outage]) => Number.isFinite(outage.retryAt)))
    writeFileSync(`${this.file}.tmp`, JSON.stringify(saved), { mode: 0o600 })
    renameSync(`${this.file}.tmp`, this.file)
  }
}
