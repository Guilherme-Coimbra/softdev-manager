#!/usr/bin/env node
/*
 * Browser check of the console (run before a deploy): loads it in Chromium at desktop and phone width, opens every
 * view, a worker page and the Configuration pages, a meeting and its form; fails on any page error or console error.
 * On a phone it also checks that Meetings and Configuration offer their own lists (the side panels are overlays).
 * Screenshots go to ./tmp/ui-check/.
 *
 *   node scripts/ui-check.cjs [base-url]      (default http://127.0.0.1:4319, the token from the journal)
 *
 * Needs playwright-core and a Chromium from `npx playwright install chromium`. PLAYWRIGHT_CORE may point at the
 * playwright-core folder; otherwise the script looks in node_modules and in npx's cache.
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

function playwrightCore() {
  const candidates = [process.env.PLAYWRIGHT_CORE, path.join(__dirname, '..', 'node_modules', 'playwright-core')]
  const npx = path.join(os.homedir(), '.npm', '_npx')
  if (fs.existsSync(npx)) for (const dir of fs.readdirSync(npx)) candidates.push(path.join(npx, dir, 'node_modules', 'playwright-core'))
  for (const candidate of candidates) if (candidate && fs.existsSync(path.join(candidate, 'package.json'))) return require(candidate)
  throw new Error('playwright-core not found: set PLAYWRIGHT_CORE or run `npx playwright install chromium` once')
}

function chromiumPath() {
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright')
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((dir) => /^chromium-\d+$/.test(dir)).sort() : []
  for (const dir of dirs.reverse()) {
    const exe = path.join(cache, dir, 'chrome-linux64', 'chrome')
    if (fs.existsSync(exe)) return exe
  }
  return undefined
}

async function main() {
  const { chromium } = playwrightCore()
  const base = process.argv[2] || 'http://127.0.0.1:4319'
  const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
  const token = fs.readFileSync(path.join(data, 'softdev-manager', 'console-token'), 'utf8').trim()
  const out = path.join(__dirname, '..', 'tmp', 'ui-check')
  fs.rmSync(out, { recursive: true, force: true })
  fs.mkdirSync(out, { recursive: true })
  const browser = await chromium.launch({ ...(chromiumPath() ? { executablePath: chromiumPath() } : {}) })
  const problems = []
  const viewports = [
    { name: 'desktop', width: 1280, height: 860, schemes: ['dark', 'light'] },
    { name: 'phone', width: 390, height: 844, schemes: ['dark', 'light'] },
  ]
  for (const viewport of viewports) {
    const phone = viewport.name === 'phone'
    for (const scheme of viewport.schemes) {
      const label = `${viewport.name}/${scheme}`
      const page = await browser.newPage({
        viewport: { width: viewport.width, height: viewport.height },
        colorScheme: scheme,
        ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
      })
      page.on('pageerror', (error) => problems.push(`${label} page error: ${error.message}`))
      page.on('console', (message) => { if (message.type() === 'error') problems.push(`${label} console error: ${message.text()}`) })
      page.on('response', (response) => { if (response.status() >= 400) problems.push(`${label} HTTP ${response.status()}: ${response.url()}`) })
      const shot = (name) => page.screenshot({ path: path.join(out, `${viewport.name}-${scheme}-${name}.png`) })
      const openView = async (view) => {
        // At phone width the side panels are overlays: three views have a bar button, the rest live behind ☰.
        if (phone && ['week', 'meetings', 'subscriptions'].includes(view)) await page.click(`.mobile-bar [data-view="${view}"]`)
        else if (phone) {
          await page.click('#mobileGlobal')
          await page.waitForTimeout(200)
          await page.click(`#global [data-view="${view}"]`)
        } else await page.click(`#global [data-view="${view}"]`)
        await page.waitForTimeout(900)
      }
      await page.goto(`${base}/#token=${token}`)
      await page.waitForSelector('#roster .rrow, #roster .rempty', { state: 'attached', timeout: 15000 })
      await page.waitForTimeout(800)
      await shot('explorer')
      const row = page.locator('#roster .rrow').first()
      if (await row.count()) {
        if (phone) { await page.click('#mobileHierarchy'); await page.waitForTimeout(300) }
        await row.locator('.rname').click()
        await page.waitForTimeout(1200)
        await shot('worker')
        const session = page.locator('#workerView .srow').first()
        if (await session.count()) {
          await session.click()
          await page.waitForTimeout(1000)
          await shot('session')
          const back = page.locator('#backToWorker')
          if (!(await back.isVisible())) problems.push(`${label}: no way back from a session to its worker`)
          else { await back.click(); await page.waitForTimeout(800) }
        }
        const configure = page.locator('#workerView [data-worker-configure]')
        if (await configure.count()) { await configure.click(); await page.waitForTimeout(1200); await shot('worker-config') }
        else problems.push(`${label}: the worker page has no Configure button`)
      }
      for (const view of ['week', 'subscriptions', 'dashboard', 'notifications', 'meetings', 'config', 'archive', 'settings']) {
        await openView(view)
        await shot(view)
      }
      // Every dashboard tab, so the charts and the audit table are checked too.
      await openView('dashboard')
      for (const tab of ['overview', 'delivery', 'spend', 'activity']) {
        await page.click(`[data-dash-tab="${tab}"]`)
        await page.waitForTimeout(700)
        await shot(`dashboard-${tab}`)
      }
      await page.click('[data-dash-tab="delivery"]')
      try { await page.waitForSelector('#dashMetric', { timeout: 5000 }) } catch { /* reported below */ }
      if (await page.locator('#dashMetric').count()) {
        await page.selectOption('#dashMetric', 'cycle')
        await page.waitForTimeout(600)
        await shot('dashboard-metric')
        await page.selectOption('#dashMetric', 'completed')
      } else problems.push(`${label}: the delivery tab has no metric history chart`)
      const scorecard = page.locator('#dashboardView .chart-card', { hasText: 'Model scorecard' }).first()
      if (await scorecard.count()) { await scorecard.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('dashboard-scorecard') }
      else problems.push(`${label}: no model scorecard`)
      // Settings → Try it opens its own window with the saved model; close it without starting anything.
      await openView('settings')
      const firstProvider = page.locator('.sx-pitem').first()
      if (await firstProvider.count()) {
        await firstProvider.click()
        await page.waitForTimeout(400)
        const tryButton = page.locator('#settingsView button', { hasText: 'Try it' }).first()
        if (await tryButton.count()) {
          await tryButton.click()
          await page.waitForTimeout(400)
          await shot('try-dialog')
          if (!(await page.locator('#tryDialog[open]').count())) problems.push(`${label}: Settings → Try it opens no window`)
          else { await page.click('#tryClose'); await page.waitForTimeout(300) }
        } else problems.push(`${label}: a provider has no Try it button`)
      }
      await openView('config')
      // A Team Manager's pipelines: the model of each step is on its pipeline card, and the diagram toggles.
      const managerScope = page.locator('[data-config-scope$=":manager"]').first()
      if (await managerScope.count()) {
        await managerScope.click()
        await page.waitForTimeout(1200)
        const pipelines = page.locator('.cfg-card', { hasText: 'Pipelines' }).first()
        if (await pipelines.count()) {
          await pipelines.scrollIntoViewIfNeeded()
          await page.waitForTimeout(300)
          await shot('config-pipelines')
          const firstDiagram = page.locator('.pipe-thumb > summary').first()
          if (await firstDiagram.count()) { await firstDiagram.click(); await page.waitForTimeout(400); await shot('config-pipelines-open') }
        }
        const advisorsScope = page.locator('[data-config-scope="advisors"]').first()
        if (await advisorsScope.count()) {
          await advisorsScope.click()
          await page.waitForTimeout(700)
          await shot('config-advisors')
        }
        const advisorScope = page.locator('[data-config-scope^="advisor:"]').first()
        if (await advisorScope.count()) {
          await advisorScope.click()
          await page.waitForTimeout(700)
          await shot('config-advisor')
        }
        await openView('config')
      }
      // The project word in the list opens and closes its roles, also when it is the active project.
      const projectToggle = page.locator('[data-config-project-toggle]').first()
      if (await projectToggle.count()) {
        const before = await projectToggle.getAttribute('aria-expanded')
        await projectToggle.click()
        await page.waitForTimeout(300)
        const after = await projectToggle.getAttribute('aria-expanded')
        if (before === after) problems.push(`${label}: the project word does not open or close its list`)
        await shot('config-toggled')
        if (after === 'false') { await projectToggle.click(); await page.waitForTimeout(300) }
      } else problems.push(`${label}: Configuration has no project in its list`)
      if (phone) {
        if (!(await page.locator('.config-phone-list').isVisible())) problems.push(`${label}: Configuration has no list page on a phone`)
        const firstScope = page.locator('.config-phone-list [data-config-scope]').first()
        if (await firstScope.count()) {
          await firstScope.click()
          await page.waitForTimeout(700)
          await shot('config-page')
          if (!(await page.locator('#configBack').isVisible())) problems.push(`${label}: a Configuration page on a phone has no back to the list`)
          else { await page.click('#configBack'); await page.waitForTimeout(400); await shot('config-list') }
        }
      } else {
        for (const scope of await page.$$eval('[data-config-scope]', (els) => [...new Set(els.map((el) => el.getAttribute('data-config-scope')))])) {
          await page.click(`[data-config-scope="${scope}"]`)
          await page.waitForTimeout(700)
        }
      }
      await openView('meetings')
      if (phone && !(await page.locator('#newMeetingMain').isVisible())) problems.push(`${label}: Meetings on a phone shows no New meeting button`)
      const meeting = page.locator(phone ? '#meetingsView [data-meeting-open]' : '#meetingsSide [data-meeting-open]').first()
      if (await meeting.count()) {
        await meeting.click()
        await page.waitForTimeout(900)
        await shot('meeting')
        if (!(await page.locator('#meetingBack').isVisible())) problems.push(`${label}: an open meeting has no way back to the list`)
        else { await page.click('#meetingBack'); await page.waitForTimeout(400) }
      }
      await page.click(phone ? '#newMeetingMain' : '#newMeeting')
      await page.waitForTimeout(500)
      await shot('meeting-form')
      await page.close()
    }
  }
  await browser.close()
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exit(1)
  }
  console.log(`ui-check: no errors (screenshots in ${out})`)
}

main().catch((error) => {
  console.error(`ui-check failed: ${error.message.split('\n')[0]}`)
  process.exit(1)
})
