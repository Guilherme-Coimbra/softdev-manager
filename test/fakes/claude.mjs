#!/usr/bin/env node
// Fake headless `claude` for the tests. Requires -p, --session-id and
// --permission-prompts none, records its argv/cwd/ANTHROPIC_* environment,
// applies its scenario to the fake gh world, and prints stream-json lines.
import { readFileSync } from 'node:fs'
import { updateJson } from './state.mjs'

const scenarioPath = process.env.FAKE_CLAUDE_SCENARIO
const recordPath = process.env.FAKE_CLAUDE_RECORD
const ghStatePath = process.env.FAKE_GH_STATE

const argv = process.argv.slice(2)

function valueOf(flag) {
  const index = argv.indexOf(flag)
  return index >= 0 ? argv[index + 1] : undefined
}

const sessionId = valueOf('--session-id') ?? valueOf('--resume')

if (recordPath) {
  const anthropic = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('ANTHROPIC_')) anthropic[key] = value
  }
  let stdinState = 'unknown'
  try {
    stdinState = readFileSync('/proc/self/fd/0').length === 0 ? 'eof' : 'data'
  } catch {
    stdinState = 'error'
  }
  updateJson(recordPath, (records) => void records.push({ argv, cwd: process.cwd(), env: anthropic, stdin: stdinState }), [])
}

function emit(line) {
  process.stdout.write(`${JSON.stringify(line)}\n`)
}

const headless = argv.includes('-p')
if (!sessionId || (headless && valueOf('--permission-prompts') !== 'none')) {
  process.stderr.write('fake claude: requires --session-id or --resume; headless also requires -p and --permission-prompts none\n')
  process.exit(64)
}

const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'))
const runNameForIssue = valueOf('-n') ?? ''
const issueNumber = /#(\d+)/.exec(runNameForIssue)?.[1] ?? String(scenario.issue ?? '42')

function applyStep(step) {
  if (!ghStatePath) return
  updateJson(ghStatePath, (state) => {
  const issue = state.issues?.[issueNumber]
  if (!issue) throw new Error(`fake claude: no issue ${issueNumber} in the fake gh world`)
  issue.labels = issue.labels ?? []
  issue.comments = issue.comments ?? []
  if (step.removeLabel) issue.labels = issue.labels.filter((label) => label !== step.removeLabel)
  if (step.addLabel && !issue.labels.includes(step.addLabel)) issue.labels.push(step.addLabel)
  if (step.comment) issue.comments.push({ body: step.comment, createdAt: new Date().toISOString() })
  if (step.close) issue.state = 'CLOSED'
  })
}

emit({
  type: 'system',
  subtype: 'init',
  session_id: sessionId,
  model: valueOf('--model') ?? 'fake-model',
  permissionMode: valueOf('--permission-mode') ?? 'default',
  cwd: process.cwd(),
})

const runName = valueOf('-n') ?? ''
const stageKey = Object.keys(scenario.stepsByStage ?? {})
  .sort((a, b) => b.length - a.length)
  .find((key) => runName.includes(key))
const steps = stageKey ? scenario.stepsByStage[stageKey] : (scenario.steps ?? [])
for (const [index, step] of steps.entries()) {
  if (step.sleep) await new Promise((resolve) => setTimeout(resolve, step.sleep))
  applyStep(step)
  emit({
    type: 'assistant',
    message: { content: [{ type: 'text', text: `step ${index + 1}` }] },
    session_id: sessionId,
  })
}

if (scenario.hang || scenario.hangStages?.some((stage) => runName.includes(stage))) {
  // Wait until killed; the run never finishes on its own.
  setInterval(() => {}, 1000)
  setTimeout(() => process.exit(0), 30_000) // never outlive a test run by much
} else {
  if (scenario.result !== null) {
    let result = scenario.result ?? {}
    if (runName.endsWith(' planner') && scenario.plannerResults) {
      const records = JSON.parse(readFileSync(recordPath, 'utf8'))
      const index = records.filter((record) => (record.argv[record.argv.indexOf('-n') + 1] ?? '').endsWith(' planner')).length - 1
      result = scenario.plannerResults[Math.min(index, scenario.plannerResults.length - 1)]
    }
    emit({
      type: 'result',
      subtype: result.subtype ?? 'success',
      is_error: result.isError ?? false,
      session_id: sessionId,
      num_turns: result.numTurns ?? 1,
      duration_ms: result.durationMs ?? 100,
      total_cost_usd: result.costUsd ?? 0,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.modelUsage ? { modelUsage: result.modelUsage } : {}),
      permission_denials: result.permissionDenials ?? [],
      result: result.text ?? 'done',
    })
  }
  process.exit(scenario.exitCode ?? 0)
}
