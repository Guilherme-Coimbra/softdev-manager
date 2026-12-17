import { execFileSync } from 'node:child_process'

/** The CLI tests run `node dist/cli.js`, so the bundles are built once. */
export default function setup(): void {
  execFileSync(process.execPath, ['esbuild.mjs'], { cwd: process.cwd(), stdio: 'ignore' })
}
