#!/usr/bin/env node
// Fake tmux: run the requested shell command detached and print its pane pid.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'

const args = process.argv.slice(2)
if (args.includes('capture-pane')) {
  process.stdout.write(`fake terminal\n$ ${process.env.FAKE_TMUX_READY ? '\nbypass permissions on' : ''}`)
  process.exit(0)
}
if (args.includes('send-keys')) {
  if (process.env.FAKE_TMUX_LOG) appendFileSync(process.env.FAKE_TMUX_LOG, `${JSON.stringify(args)}\n`)
  process.exit(0)
}
const command = args.at(-1)
const cwdIndex = args.indexOf('-c')
const cwd = cwdIndex >= 0 ? args[cwdIndex + 1] : process.cwd()
const child = spawn('/bin/sh', ['-c', command], {
  cwd,
  env: process.env,
  detached: true,
  stdio: 'ignore',
})
child.unref()
process.stdout.write(`${child.pid}\n`)
