import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { deleteAdvisorFile, listAdvisorFiles, readAdvisorContext, readSharedInstructions, saveAdvisorFile, writeAdvisorInstructions, writeSharedInstructions } from '../src/core/advisorContext'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function root(): string {
  const path = mkdtempSync(join(tmpdir(), 'sdm-advisor-'))
  roots.push(path)
  return path
}

describe('advisor folders', () => {
  it('keeps shared instructions and docs, then each advisor’s own', async () => {
    const dir = root()
    await writeSharedInstructions(dir, 'acme', '# House view\nWe build tools for small teams.')
    await saveAdvisorFile(dir, 'acme', undefined, 'market.md', Buffer.from('Teams pay for saved time.'))
    await writeAdvisorInstructions(dir, 'acme', 'morgan', 'You are MorganF, a product expert.')
    await saveAdvisorFile(dir, 'acme', 'morgan', 'product.md', Buffer.from('Users want fewer steps.'))

    expect(await readSharedInstructions(dir, 'acme')).toBe('# House view\nWe build tools for small teams.')
    expect((await listAdvisorFiles(dir, 'acme')).map((file) => file.name)).toEqual(['market.md'])
    expect((await listAdvisorFiles(dir, 'acme', 'morgan')).map((file) => file.name)).toEqual(['product.md'])
    expect(await readAdvisorContext(dir, 'acme', 'morgan')).toEqual({
      shared: '# House view\nWe build tools for small teams.',
      personal: 'You are MorganF, a product expert.',
      files: [
        { name: 'market.md', text: 'Teams pay for saved time.' },
        { name: 'product.md', text: 'Users want fewer steps.' },
      ],
    })

    await deleteAdvisorFile(dir, 'acme', 'morgan', 'product.md')
    expect(await listAdvisorFiles(dir, 'acme', 'morgan')).toEqual([])
  })

  it('keeps advisors apart and refuses a file over the limit', async () => {
    const dir = root()
    await saveAdvisorFile(dir, 'acme', 'a', 'one.md', Buffer.from('a'))
    await saveAdvisorFile(dir, 'acme', 'b', 'two.md', Buffer.from('b'))
    expect((await listAdvisorFiles(dir, 'acme', 'a')).map((file) => file.name)).toEqual(['one.md'])
    expect((await listAdvisorFiles(dir, 'acme', 'b')).map((file) => file.name)).toEqual(['two.md'])
    await expect(saveAdvisorFile(dir, 'acme', 'a', 'big.md', Buffer.alloc(600 * 1024))).rejects.toThrow('larger than')
  })
})
