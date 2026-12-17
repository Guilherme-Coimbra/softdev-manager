#!/usr/bin/env node
// Fake `gh` for the tests. Implements exactly the calls of SPEC §8 against the
// JSON world named by FAKE_GH_STATE.
//
// Read-only calls never rewrite the world (so a session running at the same
// time as a poll cannot lose its label changes); every invocation is appended
// to `<FAKE_GH_STATE>.calls.jsonl`.
import { appendFileSync, readFileSync } from 'node:fs'
import { lock, writeJson } from './state.mjs'

const statePath = process.env.FAKE_GH_STATE
if (!statePath) {
  process.stderr.write('fake gh: FAKE_GH_STATE is not set\n')
  process.exit(1)
}
const callsPath = `${statePath}.calls.jsonl`
const argv = process.argv.slice(2)
// One gh call is one critical section over the world.
process.on('exit', lock(statePath))

function readState() {
  return JSON.parse(readFileSync(statePath, 'utf8'))
}

function writeState(state) {
  writeJson(statePath, state)
}

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

function valueOf(flag) {
  const index = argv.indexOf(flag)
  return index >= 0 ? argv[index + 1] : undefined
}

function listOf(flag) {
  const value = valueOf(flag)
  return value ? value.split(',') : []
}

async function main() {
  appendFileSync(callsPath, `${JSON.stringify(argv)}\n`)
  const state = readState()

  const failPrefix = state.failCommand ? state.failCommand.split(' ') : []
  const matchesFailPrefix = failPrefix.every((token, index) => argv[index] === token)
  if (state.failNext > 0 && matchesFailPrefix) {
    const fresh = readState()
    fresh.failNext -= 1
    writeState(fresh)
    fail(`fake gh: injected failure (${argv.slice(0, 2).join(' ')})`)
  }

  const [command, sub] = argv

  if (command === 'repo' && sub === 'view') {
    if (!listOf('--json').includes('nameWithOwner')) fail('fake gh: unsupported repo view fields')
    process.stdout.write(`${JSON.stringify({ nameWithOwner: state.repo })}\n`)
    return
  }

  if (command === 'repo' && sub === 'list') {
    const owner = argv[2]
    const [repoOwner] = state.repo.split('/')
    const repos = owner === repoOwner
      ? [{ nameWithOwner: state.repo, isPrivate: false, description: 'fake repository' }]
      : []
    process.stdout.write(`${JSON.stringify(repos)}\n`)
    return
  }

  if (command === 'api' && sub === 'user') {
    const [owner] = state.repo.split('/')
    process.stdout.write(`${JSON.stringify({ login: owner })}\n`)
    return
  }

  if (command === 'api' && argv.includes('user/orgs')) {
    const [owner] = state.repo.split('/')
    process.stdout.write(`${JSON.stringify([{ login: owner }])}\n`)
    return
  }

  if (command === 'issue' && sub === 'view') {
    const number = argv[2]
    const issue = state.issues[number]
    if (!issue) fail(`fake gh: no issue ${number} in ${state.repo}`)
    const out = {
      number: Number(number),
      title: issue.title,
      body: issue.body ?? '',
      state: issue.state,
      url: issue.url,
      updatedAt: issue.updatedAt ?? '2026-11-12T00:00:00.000Z',
      labels: (issue.labels ?? []).map((name) => ({ name })),
      comments: (issue.comments ?? []).map((comment) => ({ body: comment.body, createdAt: comment.createdAt })),
    }
    process.stdout.write(`${JSON.stringify(out)}\n`)
    return
  }

  if (command === 'issue' && sub === 'list') {
    const all = valueOf('--state') === 'all'
    const fields = listOf('--json')
    const issues = Object.entries(state.issues)
      .filter(([, issue]) => all || issue.state === 'OPEN')
      .map(([number, issue]) => {
        const item = {
          number: Number(number),
          title: issue.title,
          labels: (issue.labels ?? []).map((name) => ({ name })),
          assignees: (issue.assignees ?? []).map((login) => ({ login })),
        }
        if (fields.includes('state')) item.state = issue.state
        if (fields.includes('url')) item.url = issue.url
        if (fields.includes('updatedAt') && issue.updatedAt) item.updatedAt = issue.updatedAt
        return item
      })
    process.stdout.write(`${JSON.stringify(issues)}\n`)
    return
  }

  if (command === 'issue' && sub === 'comment') {
    const number = argv[2]
    if (valueOf('--body-file') !== '-') fail('fake gh: expected --body-file -')
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    const fresh = readState()
    const issue = fresh.issues[number]
    if (!issue) fail(`fake gh: no issue ${number} in ${fresh.repo}`)
    issue.comments = issue.comments ?? []
    issue.comments.push({ body, createdAt: new Date().toISOString() })
    writeState(fresh)
    process.stdout.write(`https://github.com/${fresh.repo}/issues/${number}#issuecomment-1\n`)
    return
  }

  if (command === 'issue' && sub === 'edit') {
    const number = argv[2]
    const label = valueOf('--add-label')
    const removed = valueOf('--remove-label')
    if (!label && !removed) fail('fake gh: unsupported issue edit')
    const fresh = readState()
    const issue = fresh.issues[number]
    if (!issue) fail(`fake gh: no issue ${number} in ${fresh.repo}`)
    issue.labels = issue.labels ?? []
    if (label && !issue.labels.includes(label)) issue.labels.push(label)
    if (removed) issue.labels = issue.labels.filter((entry) => entry !== removed)
    writeState(fresh)
    process.stdout.write(`https://github.com/${fresh.repo}/issues/${number}\n`)
    return
  }

  if (command === 'pr' && sub === 'diff') {
    const number = argv[2]
    const pull = state.pullRequests?.[number]
    if (!pull) fail(`fake gh: no pull request ${number} in ${state.repo}`)
    process.stdout.write(pull.diff ?? '')
    return
  }

  if (command === 'pr' && sub === 'list') {
    const stateFilter = (valueOf('--state') ?? 'open').toLowerCase()
    const limit = Number(valueOf('--limit') ?? 30)
    const [owner, name] = state.repo.split('/')
    const pulls = Object.entries(state.pullRequests ?? {})
      .map(([number, pull]) => {
        const closing = []
        for (const [issueNumber, issue] of Object.entries(state.issues)) {
          const linked = [...(issue.linkedPrs ?? []), ...(issue.mergedPrs ?? [])]
          if (!linked.includes(Number(number))) continue
          closing.push({
            number: Number(issueNumber),
            repository: { name, owner: { login: owner } },
          })
        }
        const closingIssuesReferences = [...new Map(closing.map((ref) => [ref.number, ref])).values()]
        return {
          ...pull,
          number: pull.number ?? Number(number),
          closingIssuesReferences: pull.closingIssuesReferences ?? closingIssuesReferences,
          statusCheckRollup: pull.statusCheckRollup ?? [],
        }
      })
      .filter((pull) => stateFilter === 'all' || pull.state.toLowerCase() === stateFilter)
      .slice(0, Number.isFinite(limit) ? limit : 30)
    process.stdout.write(`${JSON.stringify(pulls)}\n`)
    return
  }

  if (command === 'pr' && sub === 'view') {
    const number = argv[2]
    const pull = state.pullRequests?.[number]
    if (!pull) fail(`fake gh: no pull request ${number} in ${state.repo}`)
    process.stdout.write(`${JSON.stringify(pull)}\n`)
    return
  }

  if (command === 'pr' && sub === 'merge') {
    const number = argv[2]
    const fresh = readState()
    const pull = fresh.pullRequests?.[number]
    if (!pull) fail(`fake gh: no pull request ${number} in ${fresh.repo}`)
    pull.state = 'MERGED'
    pull.merged = true
    writeState(fresh)
    process.stdout.write(`https://github.com/${fresh.repo}/pull/${number}\n`)
    return
  }

  if (command === 'pr' && sub === 'comment') {
    const number = argv[2]
    if (valueOf('--body-file') !== '-') fail('fake gh: expected --body-file -')
    const chunks = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    const fresh = readState()
    const pull = fresh.pullRequests?.[number]
    if (!pull) fail(`fake gh: no pull request ${number} in ${fresh.repo}`)
    pull.comments = pull.comments ?? []
    pull.comments.push({ body, createdAt: new Date().toISOString() })
    writeState(fresh)
    process.stdout.write(`https://github.com/${fresh.repo}/pull/${number}#issuecomment-1\n`)
    return
  }

  if (command === 'api' && sub && /^repos\/[^/]+\/[^/]+\/issues\/\d+\/sub_issues/.test(sub)) {
    const number = Number(sub.split('/')[4])
    const children = state.issues[number]?.subIssues ?? []
    process.stdout.write(children.map((ref) => `${String(ref).split('#')[1]}\thttps://api.github.com/repos/${String(ref).split('#')[0]}`).join('\n') + '\n')
    return
  }

  if (command === 'api' && sub && /^repos\/[^/]+\/[^/]+\/issues\?state=open/.test(sub) && (valueOf('--jq') ?? '').includes('sub_issues_summary')) {
    const rows = Object.entries(state.issues)
      .filter(([, issue]) => (issue.subIssues ?? []).length > 0)
      .map(([number, issue]) => `${number}\t${issue.title}\t${issue.subIssues.length}`)
    process.stdout.write(rows.join('\n') + '\n')
    return
  }

  if (command === 'api' && sub && /^repos\/[^/]+\/[^/]+\/issues\?state=(open|all)/.test(sub)) {
    const open = sub.includes('state=open')
    const rows = Object.entries(state.issues)
      .filter(([, issue]) => !open || (issue.state ?? 'OPEN') === 'OPEN')
      .map(([number, issue]) => `${number}\t${issue.type ?? ''}`)
    process.stdout.write(rows.join('\n') + '\n')
    return
  }

  if (command === 'api' && sub && /^repos\/[^/]+\/[^/]+\/labels/.test(sub)) {
    const names = [...new Set(Object.values(state.issues).flatMap((issue) => issue.labels ?? []))]
    process.stdout.write(names.join('\n') + '\n')
    return
  }

  if (command === 'api' && sub && /^orgs\/[^/]+\/issue-types$/.test(sub)) {
    process.stdout.write((state.issueTypes ?? []).join('\n') + '\n')
    return
  }

  if (command === 'api' && sub && /^repos\/[^/]+\/[^/]+\/issues\/\d+\/timeline$/.test(sub)) {
    const number = Number(sub.split('/')[4])
    const events = state.issues[number]?.labelEvents ?? []
    process.stdout.write(events.map((event) => `${event.at}\t${event.event}\t${event.label}`).join('\n') + '\n')
    return
  }

  if (command === 'api' && sub && /^repos\/[^/]+\/[^/]+$/.test(sub)) {
    const methods = state.mergeMethods ?? { merge: true, squash: true, rebase: false }
    process.stdout.write(`${JSON.stringify({
      allow_merge_commit: methods.merge === true,
      allow_squash_merge: methods.squash === true,
      allow_rebase_merge: methods.rebase === true,
    })}\n`)
    return
  }

  if (command === 'api' && sub && sub.startsWith('orgs/')) {
    const match = /^orgs\/([^/]+)\/actions\/variables\/([^/]+)$/.exec(sub)
    if (!match) fail(`fake gh: unsupported api path ${sub}`)
    if (valueOf('--jq') !== '.value') fail('fake gh: expected --jq .value')
    const value = state.variables?.[match[2]]
    if (value === undefined) fail(`fake gh: variable ${match[2]} not found`)
    process.stdout.write(`${value}\n`)
    return
  }

  if (command === 'api' && sub === 'graphql') {
    const query = argv.find((arg) => arg.startsWith('query=')) ?? ''
    if (query.includes('blockedBy')) {
      const number = Number(argv.find((arg) => /^number=\d+$/.test(arg))?.split('=')[1])
      const issue = state.issues[number]
      if (!issue) fail(`fake gh: no issue ${number}`)
      const nodes = (issue.blockedBy ?? []).map((entry) => {
        const raw = String(entry)
        const hash = raw.lastIndexOf('#')
        const repoName = hash >= 0 ? raw.slice(0, hash) : state.repo
        const blockerNumber = Number(hash >= 0 ? raw.slice(hash + 1) : raw)
        const blocker = state.issues[blockerNumber]
        const merged = blocker?.mergedPrs ?? []
        return {
          number: blockerNumber,
          state: blocker?.state ?? 'OPEN',
          url: blocker?.url ?? `https://github.com/${repoName}/issues/${blockerNumber}`,
          repository: { nameWithOwner: repoName },
          closedByPullRequestsReferences: {
            nodes: merged.map((pr) => ({ number: pr, state: 'MERGED', merged: true })),
          },
        }
      })
      process.stdout.write(
        `${JSON.stringify({ data: { repository: { issue: { blockedBy: { pageInfo: { hasNextPage: false }, nodes } } } } })}\n`,
      )
      return
    }
    if (query.includes('reviews(last')) {
      const number = Number(argv.find((arg) => /^number=\d+$/.test(arg))?.split('=')[1])
      const issue = state.issues[number]
      if (!issue) fail(`fake gh: no issue ${number}`)
      const byPr = new Map()
      for (const entry of issue.prComments ?? []) {
        const list = byPr.get(entry.pr) ?? []
        list.push({ body: entry.body, createdAt: entry.createdAt })
        byPr.set(entry.pr, list)
      }
      const nodes = [...byPr].map(([pr, comments]) => ({ number: pr, comments: { nodes: comments }, reviews: { nodes: [] } }))
      process.stdout.write(`${JSON.stringify({ data: { repository: { issue: { closedByPullRequestsReferences: { nodes } } } } })}\n`)
      return
    }
    if (query.includes('closedByPullRequestsReferences')) {
      const number = Number(argv.find((arg) => /^number=\d+$/.test(arg))?.split('=')[1])
      const issue = state.issues[number]
      if (!issue) fail(`fake gh: no dependency issue ${number}`)
      const compact = query.replace(/\s+/g, ' ')
      if (compact.includes('nodes { number }') && !compact.includes('state merged')) {
        const nodes = (issue.linkedPrs ?? issue.mergedPrs ?? []).map((pr) => ({ number: pr }))
        process.stdout.write(`${JSON.stringify({ data: { repository: { issue: { closedByPullRequestsReferences: { nodes } } } } })}\n`)
        return
      }
      const nodes = (issue.mergedPrs ?? []).map((pr) => ({ number: pr, state: 'MERGED', merged: true }))
      process.stdout.write(`${JSON.stringify({ data: { repository: { issue: { number, state: issue.state, closedByPullRequestsReferences: { nodes } } } } })}\n`)
      return
    }
    if (!argv.includes('--paginate')) fail('fake gh: expected --paginate')
    const nodes = (state.board ?? []).map((item) => ({
      content: { number: item.number, state: item.state, repository: { nameWithOwner: item.repo } },
      status: { name: item.column },
      scope: item.scope ? { name: item.scope } : null,
      priority: item.priority ? { name: item.priority } : null,
    }))
    const out = {
      data: {
        organization: {
          projectV2: { items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } },
        },
      },
    }
    process.stdout.write(`${JSON.stringify(out)}\n`)
    return
  }

  fail(`fake gh: unsupported command: ${argv.join(' ')}`)
}

main().catch((err) => fail(`fake gh: ${err?.message ?? err}`))
