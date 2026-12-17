#!/usr/bin/env node
/*
 * Posts in Slack as one of the workers (its persona name and icon), through the app's bot, for tests: a request from
 * the Project Manager to a Team Manager, say, instead of from a person's account.
 *
 *   node scripts/slack-as.cjs <worker> <channel id> "<text>" [thread_ts]
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const [worker, channel, text, thread] = process.argv.slice(2)
if (!worker || !channel || !text) {
  console.error('usage: slack-as <worker> <channel id> "<text>" [thread_ts]')
  process.exit(2)
}
const configDir = process.env.SOFTDEV_MANAGER_CONFIG ? path.dirname(process.env.SOFTDEV_MANAGER_CONFIG) : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'softdev-manager')
const env = fs.readFileSync(path.join(configDir, 'slack.env'), 'utf8')
const token = (/SLACK_BOT_TOKEN=["']?([^"'\n]+)/.exec(env) || [])[1]
if (!token) throw new Error('no bot token in slack.env')
const config = JSON.parse(fs.readFileSync(path.join(configDir, 'workers', `${worker}.json`), 'utf8'))
const icons = { pm: ':briefcase:', manager: ':compass:', issues: ':hammer_and_wrench:' }
const persona = config.persona || {}
const icon = persona.icon || icons[config.role || 'issues']
const body = { channel, text, username: persona.name || worker, ...(icon.startsWith('https://') ? { icon_url: icon } : { icon_emoji: icon }), ...(thread ? { thread_ts: thread } : {}) }
fetch('https://slack.com/api/chat.postMessage', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) })
  .then((response) => response.json())
  .then((result) => {
    if (!result.ok) throw new Error(result.error)
    console.log(result.ts)
  })
  .catch((error) => {
    console.error(`slack-as failed: ${error.message}`)
    process.exit(1)
  })
