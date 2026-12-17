/* Settings app: edits ~/.config/softdev-manager/config.json through /api/config.
 * Changes are a draft until "Save changes"; keys never come back from the server. */
(function () {
  const MASK = '••••••••'
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
  const SECRET = /(TOKEN|KEY|SECRET|PASSWORD)/i
  const TABS = [
    ['providers', 'Providers & accounts'],
    ['general', 'General'],
    ['stages', 'Stage defaults'],
    ['fallbacks', 'Fallbacks'],
    ['repos', 'Repositories'],
    ['prices', 'Model prices'],
    ['connections', 'Connections'],
  ]

  function h(tag, props, ...kids) {
    const el = document.createElement(tag)
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') el.className = value
      else if (key === 'text') el.textContent = value
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value)
      else if (key === 'value') el.value = value
      else if (value === true) el.setAttribute(key, '')
      else el.setAttribute(key, value)
    }
    for (const kid of kids.flat()) {
      if (kid === undefined || kid === null || kid === false) continue
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)))
    }
    return el
  }

  /** Canonical form for change detection: empty objects and arrays count as absent. */
  function canon(value) {
    if (Array.isArray(value)) return value.map(canon)
    if (value && typeof value === 'object') {
      const out = {}
      for (const [k, v] of Object.entries(value)) {
        const c = canon(v)
        if (!(c && typeof c === 'object' && Object.keys(c).length === 0)) out[k] = c
      }
      return out
    }
    return value
  }
  const snapshot = (value) => JSON.stringify(canon(value))
  const varName = (profile, account) => (profile + '_KEY_' + account).toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  const hostOf = (url) => { try { return new URL(url).host } catch { return url || '' } }
  const isOllamaCloud = (profile) => hostOf((profile.env || {}).ANTHROPIC_BASE_URL) === 'ollama.com'
  const refName = (value) => { const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value || ''); return m ? m[1] : '' }
  const money = (v) => '$' + Number(v || 0).toFixed(v >= 10 ? 0 : 2)
  const count = (v) => v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k' : String(Math.round(v))

  function mount(opts) {
    const root = opts.root
    const api = async (path, options) => (await opts.api(path, options)).json()
    const post = (path, body) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const st = {
      tab: 'providers', draft: null, saved: '', meta: { path: '', envFiles: {}, missing: [] },
      accounts: {}, stageNames: [], selected: '', pricing: null, conn: null, priceProvider: '', pendingKeys: {}, usage: {}, range: '7d', error: '', notice: '', saving: false, loading: true,
    }
    let pane, bar

    const pricesDirty = () => st.pricing && st.pricing.book && snapshot(st.pricing.book) !== st.pricing.saved
    const dirty = () => (st.tab === 'prices' ? Boolean(pricesDirty()) : st.draft && (snapshot(st.draft) !== st.saved || Object.keys(st.pendingKeys).length > 0))

    async function load() {
      try {
        const [cfg, acc, repos, defaults] = await Promise.all([api('/api/config'), api('/api/accounts'), api('/api/repos').catch(() => ({ repos: [] })), api('/api/worker-defaults').catch(() => ({}))])
        st.choices = (defaults && defaults.profiles) || {}
        st.draft = cfg.config
        st.saved = snapshot(cfg.config)
        st.meta = { path: cfg.path, envFiles: cfg.envFiles, missing: cfg.missing }
        st.accounts = acc.accounts || {}
        st.stageNames = [...new Set((repos.repos || []).flatMap((r) => r.stages || []))]
        const names = Object.keys(st.draft.profiles || {})
        if (!names.includes(st.selected)) st.selected = names.includes(st.draft.defaultProfile) ? st.draft.defaultProfile : names[0] || ''
        st.error = ''
      } catch (err) {
        st.error = err.message
      }
      st.loading = false
      render()
    }

    // ---------- shared pieces ----------
    function touch() { renderBar() }
    function help(tip) { return h('button', { type: 'button', class: 'sx-help', 'aria-label': tip }, '?', h('span', { class: 'sx-tip', role: 'tooltip', 'aria-hidden': 'true', text: tip })) }
    function field(label, input, hint, tip) {
      return h('label', { class: 'sx-field' }, h('span', { class: 'sx-label' }, label, tip ? help(tip) : null), input, hint ? h('span', { class: 'sx-hint', text: hint }) : null)
    }
    function bind(obj, key, el, transform) {
      el.addEventListener('input', () => {
        const v = transform ? transform(el.value) : el.value
        if (v === undefined || v === '') delete obj[key]
        else obj[key] = v
        touch()
      })
      return el
    }
    function text(obj, key, label, hint, placeholder) {
      return field(label, bind(obj, key, h('input', { type: 'text', value: obj[key] || '', placeholder: placeholder || '' })), hint)
    }
    function select(obj, key, label, options, hint, blank) {
      const el = h('select', {}, blank !== undefined ? h('option', { value: '', text: blank }) : null,
        options.map((o) => h('option', { value: o, text: o, selected: obj[key] === o })))
      return field(label, bind(obj, key, el), hint)
    }
    function card(title, sub, ...body) {
      return h('section', { class: 'sx-card' }, h('header', {}, h('h3', { text: title }), sub ? h('p', { class: 'sx-sub', text: sub }) : null), ...body)
    }
    function pill(label, tone) { return h('span', { class: 'sx-pill ' + (tone || ''), text: label }) }

    // ---------- providers ----------
    const TEMPLATES = {
      'Ollama Cloud': () => ({
        envFile: '~/.config/softdev-manager/secrets.env',
        env: { ANTHROPIC_BASE_URL: 'https://ollama.com' },
        accounts: {},
        effort: 'medium',
      }),
      'Custom provider': () => ({ env: { ANTHROPIC_BASE_URL: '' }, effort: 'medium' }),
      'Claude login': () => ({}),
      'Google agy (subscription)': () => ({ env: {}, harness: 'agy', model: 'gemini-3.8-flash-medium' }),
    }
    const kindLabel = (p) => (p.harness === 'agy' ? 'Google agy' : hostOf((p.env || {}).ANTHROPIC_BASE_URL) || 'Claude login')

    function renderProviders() {
      const profiles = st.draft.profiles || (st.draft.profiles = {})
      const names = Object.keys(profiles)
      const list = h('div', { class: 'sx-plist' },
        names.map((name) => {
          const p = profiles[name]
          const accs = Object.keys(p.accounts || {})
          return h('button', { class: 'sx-pitem' + (name === st.selected ? ' on' : ''), onclick: () => { st.selected = name; render() } },
            h('strong', { text: name }),
            h('span', { class: 'sx-sub', text: [kindLabel(p), p.model].filter(Boolean).join(' · ') }),
            h('span', { class: 'sx-badges' },
              st.draft.defaultProfile === name ? pill('default', 'ok') : null,
              accs.length ? pill(accs.length + (accs.length === 1 ? ' account' : ' accounts')) : null))
        }),
        h('div', { class: 'sx-add' },
          h('select', { id: 'sxNewTemplate' }, Object.keys(TEMPLATES).map((t) => h('option', { text: t }))),
          h('input', { id: 'sxNewName', type: 'text', placeholder: 'profile name' }),
          h('button', {
            class: 'primary', text: 'Add profile', onclick: () => {
              const name = pane.querySelector('#sxNewName').value.trim()
              if (!/^[A-Za-z0-9_.-]+$/.test(name) || profiles[name]) { st.error = 'Pick a new profile name (letters, digits, - _ .)'; return render() }
              profiles[name] = TEMPLATES[pane.querySelector('#sxNewTemplate').value]()
              st.selected = name; st.error = ''; render()
            },
          })))
      const detail = st.selected && profiles[st.selected] ? renderProfile(st.selected, profiles[st.selected]) : h('p', { class: 'sx-sub', text: 'No profile yet. Add one on the left.' })
      return h('div', { class: 'sx-split' }, list, h('div', { class: 'sx-detail' }, detail))
    }

    function renderProfile(name, p) {
      p.env = p.env || {}
      const isDefault = st.draft.defaultProfile === name
      const head = h('div', { class: 'sx-phead' },
        h('h2', { text: name }),
        h('div', { class: 'sx-actions' },
          h('button', {
            text: 'Try it', title: 'A session in a window of its own (no project, no worker) on this provider: pick the model and effort, then ask it anything first: can you read my Notion? my Figma? Closing the window ends it.',
            onclick: async () => {
              try {
                if (dirty()) throw new Error('Save your changes first: the try-out uses the saved provider.')
                if (!window.softdevTry) throw new Error('The console is still loading; try again in a moment.')
                window.softdevTry(name, (st.choices || {})[name])
                st.error = ''; render()
              } catch (e) { st.error = e.message; render() }
            },
          }),
          isDefault ? pill('default profile', 'ok') : h('button', { text: 'Make default', onclick: () => { st.draft.defaultProfile = name; render() } }),
          h('button', {
            class: 'danger', text: 'Delete profile', onclick: () => {
              if (!confirm('Delete profile "' + name + '"? Stages that use it will need another profile.')) return
              delete st.draft.profiles[name]
              if (st.draft.defaultProfile === name) delete st.draft.defaultProfile
              st.selected = Object.keys(st.draft.profiles)[0] || ''; render()
            },
          })))
      const models = p.models || []
      const modelsBox = h('div', { class: 'sx-chips' },
        models.map((m, i) => h('span', { class: 'sx-chip' }, m, h('button', { title: 'Remove', text: '×', onclick: () => { models.splice(i, 1); if (!models.length) delete p.models; render() } }))),
        h('input', {
          type: 'text', placeholder: 'add a model, press Enter', onkeydown: (e) => {
            if (e.key !== 'Enter' || !e.target.value.trim()) return
            e.preventDefault(); (p.models = p.models || []).push(e.target.value.trim()); render()
          },
        }))
      // A list to pick from (agy: the subscription's models, with their names), and "Other model…" for any other.
      const choice = (st.choices || {})[name] || {}
      const offered = [...new Set([...(p.harness === 'agy' && choice.models ? choice.models : []), ...models, ...(p.model ? [p.model] : [])])]
      const labels = choice.labels || {}
      const modelSelect = h('select', {
        onchange: (e) => {
          if (e.target.value === '__other__') {
            const ask = window.softdevAskText || ((title, message) => Promise.resolve((prompt(message) || '').trim()))
            ask('Another model', 'Its name exactly as the provider calls it (for example a name from the provider’s model list). It is added to this provider’s list.', 'model name').then((typed) => {
              if (typed) { p.model = typed; if (!models.includes(typed)) (p.models = p.models || []).push(typed) }
              render()
            })
            return
          }
          if (e.target.value) p.model = e.target.value; else delete p.model
          const allowed = (choice.efforts || {})[p.model]
          if (allowed && p.effort && !allowed.includes(p.effort)) delete p.effort
          render()
        },
      }, [h('option', { value: '', text: '(provider default)' })]
        .concat(offered.map((m) => h('option', { value: m, text: labels[m] ? labels[m] + ' · ' + m : m, selected: p.model === m })))
        .concat([h('option', { value: '__other__', text: 'Other model…' })]))
      const efforts = (choice.efforts || {})[p.model] || EFFORTS
      const basics = card('Model & effort', 'Defaults for sessions on this profile. Stage defaults can override them. A model that is not listed: Other model… (it is added to the list).',
        h('div', { class: 'sx-grid' },
          field('Default model', modelSelect),
          select(p, 'effort', 'Effort', efforts, p.harness === 'agy' ? 'The efforts this model allows in agy.' : '', '(none)')),
        p.harness === 'agy' ? null : field('Models offered in pickers', modelsBox))
      const parts = [head]
      if (p.harness === 'agy') {
        parts.push(card('Google agy', 'Sessions on this profile run with Google\'s agent harness (agy), signed in on this machine with your Google subscription; its models are listed by “agy models”. The app\'s Slack and meeting tools are added to agy\'s MCP servers; Notion and Figma are agy plugins you connect in agy. An Advisor cannot use it (agy cannot run without tools).',
          field('Executable', bind(p, 'command', h('input', { type: 'text', value: p.command || '', placeholder: 'agy (on PATH)' })))))
        parts.push(basics)
        return h('div', {}, parts)
      }
      parts.push(renderAccounts(name, p))
      parts.push(basics, renderEnv(name, p))
      return h('div', {}, parts)
    }

    function renderEnv(name, p) {
      const rows = Object.entries(p.env)
      const table = h('div', { class: 'sx-env' },
        rows.map(([k, v]) => {
          const secret = SECRET.test(k) && !String(v).includes('${')
          const keyInput = h('input', { type: 'text', value: k, 'aria-label': 'variable name' })
          const valInput = h('input', { type: secret ? 'password' : 'text', value: v, 'aria-label': 'value for ' + k, autocomplete: 'off' })
          keyInput.addEventListener('change', () => {
            const next = keyInput.value.trim()
            if (!next || next === k) return render()
            const entries = Object.entries(p.env).map(([a, b]) => (a === k ? [next, b] : [a, b]))
            p.env = Object.fromEntries(entries); render()
          })
          valInput.addEventListener('input', () => { p.env[k] = valInput.value; touch() })
          return h('div', { class: 'sx-envrow' }, keyInput, valInput,
            h('button', { title: 'Remove variable', text: '×', onclick: () => { delete p.env[k]; render() } }))
        }),
        h('button', { class: 'small', text: '+ Add variable', onclick: () => { if (!('NEW_VARIABLE' in p.env)) p.env.NEW_VARIABLE = ''; render() } }))
      return card('Environment', 'Variables set for every session on this profile. Use ${NAME} to read a key from the env file; literal secrets are masked here.',
        field('Env file', bind(p, 'envFile', h('input', { type: 'text', value: p.envFile || '', placeholder: '~/.config/softdev-manager/secrets.env' })),
          'Holds KEY=VALUE lines used for ${NAME} substitution. Created with private permissions.'),
        table)
    }

    const isLocalOllama = (p) => /^(localhost|127\.0\.0\.1):11434$/.test(hostOf((p.env || {}).ANTHROPIC_BASE_URL))
    const stripCloudTag = (model) => (typeof model === 'string' ? model.replace(/:cloud(?=\[|$)/, '') : model)

    function firstAccount(name, p) {
      const v = varName(name, 'main')
      p.accounts = { main: { env: { ANTHROPIC_AUTH_TOKEN: '${' + v + '}' } } }
      if (!p.envFile) p.envFile = '~/.config/softdev-manager/secrets.env'
    }

    function renderEnableAccounts(name, p) {
      if (isLocalOllama(p)) {
        return card('Subscriptions', 'Not set up',
          h('p', { class: 'sx-sub', text: 'This profile talks to the local Ollama daemon, so its subscription is whichever account “ollama signin” is logged into. Limits, balance and usage need API-key accounts on ollama.com.' }),
          h('button', {
            class: 'primary', text: 'Use Ollama Cloud with API keys', onclick: () => {
              if (!confirm('This will:\n• point the profile at https://ollama.com\n• drop the “:cloud” tag from its model names (the cloud API uses plain names)\n• add a first account “main” where you paste its key\n\nNothing is saved until you press Save changes.')) return
              p.env.ANTHROPIC_BASE_URL = 'https://ollama.com'
              delete p.env.ANTHROPIC_AUTH_TOKEN
              for (const k of Object.keys(p.env)) if (/MODEL$/.test(k)) p.env[k] = stripCloudTag(p.env[k])
              if (p.model) p.model = stripCloudTag(p.model)
              if (p.models) p.models = p.models.map(stripCloudTag)
              for (const d of Object.values(st.draft.stages || {})) if (d.profile === name && d.model) d.model = stripCloudTag(d.model)
              firstAccount(name, p); render()
            },
          }))
      }
      return card('Subscriptions', 'Not set up',
        h('p', { class: 'sx-sub', text: 'Keep several credentials for this provider (for example two subscriptions) and switch between them without editing files.' }),
        h('button', { text: 'Enable accounts', onclick: () => { firstAccount(name, p); render() } }))
    }

    function renderAccountOptions(name, p) {
      const multiple = Object.keys(p.accounts).length > 1
      const auto = h('input', { type: 'checkbox', checked: p.autoSwitch !== false })
      auto.addEventListener('change', () => { if (auto.checked) delete p.autoSwitch; else p.autoSwitch = false; touch() })
      return h('div', { class: 'sx-acctopts' },
        multiple ? h('label', { class: 'sx-check' }, auto, h('span', { text: 'Switch to another account automatically when one reaches its limit' }), help('When any session (a stage, a PM, an advisor, the planner) stops on a usage limit or a rejected key, the app picks another account that still has room (by Ollama balance when it can read it), makes it active and resumes the session with its conversation intact. An account that just hit a limit is not picked again for an hour. It shows in the audit trail.')) : null,
        h('p', { class: 'sx-hint', text: 'A session that stops on a limit or a rejected key is moved to another account and resumed by SoftDevry on its own; each session also has a manual resume on its screen.' }))
    }

    function renderAccounts(name, p) {
      if (!p.accounts || !Object.keys(p.accounts).length) { if (!isOllamaCloud(p)) return renderEnableAccounts(name, p) }
      p.accounts = p.accounts || {}
      const savedProfile = (JSON.parse(st.saved).profiles || {})[name] || {}
      const active = (st.accounts[name] || {}).active
      const files = st.meta.envFiles[p.envFile] || []
      const cards = Object.keys(p.accounts).map((acc) => {
        const env = p.accounts[acc].env = p.accounts[acc].env || {}
        const ref = refName(env.ANTHROPIC_AUTH_TOKEN)
        const stored = ref && files.includes(ref)
        const pending = ref && st.pendingKeys[ref]
        const persisted = Boolean(savedProfile.accounts && savedProfile.accounts[acc])
        const isActive = (active || Object.keys(p.accounts)[0]) === acc
        const keyInput = h('input', { type: 'password', autocomplete: 'off', placeholder: stored ? 'paste a new key to replace' : 'paste the API key', 'aria-label': 'API key for ' + acc })
        keyInput.addEventListener('input', () => {
          if (!ref) return
          if (keyInput.value) st.pendingKeys[ref] = keyInput.value; else delete st.pendingKeys[ref]
          touch()
        })
        const keyRow = ref
          ? h('div', { class: 'sx-keyrow' }, keyInput,
            pending ? pill('will be saved', 'warn') : stored ? pill('key stored', 'ok') : pill('no key', 'bad'),
            h('code', { class: 'sx-var', text: ref }))
          : h('p', { class: 'sx-sub', text: 'This account sets its token directly (masked). Use ${NAME} with the env file to manage the key here.' })
        const usage = st.usage[name + '/' + acc]
        const canUse = isOllamaCloud(p) && persisted && stored
        return h('div', { class: 'sx-account' + (isActive ? ' active' : '') },
          h('div', { class: 'sx-ahead' }, h('strong', { text: acc }), isActive ? pill('active', 'ok') : null,
            h('span', { class: 'sx-spacer' }),
            !isActive ? h('button', {
              class: 'small primary', text: 'Use this account', disabled: !persisted || null,
              title: persisted ? 'Sessions started from now on use this account' : 'Save changes first',
              onclick: async () => {
                try { const r = await post('/api/accounts', { profile: name, account: acc }); st.accounts = r.accounts || {}; st.notice = 'Sessions started from now on use "' + acc + '".'; st.error = '' } catch (e) { st.error = e.message }
                render()
              },
            }) : null,
            h('button', {
              class: 'small danger', text: 'Remove', onclick: () => {
                if (!confirm('Remove account "' + acc + '"? Its key stays in the env file.')) return
                delete st.pendingKeys[ref]; delete p.accounts[acc]; if (!Object.keys(p.accounts).length) delete p.accounts; render()
              },
            })),
          keyRow,
          isOllamaCloud(p) ? renderUsage(name, acc, usage, canUse) : null)
      })
      const newName = h('input', { type: 'text', placeholder: 'account name, e.g. personal', id: 'sxAccName' })
      const newKey = h('input', { type: 'password', placeholder: 'API key', autocomplete: 'off', id: 'sxAccKey' })
      const add = h('div', { class: 'sx-account add' },
        h('strong', { text: 'Add a subscription' }), newName, newKey,
        h('button', {
          class: 'primary', text: 'Add account', onclick: () => {
            const acc = newName.value.trim()
            if (!/^[A-Za-z0-9_.-]+$/.test(acc) || p.accounts[acc]) { st.error = 'Pick a new account name (letters, digits, - _ .)'; return render() }
            const v = varName(name, acc)
            p.accounts[acc] = { env: { ANTHROPIC_AUTH_TOKEN: '${' + v + '}' } }
            if (!p.envFile) p.envFile = '~/.config/softdev-manager/secrets.env'
            if (newKey.value) st.pendingKeys[v] = newKey.value
            st.error = ''; render()
          },
        }))
      if (isOllamaCloud(p)) {
        for (const acc of Object.keys(p.accounts)) {
          const ref = refName((p.accounts[acc].env || {}).ANTHROPIC_AUTH_TOKEN)
          const key = name + '/' + acc
          const persisted = Boolean(savedProfile.accounts && savedProfile.accounts[acc])
          if (ref && files.includes(ref) && persisted && !st.usage[key]) {
            st.usage[key] = { loading: true }
            setTimeout(() => loadUsage(name, acc, false), 0)
          }
        }
      }
      return card('Subscriptions', isOllamaCloud(p)
        ? 'Each account is one Ollama subscription with its own API key. Usage comes from ollama.com/api/usage.'
        : 'Each account is a separate credential set for this provider.',
      renderAccountOptions(name, p),
      h('div', { class: 'sx-accounts' }, cards, add),
      Object.keys(p.accounts).length ? null : h('p', { class: 'sx-sub', text: 'No account yet: this profile uses the environment below. Add one to switch between subscriptions.' }))
    }

    async function loadUsage(name, acc, rerender) {
      const key = name + '/' + acc
      st.usage[key] = { loading: true }
      if (rerender) render()
      try {
        const r = await api('/api/ollama-usage?profile=' + encodeURIComponent(name) + '&account=' + encodeURIComponent(acc) + '&range=' + st.range)
        st.usage[key] = Object.assign({}, r.usage, { balance: r.balance })
      } catch (e) { st.usage[key] = { error: e.message } }
      render()
    }

    function meter(label, percentLeft, note) {
      const tone = percentLeft < 10 ? 'bad' : percentLeft < 30 ? 'warn' : 'ok'
      return h('div', { class: 'sx-meter' },
        h('div', { class: 'sx-meterhead' }, h('span', { text: label }), h('strong', { text: Math.round(percentLeft) + '% left' })),
        h('div', { class: 'sx-track', role: 'progressbar', 'aria-valuenow': String(Math.round(percentLeft)), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': label },
          h('div', { class: 'sx-fill ' + tone, style: 'width:' + Math.max(0, Math.min(100, percentLeft)) + '%' })),
        note ? h('span', { class: 'sx-hint', text: note }) : null)
    }
    const resetNote = (iso) => {
      if (!iso) return ''
      const ms = new Date(iso).getTime() - Date.now()
      if (!(ms > 0)) return 'resets now'
      const hrs = ms / 3.6e6
      return 'resets in ' + (hrs < 1 ? Math.round(ms / 6e4) + ' min' : hrs < 48 ? Math.round(hrs) + ' h' : Math.round(hrs / 24) + ' days')
    }

    function renderBalance(balance) {
      if (!balance) return null
      if (balance.error) return h('p', { class: 'sx-hint', text: 'Balance unavailable: ' + balance.error })
      const inc = balance.included
      const parts = []
      if (inc.kind === 'limits') {
        if (inc.session) parts.push(meter('Session limit', inc.session.remainingPercent, resetNote(inc.session.resetsAt)))
        if (inc.weekly) parts.push(meter('Weekly limit', inc.weekly.remainingPercent, resetNote(inc.weekly.resetsAt)))
      } else {
        const pct = inc.allowanceUsd > 0 ? (inc.balanceUsd / inc.allowanceUsd) * 100 : 0
        parts.push(meter('Included credits', pct, money(inc.balanceUsd) + ' of ' + money(inc.allowanceUsd) + (inc.until ? ' · renews ' + inc.until.slice(0, 10) : '')))
      }
      parts.push(h('div', { class: 'sx-purchased' }, h('span', { text: 'Purchased credits' }), h('strong', { text: money(balance.purchasedUsd) })))
      return h('div', { class: 'sx-balance' }, parts)
    }

    function renderUsage(name, acc, usage, canUse) {
      const head = h('div', { class: 'sx-uhead' }, h('span', { class: 'sx-label', text: 'Limits & usage' }),
        h('select', { 'aria-label': 'usage range', onchange: (e) => { st.range = e.target.value; st.usage = {}; render() } },
          ['24h', '7d', '30d'].map((r) => h('option', { value: r, text: r, selected: st.range === r }))),
        h('button', { class: 'small', text: usage && usage.totals ? 'Refresh' : 'Load', disabled: !canUse || null, title: canUse ? '' : 'Save the account with its key first', onclick: () => loadUsage(name, acc, true) }))
      let body
      if (!usage) body = h('p', { class: 'sx-sub', text: canUse ? 'Not loaded yet.' : 'Save the account with a stored key to see its limits and usage.' })
      else if (usage.loading) body = h('p', { class: 'sx-sub', text: 'Loading…' })
      else if (usage.error) body = h('p', { class: 'sx-err', text: usage.error })
      else {
        const t = usage.totals
        body = h('div', {},
          renderBalance(usage.balance),
          h('div', { class: 'sx-stats' },
            stat(money(t.usd), 'value used'), stat(count(t.requests), 'requests'),
            stat(count(t.inputTokens + t.outputTokens), 'tokens'), stat(Math.round((t.cachedInputTokens / Math.max(1, t.inputTokens)) * 100) + '%', 'input cached')),
          sparkBars(usage.buckets))
      }
      return h('div', { class: 'sx-usage' }, head, body)
    }
    function stat(value, label) { return h('div', { class: 'sx-stat' }, h('strong', { text: value }), h('span', { text: label })) }
    function sparkBars(buckets) {
      if (!buckets || !buckets.length) return null
      const max = Math.max(...buckets.map((b) => b.usd), 1e-9)
      const w = 300, hgt = 56, gap = 2, bw = Math.max(2, (w - gap * (buckets.length - 1)) / buckets.length)
      const NS = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(NS, 'svg')
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + hgt); svg.setAttribute('class', 'sx-spark'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'value used per bucket')
      buckets.forEach((b, i) => {
        const bh = Math.max(b.usd > 0 ? 2 : 1, (b.usd / max) * (hgt - 4))
        const r = document.createElementNS(NS, 'rect')
        r.setAttribute('x', i * (bw + gap)); r.setAttribute('y', hgt - bh); r.setAttribute('width', bw); r.setAttribute('height', bh); r.setAttribute('rx', 2)
        r.setAttribute('fill', b.usd > 0 ? 'var(--series-3)' : 'var(--line)')
        const title = document.createElementNS(NS, 'title'); title.textContent = b.from.slice(0, 10) + ': ' + money(b.usd) + ' · ' + b.requests + ' requests'
        r.append(title); svg.append(r)
      })
      const first = buckets[0].from.slice(5, 10), last = buckets[buckets.length - 1].from.slice(5, 10)
      return h('div', {}, svg, h('div', { class: 'sx-spancap' }, h('span', { text: first }), h('span', { text: 'value used per ' + (buckets.length > 24 ? 'day' : 'bucket') }), h('span', { text: last })))
    }

    // ---------- general / stages / repos ----------
    function renderGeneral() {
      const c = st.draft
      const num = (key, label, hint, tip) => field(label, bind(c, key, h('input', { type: 'number', min: 1, value: c[key] === undefined ? '' : c[key], placeholder: key === 'pollSeconds' ? '30' : '10' }), (v) => (v === '' ? undefined : Number(v))), hint, tip)
      const rc = h('input', { type: 'checkbox', checked: c.remoteControl !== false })
      rc.addEventListener('change', () => { if (rc.checked) delete c.remoteControl; else c.remoteControl = false; touch() })
      const ar = h('input', { type: 'checkbox', checked: c.autoResume !== false })
      ar.addEventListener('change', () => { if (ar.checked) delete c.autoResume; else c.autoResume = false; touch() })
      return h('div', {},
        card('Owner behaviour', 'How the owner polls GitHub and decides a session has gone quiet.',
          h('div', { class: 'sx-grid' }, num('pollSeconds', 'Poll interval (seconds)', 'Default 30', 'How often the owner asks GitHub about every tracked issue (labels, comments, pull requests). Lower values react faster but use more of your GitHub API rate limit.'),
            num('quietMinutes', 'Quiet after (minutes)', 'Default 10', 'A running session that has written nothing to its transcript for this long is marked “quiet” and its issue turns yellow, so you can check whether it is stuck. It never stops the session.')),
          select(c, 'defaultProfile', 'Default profile', Object.keys(c.profiles || {}), 'Used when a stage names no profile.', '(none)'),
          h('label', { class: 'sx-check' }, ar, h('span', { text: 'Resume interrupted sessions automatically' }), help('When a PM or advisor session’s process ends in the middle of a turn (a crash, a kill, a restart, a provider error), the app resumes the conversation by itself and tells it to carry on. Sessions that had finished answering are left alone, and each conversation is resumed at most three times an hour. Off: interrupted sessions wait for you to press Resume. Issue stages and the worker planner follow their own retry rules.')),
          h('label', { class: 'sx-check' }, rc, h('span', { text: 'Remote Control for interactive sessions (Claude login profile only)' }))),
        card('Executables', 'Paths or command names the owner runs.',
          h('div', { class: 'sx-grid' }, text(c, 'claudePath', 'Claude', '', 'claude'), text(c, 'ghPath', 'GitHub CLI', '', 'gh'), text(c, 'tmuxPath', 'tmux', '', 'tmux'))),
        h('p', { class: 'sx-sub', text: 'Config file: ' + st.meta.path }))
    }

    // ---------- fallbacks ----------
    function modelsOf(name) {
      const p = (st.draft.profiles || {})[name] || {}
      const choice = (st.choices || {})[name] || {}
      return [...new Set([...(p.harness === 'agy' && choice.models ? choice.models : []), ...(p.models || []), ...(p.model ? [p.model] : [])])]
    }
    function effortsOf(name, model) {
      const choice = (st.choices || {})[name] || {}
      return (choice.efforts || {})[model] || EFFORTS
    }
    function renderFallbacks() {
      const list = st.draft.fallbacks || (st.draft.fallbacks = [])
      const names = Object.keys(st.draft.profiles || {})
      const pick = (value, options, onchange, blank) => h('select', { onchange: (e) => { onchange(e.target.value); render() } },
        (blank !== undefined ? [h('option', { value: '', text: blank })] : []).concat(options.map((o) => h('option', { value: o, text: o, selected: value === o }))))
      const rows = list.map((entry, i) => h('div', { class: 'sx-fbrow' },
        pick(entry.from.profile, names, (v) => { entry.from = { profile: v } }),
        pick(entry.from.model || '', modelsOf(entry.from.profile), (v) => { if (v) entry.from.model = v; else delete entry.from.model }, 'any model'),
        h('span', { class: 'sx-sub', text: '→' }),
        pick(entry.to.profile, names, (v) => { entry.to = { profile: v, model: modelsOf(v)[0] || '' } }),
        pick(entry.to.model, modelsOf(entry.to.profile), (v) => { entry.to.model = v; if (entry.to.effort && !effortsOf(entry.to.profile, v).includes(entry.to.effort)) delete entry.to.effort }),
        pick(entry.to.effort || '', effortsOf(entry.to.profile, entry.to.model), (v) => { if (v) entry.to.effort = v; else delete entry.to.effort }, 'same effort'),
        h('button', { title: 'Remove', text: '×', onclick: () => { list.splice(i, 1); render() } })))
      return h('div', {},
        card('When a model is out of quota', 'First the app moves the work to another account of the same subscription, with the same model and effort. Only when none has room does a rule here apply: the first rule that matches the model in use, top to bottom. With no rule the work waits for the reset. You are told when this happens, and before it, when a limit passes 80% (Subscriptions).',
          h('div', { class: 'sx-fbhead sx-sub' }, h('span', { text: 'From provider' }), h('span', { text: 'model' }), h('span', { text: '' }), h('span', { text: 'To provider' }), h('span', { text: 'model' }), h('span', { text: 'effort' })),
          rows.length ? rows : h('p', { class: 'sx-sub', text: 'No rule: work waits for the reset when no account has room.' }),
          h('button', { class: 'small', text: '+ Add a rule', onclick: () => { const from = names[0] || ''; const to = names[1] || names[0] || ''; list.push({ from: { profile: from }, to: { profile: to, model: modelsOf(to)[0] || '' } }); render() } })))
    }

    function renderStages() {
      const c = st.draft
      c.stages = c.stages || {}
      const profiles = Object.keys(c.profiles || {})
      const names = [...new Set([...st.stageNames, ...Object.keys(c.stages)])]
      const modelsOf = (profile) => { const p = (c.profiles || {})[profile] || {}; return [...new Set([p.model, ...(p.models || [])].filter(Boolean))] }
      // What the stage runs with today: its own override, else the default profile and that profile's model and effort.
      const effective = (stage) => {
        const d = c.stages[stage] || {}
        const profile = d.profile || c.defaultProfile || profiles[0] || ''
        const p = (c.profiles || {})[profile] || {}
        return { profile, model: d.model || p.model || modelsOf(profile)[0] || '', effort: d.effort || p.effort || 'medium' }
      }
      const rows = names.map((stage) => {
        const eff = effective(stage)
        const write = (next) => {
          const entry = { profile: next.profile, effort: next.effort }
          if (next.model) entry.model = next.model
          c.stages[stage] = entry
          touch()
        }
        const profileSel = h('select', { 'aria-label': stage + ' profile', onchange: (e) => {
          const p = c.profiles[e.target.value] || {}
          write({ profile: e.target.value, model: p.model || modelsOf(e.target.value)[0] || '', effort: p.effort || eff.effort })
          render()
        } }, profiles.map((o) => h('option', { value: o, text: o, selected: eff.profile === o })))
        const modelOptions = [...new Set([eff.model, ...modelsOf(eff.profile)].filter(Boolean))]
        const modelSel = h('select', { 'aria-label': stage + ' model', onchange: (e) => write({ ...eff, model: e.target.value }) },
          modelOptions.map((o) => h('option', { value: o, text: o, selected: eff.model === o })))
        const effortSel = h('select', { 'aria-label': stage + ' effort', onchange: (e) => write({ ...eff, effort: e.target.value }) },
          EFFORTS.map((o) => h('option', { value: o, text: o, selected: eff.effort === o })))
        const custom = Boolean(c.stages[stage])
        return h('tr', {}, h('td', {}, stage, custom ? pill('custom', 'warn') : null), h('td', {}, profileSel), h('td', {}, modelSel), h('td', {}, effortSel),
          h('td', {}, custom ? h('button', { class: 'small', title: 'Go back to the default profile, model and effort', text: 'Reset', onclick: () => { delete c.stages[stage]; render() } }) : null))
      })
      return card('Stage defaults', 'The profile, model and effort each pipeline stage runs with on this machine. Rows show what is used today; changing one saves it for that stage, and Reset returns it to the default profile.',
        names.length ? h('table', { class: 'sx-table' }, h('thead', {}, h('tr', {}, ['Stage', 'Profile', 'Model', 'Effort', ''].map((t) => h('th', { text: t })))), h('tbody', {}, rows))
          : h('p', { class: 'sx-sub', text: 'No pipeline stages found yet. Add a repository first.' }),
        h('p', { class: 'sx-hint', text: 'A short name such as “opus” always means the latest model of that family; a full id such as “claude-opus-5-5” pins one version. Add models to a profile to make them selectable here.' }))
    }

    function renderRepos() {
      const c = st.draft
      c.repos = c.repos || []
      const rows = c.repos.map((r, i) => h('div', { class: 'sx-reporow' },
        bind(r, 'path', h('input', { type: 'text', value: r.path || '', placeholder: '/home/me/dev/org/repo', 'aria-label': 'repository path' }), (v) => v || ''),
        bind(r, 'pipeline', h('input', { type: 'text', value: r.pipeline || '', placeholder: 'pipeline file (optional)', 'aria-label': 'pipeline file' })),
        h('button', { title: 'Remove repository', text: '×', onclick: () => { c.repos.splice(i, 1); render() } })))
      return card('Repositories', 'Local clones the factory can work on (the main folder, not a worktree). Without a pipeline file the repo’s .softdev/pipeline.json is used.',
        h('div', {}, rows), h('button', { class: 'small', text: '+ Add repository', onclick: () => { c.repos.push({ path: '' }); render() } }))
    }


    // ---------- model prices ----------
    const RATES = [['inputUsdPerMillion', 'Input'], ['outputUsdPerMillion', 'Output'], ['cacheReadUsdPerMillion', 'Cache read'], ['cacheWriteUsdPerMillion', 'Cache write']]
    const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
    const normModel = (m) => String(m).trim().toLowerCase().replace(/\[[^\]]*\]\s*$/, '').replace(/:[a-z][a-z0-9._-]*\s*$/i, '').trim()
    const zeroRates = () => Object.fromEntries(RATES.map(([k]) => [k, 0]))

    async function loadPrices() {
      st.pricing = { loading: true }
      try {
        const [price, state] = await Promise.all([api('/api/pricing'), api('/api/state').catch(() => ({}))])
        const seen = (((state || {}).usage || {}).byModel || []).filter((r) => r.model && r.model !== 'unknown').map((r) => [r.provider || '*', r.model])
        st.pricing = { book: price.book, saved: snapshot(price.book), seen }
        if (!st.priceProvider || !st.pricing.book.providers[st.priceProvider]) st.priceProvider = Object.keys(st.pricing.book.providers)[0] || ''
      } catch (e) { st.pricing = { error: e.message } }
      render()
    }

    function unpriced() {
      const book = st.pricing.book
      const pairs = [...st.pricing.seen]
      for (const [name, prof] of Object.entries(st.draft.profiles || {})) for (const m of [prof.model, ...(prof.models || [])]) if (m) pairs.push([name, m])
      const has = (prov, model) => [prov, '*'].some((k) => Object.keys(((book.providers[k] || {}).models) || {}).some((id) => id === model || normModel(id) === normModel(model)))
      const out = new Map()
      for (const [prov, model] of pairs) if (!has(prov, model) && !out.has(prov + '\u0000' + normModel(model))) out.set(prov + '\u0000' + normModel(model), [prov, model])
      return [...out.values()]
    }

    function rateInput(obj, key, label) {
      const el = h('input', { type: 'number', min: 0, step: 'any', value: obj[key] === undefined ? '' : String(obj[key]), 'aria-label': label })
      el.addEventListener('input', () => { if (el.value === '') delete obj[key]; else obj[key] = Number(el.value); touch() })
      return el
    }

    function renderPrices() {
      const wrap = h('div', {})
      if (!st.pricing) { loadPrices(); wrap.append(h('p', { class: 'sx-sub', text: 'Loading prices…' })); return wrap }
      if (st.pricing.loading) { wrap.append(h('p', { class: 'sx-sub', text: 'Loading prices…' })); return wrap }
      if (st.pricing.error) { wrap.append(h('p', { class: 'sx-err', text: st.pricing.error }), h('button', { text: 'Retry', onclick: loadPrices })); return wrap }
      const book = st.pricing.book
      const providers = Object.keys(book.providers)
      const prov = st.priceProvider
      const pv = book.providers[prov]
      wrap.append(h('p', { class: 'sx-sub', text: 'USD per 1M tokens, per provider (the run profile). A model without a price falls back to the cost Claude Code reports. Model tags such as “:cloud” and “[1m]” are ignored when matching, so price the base model once.' }))
      const tabs = h('div', { class: 'sx-subtabs' },
        providers.map((name) => h('button', { class: name === prov ? 'on' : '', text: name === '*' ? 'Any (legacy)' : name, onclick: () => { st.priceProvider = name; render() } })),
        h('span', { class: 'sx-addinline' },
          h('input', { id: 'sxNewProv', type: 'text', placeholder: 'new provider', 'aria-label': 'new provider name' }),
          h('button', { class: 'small', text: 'Add', onclick: () => {
            const name = pane.querySelector('#sxNewProv').value.trim()
            if (!name || book.providers[name]) return
            book.providers[name] = { models: {} }; st.priceProvider = name; render()
          } })))
      wrap.append(tabs)
      const missing = unpriced()
      if (missing.length) {
        wrap.append(h('div', { class: 'sx-missing' }, h('strong', { text: 'No price yet' }),
          missing.map(([pr, model]) => h('button', { class: 'sx-chipbtn', title: 'Add a price row for ' + model, text: (pr === '*' ? '' : pr + ' · ') + model, onclick: () => {
            const target = book.providers[pr] ? pr : prov
            if (!book.providers[target]) return
            book.providers[target].models[model] = { default: zeroRates() }; st.priceProvider = target; render()
          } }))))
      }
      if (!pv) { wrap.append(h('p', { class: 'sx-sub', text: 'Add a provider to start.' })); return wrap }

      // windows
      pv.windows = pv.windows || []
      const winRows = pv.windows.map((w, i) => {
        const dayBtns = DAYS.map((d, n) => h('button', { type: 'button', class: 'sx-day' + ((w.days || []).includes(n) ? ' on' : ''), 'aria-pressed': String((w.days || []).includes(n)), text: d, onclick: () => {
          const set = new Set(w.days || []); set.has(n) ? set.delete(n) : set.add(n)
          if (set.size === 0 || set.size === 7) delete w.days; else w.days = [...set].sort()
          render()
        } }))
        return h('div', { class: 'sx-winrow' },
          bind(w, 'name', h('input', { type: 'text', value: w.name || '', placeholder: 'name, e.g. peak', 'aria-label': 'window name' })),
          bind(w, 'from', h('input', { type: 'time', value: w.from || '', 'aria-label': 'from' })),
          bind(w, 'to', h('input', { type: 'time', value: w.to || '', 'aria-label': 'to' })),
          bind(w, 'timezone', h('input', { type: 'text', value: w.timezone || '', placeholder: 'UTC', 'aria-label': 'timezone' })),
          h('span', { class: 'sx-days' }, dayBtns),
          h('button', { title: 'Remove window', text: '×', onclick: () => { const gone = w.name; pv.windows.splice(i, 1); for (const m of Object.values(pv.models)) if (m.windows) delete m.windows[gone]; render() } }))
      })
      wrap.append(card('Time windows', 'Optional periods with different rates, for example a provider’s peak hours. Days none selected = every day.',
        h('div', {}, winRows), h('button', { class: 'small', text: '+ Add window', onclick: () => { pv.windows.push({ name: '', from: '00:00', to: '08:00', timezone: 'UTC' }); render() } })))

      // models
      const ids = Object.keys(pv.models).sort()
      const head = h('tr', {}, h('th', { text: 'Model' }), RATES.map(([, l]) => h('th', { text: l })), h('th', {}))
      const body = []
      for (const id of ids) {
        const m = pv.models[id]; m.default = m.default || zeroRates()
        const ov = st.openRates && st.openRates[prov + '/' + id]
        body.push(h('tr', {}, h('td', { class: 'sx-mid', title: id, text: id }),
          RATES.map(([k, l]) => h('td', {}, rateInput(m.default, k, id + ' ' + l))),
          h('td', { class: 'sx-rowact' },
            pv.windows.length ? h('button', { class: 'small', title: 'Rates per time window', text: ov ? 'Windows ▴' : 'Windows ▾', onclick: () => { st.openRates = st.openRates || {}; st.openRates[prov + '/' + id] = !ov; render() } }) : null,
            h('button', { title: 'Remove model', text: '×', onclick: () => { delete pv.models[id]; render() } }))))
        if (ov) for (const w of pv.windows.filter((x) => x.name)) {
          m.windows = m.windows || {}; const wr = m.windows[w.name] = m.windows[w.name] || {}
          body.push(h('tr', { class: 'sx-wrow' }, h('td', { class: 'sx-sub', text: '↳ ' + w.name }), RATES.map(([k, l]) => h('td', {}, rateInput(wr, k, id + ' ' + w.name + ' ' + l))), h('td', { class: 'sx-hint', text: 'blank = default' })))
        }
      }
      const suggest = [...new Set([...Object.values(st.draft.profiles || {}).flatMap((x) => [x.model, ...(x.models || [])]), ...st.pricing.seen.map((r) => r[1])].filter(Boolean))]
      const addModel = h('div', { class: 'sx-addrow' },
        h('input', { id: 'sxNewModel', type: 'text', list: 'sxModelSuggest', placeholder: 'model id, e.g. glm-5.3-flash', 'aria-label': 'model id' }),
        h('datalist', { id: 'sxModelSuggest' }, suggest.map((m) => h('option', { value: m }))),
        h('button', { text: 'Add model', onclick: () => { const id = pane.querySelector('#sxNewModel').value.trim(); if (!id || pv.models[id]) return; pv.models[id] = { default: zeroRates() }; render() } }))
      wrap.append(card('Models', ids.length + (ids.length === 1 ? ' priced model' : ' priced models'),
        ids.length ? h('div', { class: 'sx-tablewrap' }, h('table', { class: 'sx-table sx-prices' }, h('thead', {}, head), h('tbody', {}, body))) : h('p', { class: 'sx-sub', text: 'No model priced for this provider yet.' }),
        addModel))
      if (Object.keys(pv.models).length === 0 && pv.windows.length === 0 && prov) wrap.append(h('button', { class: 'danger small', text: 'Remove provider “' + prov + '”', onclick: () => { delete book.providers[prov]; st.priceProvider = Object.keys(book.providers)[0] || ''; render() } }))
      return wrap
    }

    // ---------- connections ----------
    async function loadConnections(refresh) {
      st.conn = Object.assign({}, st.conn, { loading: true })
      const get = async (path) => { try { return await api(path) } catch (e) { return { error: e.message } } }
      const [github, mcp, notif, harnesses] = await Promise.all([get('/api/github'), get('/api/mcp' + (refresh ? '?refresh=1' : '')), get('/api/notifications/settings'), get('/api/harnesses')])
      st.conn = { github, mcp, notif, harnesses }
      render()
    }

    function renderConnections() {
      const wrap = h('div', {})
      if (!st.conn) { loadConnections(false); wrap.append(h('p', { class: 'sx-sub', text: 'Checking connections…' })); return wrap }
      const { github, mcp, notif, harnesses } = st.conn
      const refreshBtn = h('button', { class: 'small', text: st.conn.loading ? 'Checking…' : 'Check again', disabled: st.conn.loading || null, onclick: () => loadConnections(true) })
      wrap.append(h('div', { class: 'sx-conngrid' },
        card('GitHub', 'Used to read issues, labels and pull requests through the gh CLI.',
          github && github.authenticated
            ? h('p', {}, pill('signed in', 'ok'), ' as ', h('strong', { text: github.login }), github.owners ? h('span', { class: 'sx-sub', text: ' · ' + github.owners.length + ' owner' + (github.owners.length === 1 ? '' : 's') }) : null)
            : h('div', {}, h('p', {}, pill('not authenticated', 'bad')), h('p', { class: 'sx-sub', text: (github && (github.hint || github.error)) || 'Run gh auth login on this machine.' })),
          refreshBtn),
        card('Notifications', 'Slack alerts for blocked or finished work.',
          h('p', {}, notif && notif.settings && notif.settings.slackWebhook ? pill('webhook configured', 'ok') : pill('no webhook yet', 'warn')),
          h('button', { class: 'small', text: 'Open notification settings', onclick: () => { const b = document.querySelector('[data-view="notifications"]'); if (b) b.click() } })),
        card('Slack', 'How workers talk, and where the app speaks for itself.',
          h('p', {}, harnesses && harnesses.slack && harnesses.slack.bot ? pill('bot token saved', 'ok') : pill('no bot token', 'bad')),
          h('p', {}, harnesses && harnesses.slack && harnesses.slack.appChannel ? pill('app channel set', 'ok') : pill('no app channel (Subscriptions)', 'warn')))))
      const harnessCards = ((harnesses && harnesses.harnesses) || []).map((hs) => card(hs.harness === 'agy' ? 'Google agy' : 'Claude Code', hs.harness === 'agy' ? 'Runs the sessions of providers set to agy. Its MCP servers are its own (global); the app adds Slack and meetings.' : 'Runs the sessions of every other provider. Its MCP servers are listed below.',
        h('p', {}, hs.found ? pill(hs.version || 'found', 'ok') : pill('not found', 'bad'), ' ', hs.signedIn === undefined ? null : hs.signedIn ? pill('signed in' + (hs.account ? ' · ' + hs.account : ''), 'ok') : pill('not signed in', 'bad')),
        hs.error ? h('p', { class: 'sx-err', text: hs.error }) : null,
        hs.servers ? h('div', { class: 'sx-servers' }, hs.servers.map((sv) => h('div', { class: 'sx-server' }, pill(sv.state, sv.state === 'ready' || sv.state === 'app' ? 'ok' : 'bad'), h('strong', { text: sv.name }), h('span', { class: 'sx-sub', text: sv.target + (sv.detail ? ' · ' + sv.detail : '') })))) : null))
      if (harnessCards.length) wrap.append(h('h3', { class: 'sx-section', text: 'Harnesses' }), h('div', { class: 'sx-conngrid' }, harnessCards))
      const servers = (mcp && mcp.health && mcp.health.servers) || []
      const tone = (state) => (state === 'connected' ? 'ok' : state === 'failed' || state === 'needs-auth' ? 'bad' : 'warn')
      const msg = h('span', { class: 'sx-err', id: 'sxMcpMsg' })
      wrap.append(card('MCP servers', mcp && mcp.health && mcp.health.at ? 'Checked ' + new Date(mcp.health.at).toLocaleTimeString() : 'Tools available to sessions (Figma, Notion, …).',
        mcp && (mcp.error || (mcp.health && mcp.health.error)) ? h('p', { class: 'sx-err', text: mcp.error || mcp.health.error }) : null,
        mcp && mcp.health && mcp.health.warning ? h('p', { class: 'sx-hint', text: mcp.health.warning }) : null,
        servers.length ? h('div', { class: 'sx-servers' }, servers.map((sv) => h('div', { class: 'sx-server' }, pill(sv.state, tone(sv.state)), h('strong', { text: sv.name }), h('span', { class: 'sx-sub', text: sv.target + (sv.detail ? ' · ' + sv.detail : '') })))) : h('p', { class: 'sx-sub', text: 'No MCP servers are configured on this machine.' }),
        h('div', { class: 'sx-actions' }, h('button', { class: 'small', text: 'Check now', onclick: () => loadConnections(true) }),
          h('button', { class: 'small', text: 'Reconnect idle sessions', title: 'Restarts the Claude process of idle PM sessions with --resume so every server connects again', onclick: async () => {
            try {
              const r = await post('/api/mcp/reconnect', { all: true })
              if (!r.ok) throw new Error(((r.results || []).map((x) => x.message).filter(Boolean).join(' · ')) || r.error || 'no session was reconnected')
              msg.textContent = ''; loadConnections(true)
            } catch (e) { msg.textContent = e.message }
          } }), msg),
        h('p', { class: 'sx-hint', text: 'A server that needs sign-in still requires “claude mcp login <name>” in a terminal.' })))
      return wrap
    }

    // ---------- save bar & frame ----------
    async function savePrices() {
      st.saving = true; st.error = ''; st.notice = ''; renderBar()
      try {
        const r = await post('/api/pricing', { providers: st.pricing.book.providers, source: st.pricing.book.source })
        st.pricing = Object.assign({}, st.pricing, { book: r.book, saved: snapshot(r.book) })
        st.notice = 'Prices saved. Dashboard costs use them right away.'
      } catch (e) { st.error = e.message }
      st.saving = false; render()
    }

    async function save() {
      if (st.tab === 'prices') return savePrices()
      st.saving = true; st.error = ''; st.notice = ''; renderBar()
      const wrote = []
      try {
        let meta = await post('/api/config', { config: st.draft })
        // The config is on disk now: show it as saved even if a key below fails.
        st.draft = meta.config; st.saved = snapshot(meta.config)
        st.meta = { path: meta.path, envFiles: meta.envFiles, missing: meta.missing }
        const refs = (profile) => JSON.stringify(profile.accounts || {}) + JSON.stringify(profile.env || {})
        for (const [name, value] of Object.entries(st.pendingKeys)) {
          const profile = Object.values(meta.config.profiles || {}).find((p) => refs(p).includes('${' + name + '}'))
          if (!profile) { delete st.pendingKeys[name]; continue } // its account was removed
          if (!profile.envFile) throw new Error('Set an env file under Environment so the key for ' + name + ' has somewhere to go.')
          meta = await post('/api/secrets', { envFile: profile.envFile, name, value })
          delete st.pendingKeys[name]; wrote.push(name)
          st.meta = { path: meta.path, envFiles: meta.envFiles, missing: meta.missing }
        }
        st.draft = meta.config; st.saved = snapshot(meta.config)
        st.accounts = (await api('/api/accounts')).accounts || {}
        st.usage = {}
        st.notice = 'Saved' + (wrote.length ? ' · key stored: ' + wrote.join(', ') : '') + '. New sessions use this right away; running sessions keep the key they started with. Repositories and executable paths need an owner restart.'
      } catch (e) { st.error = e.message }
      st.saving = false; render()
    }

    function renderBar() {
      if (!bar) return
      const d = dirty()
      bar.className = 'sx-bar' + (d ? ' dirty' : '')
      bar.replaceChildren(
        h('span', { class: 'sx-status' }, st.error ? h('span', { class: 'sx-err', role: 'alert', text: st.error }) : d ? 'Unsaved changes' : st.notice || 'All changes saved'),
        st.meta.missing.length && !d ? h('span', { class: 'sx-hint', text: 'Missing keys: ' + st.meta.missing.join(', ') }) : '',
        h('span', { class: 'sx-spacer' }),
        h('button', { text: 'Discard', disabled: !d || st.saving || null, onclick: () => { if (st.tab === 'prices') { st.pricing = null; render() } else { st.pendingKeys = {}; load() } } }),
        h('button', { class: 'primary', text: st.saving ? 'Saving…' : 'Save changes', disabled: !d || st.saving || null, onclick: save }))
    }

    function render() {
      root.replaceChildren()
      root.className = 'sx'
      if (st.loading) { root.append(h('p', { class: 'sx-sub', text: 'Loading settings…' })); return }
      if (!st.draft) { root.append(h('p', { class: 'sx-err', text: st.error || 'Could not load the config.' }), h('button', { text: 'Retry', onclick: load })); return }
      const tabs = h('nav', { class: 'sx-tabs', role: 'tablist' }, TABS.map(([id, label]) =>
        h('button', { role: 'tab', 'aria-selected': String(st.tab === id), class: st.tab === id ? 'on' : '', text: label, onclick: () => { st.tab = id; st.error = ''; st.notice = ''; render() } })))
      pane = h('div', { class: 'sx-pane', role: 'tabpanel' })
      if (st.tab === 'providers') pane.append(renderProviders())
      else if (st.tab === 'general') pane.append(renderGeneral())
      else if (st.tab === 'stages') pane.append(renderStages())
      else if (st.tab === 'fallbacks') pane.append(renderFallbacks())
      else if (st.tab === 'repos') pane.append(renderRepos())
      else if (st.tab === 'prices') pane.append(renderPrices())
      else pane.append(renderConnections())
      bar = h('div', { class: 'sx-bar' })
      root.append(h('h2', { class: 'sx-title', text: 'Settings' }), tabs, pane, st.tab === 'connections' ? '' : bar)
      renderBar()
    }

    load()
    return { reload: load }
  }

  window.SettingsApp = { mount }
})()
