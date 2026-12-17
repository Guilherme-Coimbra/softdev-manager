import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

/** A file an advisor gets with its instructions, like the files of a Claude Code project. */
export interface AdvisorFile {
  name: string
  size: number
  updatedAt: string
}

const MAX_FILE_BYTES = 512 * 1024
const MAX_TOTAL_CHARS = 200_000

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, '_') || 'unknown'
}

/** The advisors' folder for one project: shared instructions/files and one folder per advisor. */
export function projectAdvisorDir(root: string, projectId: string): string {
  return join(root, 'advisors', safeName(projectId))
}

export function advisorDir(root: string, projectId: string, advisor: string): string {
  return join(projectAdvisorDir(root, projectId), safeName(advisor))
}

function targetDir(root: string, projectId: string, advisor?: string): string {
  return advisor ? advisorDir(root, projectId, advisor) : projectAdvisorDir(root, projectId)
}

function docsDir(root: string, projectId: string, advisor?: string): string {
  return join(targetDir(root, projectId, advisor), 'docs')
}

function safeFileName(name: string): string {
  const base = basename(name).replace(/[^A-Za-z0-9._ -]/g, '_').trim()
  return base && base !== '.' && base !== '..' ? base.slice(0, 120) : 'file'
}

export async function listAdvisorFiles(root: string, projectId: string, advisor?: string): Promise<AdvisorFile[]> {
  const dir = docsDir(root, projectId, advisor)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const out: AdvisorFile[] = []
  for (const name of names.sort()) {
    try {
      const info = await stat(join(dir, name))
      if (info.isFile()) out.push({ name, size: info.size, updatedAt: info.mtime.toISOString() })
    } catch {
      // a file removed between readdir and stat
    }
  }
  return out
}

export async function saveAdvisorFile(root: string, projectId: string, advisor: string | undefined, name: string, data: Buffer): Promise<AdvisorFile[]> {
  if (data.length > MAX_FILE_BYTES) throw new Error(`${name} is larger than ${Math.round(MAX_FILE_BYTES / 1024)} KB`)
  const dir = docsDir(root, projectId, advisor)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, safeFileName(name)), data)
  return listAdvisorFiles(root, projectId, advisor)
}

export async function deleteAdvisorFile(root: string, projectId: string, advisor: string | undefined, name: string): Promise<AdvisorFile[]> {
  const dir = docsDir(root, projectId, advisor)
  try {
    await rm(join(dir, safeFileName(name)))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  return listAdvisorFiles(root, projectId, advisor)
}

/** The shared instructions of a project's advisors (`advisors/<project>/AGENTS.md`). */
export async function readSharedInstructions(root: string, projectId: string): Promise<string> {
  try {
    return await readFile(join(projectAdvisorDir(root, projectId), 'AGENTS.md'), 'utf8')
  } catch {
    return ''
  }
}

export async function writeSharedInstructions(root: string, projectId: string, text: string): Promise<void> {
  const dir = projectAdvisorDir(root, projectId)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'AGENTS.md'), text)
}

/** Writes an advisor's own AGENTS.md from its brief, so the folder carries its instructions. */
export async function writeAdvisorInstructions(root: string, projectId: string, advisor: string, brief: string): Promise<void> {
  const dir = advisorDir(root, projectId, advisor)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'AGENTS.md'), brief)
}

async function textOf(dir: string, name: string, used: number): Promise<string | undefined> {
  try {
    const text = await readFile(join(dir, name), 'utf8')
    if (text.includes('\u0000')) return undefined
    return text.slice(0, Math.max(0, MAX_TOTAL_CHARS - used))
  } catch {
    return undefined
  }
}

/** The shared and personal text an advisor gets, plus its files (for a model without file tools). */
export async function readAdvisorContext(root: string, projectId: string, advisor: string): Promise<{ shared: string; personal: string; files: { name: string; text: string }[] }> {
  const shared = (await readSharedInstructions(root, projectId)).slice(0, MAX_TOTAL_CHARS)
  let personal = ''
  try {
    personal = (await readFile(join(advisorDir(root, projectId, advisor), 'AGENTS.md'), 'utf8')).slice(0, MAX_TOTAL_CHARS)
  } catch {
    // no personal file yet
  }
  const files: { name: string; text: string }[] = []
  let used = shared.length + personal.length
  for (const [dir, label] of [[projectAdvisorDir(root, projectId), ''], [advisorDir(root, projectId, advisor), '']] as const) {
    const docs = join(dir, 'docs')
    let names: string[]
    try { names = (await readdir(docs)).sort() } catch { continue }
    for (const name of names) {
      if (used >= MAX_TOTAL_CHARS) break
      const text = await textOf(docs, name, used)
      if (text === undefined) continue
      used += text.length
      files.push({ name: label + name, text })
    }
  }
  return { shared, personal, files }
}
