/**
 * The factory console page: a three-pane workspace with projects on the left,
 * the project hierarchy in the middle, and the live session workspace on the
 * right. It is one self-contained document so the console keeps zero runtime
 * dependencies and works as an installable local PWA.
 */
export function consolePage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0f1218" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#eef2f8" media="(prefers-color-scheme: light)">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/console-192.png">
<link rel="stylesheet" href="/xterm.css">
<link rel="stylesheet" href="/settings.css">
<script src="/settings.js" defer></script>
<title>SoftDevry</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0b0d12; --panel: #12161f; --panel2: #0f1218; --panel3: #171d28;
    --line: #252d3b; --line2: #1c2330; --text: #e6ebf2; --muted: #8b97a8;
    --accent: #6c8cff; --accent2: #3b9eff; --ok: #4fd18b; --warn: #f0b44c; --bad: #ff6b6b;
    --series-1:#3987e5; --series-2:#d95926; --series-3:#199e70; --series-4:#c98500;
    --series-5:#d55181; --series-6:#0ca30c; --series-7:#9085e9; --series-8:#e66767;
    --radius: 10px;
  }
  @media (prefers-color-scheme: light) {
    :root { color-scheme: light; --bg:#f4f7fb; --panel:#fff; --panel2:#eef2f8; --panel3:#e7edf6; --line:#d8e1eb; --line2:#e3eaf3; --text:#17212d; --muted:#5d6b7a;
      --series-1:#2a78d6; --series-2:#eb6834; --series-3:#1baf7a; --series-4:#eda100;
      --series-5:#e87ba4; --series-6:#008300; --series-7:#6250d6; --series-8:#e34948; }
  }
  * { box-sizing: border-box; scrollbar-width:thin; scrollbar-color:var(--line) transparent; }
  ::-webkit-scrollbar { width:8px; height:8px; }
  ::-webkit-scrollbar-thumb { background:var(--line); border-radius:999px; }
  ::-webkit-scrollbar-thumb:hover { background:var(--muted); }
  ::-webkit-scrollbar-track { background:transparent; }
  [hidden] { display: none !important; }
  html, body { height: 100%; }
  body { margin:0; font:14px/1.45 ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); overflow:hidden; }
  button, input, select, textarea { font:inherit; color:var(--text); }
  button { background:transparent; border:1px solid var(--line); border-radius:7px; padding:5px 9px; cursor:pointer; }
  button:disabled { opacity:.45; cursor:not-allowed; }
  button:hover { background:var(--panel3); }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  button.primary:hover { background:#7d9aff; }
  button.bad { color:var(--bad); border-color:var(--bad); }
  button.small { padding:2px 7px; font-size:12px; }
  input, select, textarea { background:var(--bg); border:1px solid var(--line); border-radius:7px; padding:6px 9px; }
  textarea { width:100%; min-height:64px; resize:vertical; font:12px/1.4 ui-monospace,monospace; }
  input:hover:not(:disabled), select:hover:not(:disabled), textarea:hover:not(:disabled) { border-color:color-mix(in srgb, var(--accent) 40%, var(--line)); }
  input:focus, select:focus, textarea:focus { border-color:var(--accent); outline:none; box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
  input::placeholder, textarea::placeholder { color:color-mix(in srgb, var(--muted) 70%, transparent); }
  input:disabled, select:disabled, textarea:disabled { opacity:.55; cursor:not-allowed; }
  .config-card select, .table-wrap select, .dash-filters select, .form-grid select, .sx select { appearance:none; -webkit-appearance:none; padding-right:30px; cursor:pointer; background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 4.5 6 8l3.5-3.5' fill='none' stroke='%238b97a8' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E"); background-repeat:no-repeat; background-position:right 10px center; }
  input[type=checkbox], input[type=radio] { accent-color:var(--accent); }
  .config-card input:not([type=checkbox]):not([type=radio]), .config-card select, .table-wrap input:not([type=checkbox]):not([type=radio]), .table-wrap select, .dash-filters input, .dash-filters select, .form-grid input:not([type=checkbox]), .form-grid select { min-height:34px; padding:6px 11px; border-radius:8px; }
  .config-card textarea, .table-wrap textarea { min-height:150px; padding:10px 12px; line-height:1.55; border-radius:8px; }
  .config-card label { gap:6px; font-weight:600; letter-spacing:.01em; }
  .config-card label.check { font-weight:400; }
  .config-card .form-row { gap:14px; margin-bottom:12px; }
  .config-card .actions { margin-top:12px; }
  .cards .config-card label + label { margin-top:12px; }
  .table-wrap td input:not([type=checkbox]), .table-wrap td select { width:100%; }
  .table-wrap textarea { padding:10px 12px; line-height:1.55; border-radius:8px; }
  .table-wrap td input[type=number] { width:84px; }
  .dash-filters label { gap:8px; }
  .ev-legend { font-size:11px; margin:4px 0 8px; }
  .ev-actor { font-weight:600; white-space:nowrap; }
  .ev-what { white-space:nowrap; }
  .ev-dot { display:inline-block; width:7px; height:7px; border-radius:50%; background:var(--muted); margin-right:7px; vertical-align:1px; }
  .ev-dot.ok { background:var(--ok); } .ev-dot.warn { background:var(--warn); } .ev-dot.bad { background:var(--bad); }
  .muted { color:var(--muted); }
  .ok { color:var(--ok); } .warn { color:var(--warn); } .bad { color:var(--bad); } .review { color:var(--accent); }
  code { font:12px ui-monospace,monospace; color:var(--muted); }
  .pill { border:1px solid var(--line); border-radius:999px; padding:2px 8px; color:var(--muted); font-size:11px; white-space:nowrap; }
  .pill.ok { border-color:color-mix(in srgb, var(--ok) 45%, transparent); color:var(--ok); }
  .pill.warn { border-color:color-mix(in srgb, var(--warn) 45%, transparent); color:var(--warn); }
  .pill.bad { border-color:color-mix(in srgb, var(--bad) 45%, transparent); color:var(--bad); }
  .pill.review { border-color:color-mix(in srgb, var(--accent) 45%, transparent); color:var(--accent); }
  .empty { color:var(--muted); padding:14px; text-align:center; }
  .row { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  .actions { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
  #statusbar { position:fixed; left:0; right:0; bottom:0; height:26px; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:0 10px; background:var(--panel2); border-top:1px solid var(--line); font-size:12px; color:var(--muted); z-index:60; overflow:hidden; white-space:nowrap; }
  #toast { position:fixed; left:50%; bottom:40px; transform:translateX(-50%); background:var(--panel3); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:7px 14px; font-size:12px; box-shadow:0 8px 24px rgba(0,0,0,.35); z-index:90; max-width:80vw; }
  #statusbar > * { flex-shrink:0; }
  #statusbar { overflow-x:auto; scrollbar-width:none; }
  #statusbar .sb-group { display:flex; align-items:center; gap:4px; min-width:0; }
  .sb-item { display:inline-flex; align-items:center; gap:6px; padding:0 8px; height:26px; cursor:default; }
  .sb-item.env { background:color-mix(in srgb, var(--accent) 28%, var(--panel2)); color:var(--text); }
  .sb-item.warn { color:var(--warn); }
  .sb-item.low { background:var(--bad); color:#fff; }
  .form-grid label.check, .scope-repos label.check { display:flex; flex-direction:row; align-items:center; gap:8px; color:var(--text); font-size:13px; }
  .form-grid label.check input, .scope-repos input, .days input { width:auto; min-height:0; }
  .scope-repos { display:grid; gap:6px; }
  .days { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
  .days label.check { padding:4px 10px; border:1px solid var(--line); border-radius:99px; font-size:12px; cursor:pointer; }
  .scope-rule { display:flex; gap:8px; align-items:flex-start; flex-wrap:wrap; padding:10px; border:1px solid var(--line); border-radius:10px; background:var(--panel2); }
  .form-grid .scope-rule > select { width:150px; flex:none; }
  .form-grid .scope-values input { width:auto; }
  .scope-is { color:var(--muted); font-size:12px; padding-top:8px; }
  .scope-hint { flex-basis:100%; color:var(--muted); font-size:12px; }
  .scope-menu { position:absolute; left:0; right:0; top:100%; margin-top:4px; z-index:30; max-height:260px; overflow:auto; background:var(--panel3); border:1px solid var(--line); border-radius:10px; box-shadow:0 10px 30px rgba(0,0,0,.35); padding:4px; }
  .scope-opt { display:block; width:100%; text-align:left; border:0; border-radius:7px; padding:7px 10px; font-size:13px; background:none; }
  .scope-opt:hover { background:color-mix(in srgb, var(--accent) 18%, transparent); }
  .scope-none { padding:8px 10px; color:var(--muted); font-size:12px; }
  .scope-values { position:relative; flex:1; min-width:220px; display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
  .scope-values input { flex:1; min-width:160px; }
  .scope-chip { display:inline-flex; align-items:center; gap:4px; padding:3px 4px 3px 10px; border-radius:99px; background:color-mix(in srgb, var(--accent) 16%, var(--panel)); border:1px solid color-mix(in srgb, var(--accent) 40%, var(--line)); font-size:12px; }
  .scope-chip button { border:0; padding:0 6px; background:none; color:var(--muted); }
  .scope-chip button:hover { color:var(--bad); background:none; }
  .scope-and { text-align:center; color:var(--muted); font-size:11px; text-transform:uppercase; letter-spacing:.08em; margin:4px 0; }
  .scope-empty { padding:12px; border:1px dashed var(--line); border-radius:10px; color:var(--muted); font-size:13px; }
  .scope-preview { margin-top:14px; padding:12px; border:1px solid var(--line); border-radius:10px; }
  .scope-count { font-size:13px; margin-bottom:6px; }
  .scope-preview ul { margin:6px 0 0; padding-left:18px; font-size:12px; max-height:200px; overflow:auto; }
  .scope-preview summary { cursor:pointer; color:var(--muted); font-size:12px; }
  .section-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:0 0 8px; }
  .section-head > span:first-child { font-size:11px; font-weight:700; letter-spacing:.09em; text-transform:uppercase; color:var(--muted); }
  .section-head button { font-size:11px; padding:2px 7px; }
  .wide { width:100%; }

  #titlebar { display:none; }
  @media (display-mode: window-controls-overlay) {
    #titlebar { display:flex; align-items:center; gap:8px; position:fixed; left:0; top:0; width:100%; height:env(titlebar-area-height, 33px); padding-left:12px; box-sizing:border-box; background:var(--panel2); border-bottom:1px solid var(--line2); color:var(--muted); font-size:12px; -webkit-app-region:drag; app-region:drag; z-index:70; }
    #titlebar img { width:16px; height:16px; }
    body { padding-top:env(titlebar-area-height, 33px); box-sizing:border-box; }
    #app { height:calc(100vh - 26px - env(titlebar-area-height, 33px)) !important; }
  }
  #app { display:grid; grid-template-columns:var(--left,222px) 5px var(--middle,340px) 5px minmax(0,1fr); height:calc(100vh - 26px); overflow:hidden; }
  .splitter { background:var(--line2); cursor:col-resize; transition:background .15s; }
  .splitter:hover, .splitter.dragging { background:var(--accent); }
  #global { background:var(--panel2); border-right:1px solid var(--line); display:flex; flex-direction:column; min-height:0; }
  #hierarchy { background:var(--panel); border-right:1px solid var(--line); overflow:hidden; min-height:0; display:flex; flex-direction:column; }
  #hierarchy > .hier-head { flex:0 0 auto; }
  .vsplit { flex:0 0 5px; cursor:row-resize; background:var(--line2); transition:background .15s; touch-action:none; }
  .vsplit:hover, .vsplit.dragging { background:var(--accent); }
  .section.collapsed + .vsplit { display:none; }
  #hierarchy > .section { min-height:44px; overflow-y:auto; overflow-x:hidden; }
  #hierarchy > .section[data-section=teams] { flex:1 1 0; }
  #hierarchy > .section[data-section=pm] { flex:0 1 auto; max-height:45%; }
  #hierarchy > .section.collapsed { flex:0 0 auto !important; max-height:none !important; min-height:0; overflow:hidden; }
  #workspace { display:flex; flex-direction:column; min-width:0; min-height:0; background:var(--bg); }
  body.global-view #hierarchy, body.global-view #splitHierarchy { display:none; }
  body.global-view #app { grid-template-columns:var(--left,222px) 5px minmax(0,1fr); }
  @media (min-width:1001px) {
    body.global-collapsed.global-view #app { grid-template-columns:44px minmax(0,1fr); }
  }
  @media (max-width:1000px) {
    body.global-view #app { grid-template-columns:1fr; }
  }

  .brand { height:52px; display:flex; align-items:center; gap:9px; padding:0 12px; border-bottom:1px solid var(--line2); flex-shrink:0; }
  .brand .logo { width:26px; height:26px; display:block; flex-shrink:0; object-fit:contain; }
  .brand strong { font-size:14px; letter-spacing:-.01em; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .brand .collapse { margin-left:auto; border:none; color:var(--muted); }
  .nav-section { padding:10px 8px 4px; overflow-y:auto; flex:0 1 auto; max-height:55%; min-height:0; }
  .nav-group { padding:6px 8px 8px; border-top:1px solid var(--line2); margin-top:6px; flex:1 1 auto; }
  .nav-group > button { width:100%; text-align:left; border:none; background:transparent; padding:7px 8px; color:var(--muted); display:flex; align-items:center; gap:8px; border-radius:8px; }
  .nav-group > button:hover, .nav-group > button.active { color:var(--text); background:var(--panel3); }
  .nav-group > button.active { box-shadow:inset 2px 0 0 var(--accent); }
  .nav-group .nav-head { padding:4px 4px 6px; }
  .nav-head { display:flex; align-items:center; justify-content:space-between; padding:0 4px 6px; }
  .nav-head span { font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.1em; color:var(--muted); }
  .nav-head button { border:none; padding:0 4px; font-size:16px; line-height:1; color:var(--muted); }
  .project-btn { width:100%; display:flex; align-items:center; gap:8px; padding:7px 8px; border:1px solid transparent; border-radius:8px; text-align:left; margin-bottom:2px; }
  .project-row .project-btn { border:none; background:transparent; margin:0; }
  .project-btn .dot { width:7px; height:7px; border-radius:50%; background:var(--muted); flex-shrink:0; }
  .project-btn.active .dot, .project-btn .dot.live { background:var(--ok); box-shadow:0 0 0 3px color-mix(in srgb, var(--ok) 18%, transparent); }
  .project-btn .name { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:13px; }
  .project-btn .name small { display:block; font-size:10px; color:var(--muted); margin-top:1px; }
  .need-badge { min-width:18px; text-align:center; font-size:10px; font-weight:700; padding:1px 6px; border-radius:999px; background:color-mix(in srgb, var(--bad) 22%, transparent); color:var(--bad); }
  .project-btn .count { font-size:11px; color:var(--muted); }
  .nav-bottom { border-top:1px solid var(--line2); padding:8px; flex-shrink:0; }
  .nav-bottom > button { width:100%; text-align:left; border:none; padding:7px 8px; color:var(--muted); display:flex; align-items:center; gap:8px; }
  .nav-bottom > button:hover, .nav-bottom > button.active { color:var(--text); background:var(--panel3); }
  .ico { width:15px; height:15px; flex-shrink:0; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .project-row { display:flex; align-items:center; gap:2px; border:1px solid transparent; border-radius:8px; margin-bottom:2px; padding-right:2px; }
  .project-row:hover, .project-row.active { background:var(--panel3); border-color:var(--line); }
  .project-row .project-btn { flex:1; min-width:0; }
  .project-row .menu { flex-shrink:0; }
  #showGlobal { display:none; width:100%; height:100%; background:var(--panel2); border:none; border-right:1px solid var(--line); flex-direction:column; align-items:center; gap:8px; padding-top:12px; cursor:pointer; color:var(--muted); }
  #showGlobal img { width:26px; height:26px; display:block; }
  #showGlobal span { font-size:15px; line-height:1; }
  #showGlobal:hover { color:var(--text); }
  @media (min-width:1001px) {
    body.global-collapsed #global, body.global-collapsed #splitGlobal { display:none; }
    body.global-collapsed #showGlobal { display:flex; }
    body.global-collapsed #app { grid-template-columns:44px var(--middle,340px) 5px minmax(0,1fr); }
  }

  .hier-head { height:52px; box-sizing:border-box; padding:0 14px; align-items:center; border-bottom:1px solid var(--line2); display:flex; align-items:flex-start; justify-content:space-between; gap:8px; }
  .hier-head h1 { font-size:15px; margin:0; letter-spacing:-.01em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .hier-head .owner { font-size:11px; color:var(--muted); margin-top:2px; }
  .section.collapsed > :not(.section-head) { display:none; }
  .section.collapsed .section-head { margin-bottom:0; }
  .section-title { cursor:pointer; user-select:none; }
  .section-title::before { content:"▾ "; }
  .section.collapsed .section-title::before { content:"▸ "; }
  .section { padding:12px 14px; border-bottom:1px solid var(--line2); }
  .list { display:grid; gap:6px; }
  .loads-picker { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:18px; margin:10px 0; }
  .loads-col { display:grid; gap:5px; align-content:start; }
  .config-card .loads-col label { display:flex !important; flex-direction:row !important; gap:7px; align-items:center; font-size:12px; font-weight:400; text-transform:none; letter-spacing:0; color:var(--text); }
  .config-card .loads-col input { width:auto; margin:0; flex-shrink:0; }
  .loads-list.off { opacity:.45; }
  .loads-list { display:grid; gap:4px; padding-left:20px; max-height:220px; overflow:auto; }
  .worker-tabs { margin:12px 0; }
  [data-wk-pane][hidden] { display:none; }
  .health { display:flex; flex-wrap:wrap; gap:5px; padding:8px 14px; border-bottom:1px solid var(--line2); flex:0 0 auto; }
  .health .chip { font-size:10px; padding:2px 7px; border-radius:999px; border:1px solid var(--line); color:var(--muted); background:var(--panel2); }
  .health .chip.bad { color:var(--bad); border-color:color-mix(in srgb, var(--bad) 45%, transparent); }
  .health .chip.ok { color:var(--ok); border-color:color-mix(in srgb, var(--ok) 45%, transparent); }
  .health .chip.warn { color:var(--warn); border-color:color-mix(in srgb, var(--warn) 45%, transparent); }
  details.filters { margin:6px 0 4px; }
  details.filters > summary { font-size:11px; color:var(--muted); cursor:pointer; list-style:none; }
  details.filters > summary::-webkit-details-marker { display:none; }
  details.filters > summary::before { content:"▸ "; }
  details.filters[open] > summary::before { content:"▾ "; }
  details.filters > summary:hover { color:var(--text); }
  details.history { margin-top:8px; }
  details.history > summary { font-size:11px; color:var(--muted); cursor:pointer; padding:2px 0; }
  details.history > .list { margin-top:6px; }
  .group-head { display:flex; align-items:center; gap:6px; margin:10px 0 4px; font-size:10px; font-weight:700; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); }
  .group-head:first-child { margin-top:2px; }
  .group-head .n { font-weight:600; padding:0 6px; border-radius:999px; background:var(--panel3); }
  .group-head.needs { color:var(--bad); }
  .group-head.working { color:var(--ok); }
  .worker-status { display:flex; align-items:center; gap:6px; margin-top:4px; font-size:10px; color:var(--muted); min-width:0; }
  .worker-status .wdot { width:7px; height:7px; border-radius:50%; background:var(--muted); flex-shrink:0; }
  .worker-status .wdot.on { background:var(--ok); }
  .worker-status .wdot.warn { background:var(--warn); }
  .worker-status .wnow { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; }
  .filter-row { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin:8px 0 0; }
  .filter-row input, .filter-row select { min-width:0; font-size:11px; padding:4px 6px; }
  .filter-row input[type="search"] { flex:1 1 120px; }
  .filter-row .filter-count { font-size:10px; color:var(--muted); white-space:nowrap; }
  #pmSessions { max-height:230px; overflow-y:auto; overscroll-behavior:contain; padding-right:2px; }
  .pm-session { position:relative; width:100%; text-align:left; padding:7px 28px 7px 8px; border-radius:8px; background:var(--panel2); border:1px solid var(--line2); cursor:pointer; }
  .pm-session > .menu { position:absolute; right:5px; top:6px; }
  .pm-session.live { border-color:color-mix(in srgb, var(--ok) 40%, transparent); }
  .pm-session.completed { opacity:.58; border-style:dashed; background:var(--bg); }
  .pm-session.completed:hover { opacity:.82; }
  .pm-session.completed .name { color:var(--muted); }
  .pm-session.completed .meta { color:var(--muted); }
  .pm-session.completed > .menu { opacity:.65; }
  .pm-session .name { font-size:12px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .pm-session .meta { font-size:10px; color:var(--muted); }
  .pm-controls { display:flex; gap:8px; flex-wrap:wrap; align-items:center; font-size:11px; }
  .segmented { display:inline-flex; border:1px solid var(--line); border-radius:7px; overflow:hidden; }
  .segmented button { border:none; border-radius:0; padding:3px 7px; font-size:10px; color:var(--muted); }
  .segmented button.active { background:var(--accent); color:#fff; }
  .team { border:1px solid var(--line2); border-radius:9px; background:var(--panel2); padding:8px; }
  .team-head { display:flex; align-items:center; justify-content:space-between; gap:6px; padding:0 0 6px; }
  .team-head .name { font-size:12px; font-weight:700; }
  .team-head .count { font-size:10px; color:var(--muted); }
  .team-workers { display:grid; gap:8px; }
  .team-manager .worker { border-color:var(--accent); }
  .role-pill { font-size:9px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); border:1px solid var(--line2); border-radius:8px; padding:0 5px; }
  .slot { display:grid; gap:4px; }
  .slot-free { border:1px dashed var(--line2); border-radius:8px; padding:6px 8px; font-size:11px; color:var(--muted); }
  .team-head { cursor:pointer; user-select:none; }
  .team-head .name { flex:1; text-align:left; font-size:13px; }
  .team-workers { margin-left:6px; padding-left:10px; border-left:2px solid var(--line2); }
  .gear { border:none; background:transparent; padding:2px 6px; font-size:14px; color:var(--muted); cursor:pointer; }
  .gear:hover { color:var(--text); }
  .team-toggle { border:none; background:transparent; padding:0 4px; font-size:12px; color:var(--muted); cursor:pointer; }
  .worker-status { flex-wrap:wrap; }
  .worker-status button.small { white-space:nowrap; }
  .team-summary { font-size:11px; margin-right:6px; white-space:nowrap; }
  .team.collapsed [data-team-new-worker] { display:none; }
  .team-actions { display:flex; align-items:center; gap:4px; flex-shrink:0; }
  .team-head .name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .team.collapsed { padding-bottom:4px; }
  .team.collapsed .team-head { padding-bottom:0; }
  .form-row > label, .field { display:grid; gap:6px; color:var(--muted); font-size:12px; font-weight:600; letter-spacing:.01em; min-width:0; }
  .form-row input:not([type=checkbox]):not([type=radio]), .form-row select, .field input, .field select { width:100%; min-height:36px; padding:7px 11px; border-radius:8px; }
  select:not([multiple]) { appearance:none; -webkit-appearance:none; padding-right:30px; cursor:pointer; background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M2.5 4.5 6 8l3.5-3.5' fill='none' stroke='%238b97a8' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E"); background-repeat:no-repeat; background-position:right 10px center; }
  .filter-row select { padding-right:22px; background-position:right 6px center; }
  .cfg-card textarea, .cfg-prompt textarea { width:100%; min-height:130px; padding:10px 12px; line-height:1.55; border-radius:8px; }
  .cfg-table input:not([type=checkbox]), .cfg-table select { min-height:34px; padding:6px 10px; border-radius:8px; }
  .config-crumb { font-size:12px; color:var(--muted); }
  .cfg-proj { display:flex; align-items:center; gap:6px; width:100%; text-align:left; border:none; background:transparent; padding:7px 8px; margin-top:8px; font-size:13px; font-weight:700; border-radius:7px; cursor:pointer; }
  .cfg-proj:hover { background:var(--panel2); }
  .cfg-proj .chev { color:var(--muted); font-size:11px; width:12px; }
  .cfg-proj.active { color:var(--text); }
  .cfg-team { margin:8px 0 1px 22px; font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); }
  .cfg-proj-sep { border-top:1px solid var(--line2); margin:12px 0 6px; }
  .config-nav button.lvl0 { padding-left:10px; }
  .config-nav button.lvl1 { margin-left:14px; width:calc(100% - 14px); }
  .config-nav button.lvl2 { margin-left:22px; width:calc(100% - 22px); border-left:2px solid var(--line2); border-radius:0 7px 7px 0; padding-left:12px; }
  .config-nav button.lvl2.on { border-left-color:var(--accent); }
  .config-nav button.lvl3 { margin-left:34px; width:calc(100% - 34px); border-left:2px solid var(--line2); border-radius:0 7px 7px 0; padding-left:12px; font-size:12.5px; }
  .config-nav button.lvl3.on { border-left-color:var(--accent); }
  .cfg-card { border:1px solid var(--line2); border-radius:10px; background:var(--panel); padding:14px 16px; margin-bottom:14px; }
  .cfg-card header h3 { margin:0 0 2px; font-size:14px; }
  .cfg-card header p { margin:0 0 10px; font-size:12px; }
  .cfg-prompt { margin-bottom:12px; }
  .cfg-prompt-head { display:flex; justify-content:space-between; align-items:baseline; margin-bottom:4px; }
  .cfg-prompt-head label { font-size:12px; font-weight:600; }
  .cfg-sub { font-size:12px; margin:12px 0 4px; font-weight:600; }
  .pipe-toolbar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:8px; margin-bottom:10px; border:1px solid var(--line2); border-radius:8px; background:var(--panel2); }
  .pipe-el { display:inline-flex; align-items:center; gap:7px; cursor:grab; }
  .pipe-glyph { display:inline-block; width:14px; height:14px; border:2px solid var(--muted); border-radius:50%; }
  .pipe-el-step .pipe-glyph { border-radius:3px; width:18px; }
  .pipe-el-resume .pipe-glyph { box-shadow:0 0 0 2px var(--panel2), 0 0 0 3.5px var(--muted); }
  .pipe-el-pause .pipe-glyph { border-style:dashed; }
  .pipe-el-end .pipe-glyph { border-width:4px; }
  .pn-event-pause circle { stroke-dasharray:5 3; }
  .pn-event-start circle { stroke-width:1.5; }
  .rd-ok { color:var(--ok); }
  .rd-warn { color:var(--warn); }
  .rd-bad { color:var(--bad); }
  .pipe-item { border:1px solid var(--line2); border-radius:8px; padding:8px 12px; margin:8px 0; background:var(--panel2); }
  .waiting-you { border-color:var(--warn); }
  .waiting-row { display:flex; gap:12px; align-items:center; justify-content:space-between; padding:8px 0; border-top:1px solid var(--line2); }
  .waiting-row div a, .nmsg a { color:var(--accent); text-decoration:none; } .waiting-row div a:hover, .nmsg a:hover { text-decoration:underline; }
  .waiting-row:first-of-type { border-top:0; }
  .pipe-item-head { display:flex; gap:12px; align-items:center; }
  .pipe-item-text { display:flex; flex-direction:column; gap:2px; min-width:0; flex:1; }
  .pipe-item-text .muted { font-size:12px; }
  .pipe-item.off .pipe-item-text { opacity:.6; }
  .pipe-models { display:flex; flex-wrap:wrap; gap:5px; margin:6px 0 2px; }
  .pipe-model { display:inline-flex; gap:5px; align-items:baseline; border:1px solid var(--line2); border-radius:999px; padding:2px 9px; font-size:11px; color:var(--muted); background:var(--panel2); }
  .pipe-model b { color:var(--text); font-weight:600; }
  .pipe-switch { display:flex; align-items:center; gap:10px; margin-left:auto; }
  .pipe-switch .pipe-also { font-size:12px; color:var(--muted); }
  .pipe-time { width:auto; padding:2px 6px; font-size:12px; }
  .pipe-thumb { margin-top:4px; overflow-x:auto; }
  .pipe-thumb > summary { cursor:pointer; font-size:11px; color:var(--muted); list-style:none; }
  .pipe-thumb > summary::-webkit-details-marker { display:none; }
  .pipe-thumb .when-open { display:none; }
  .pipe-thumb[open] .when-closed { display:none; }
  .pipe-thumb[open] .when-open { display:inline; }
  .pipe-thumb[open] > summary { margin-bottom:6px; }
  .pipe-thumb .pipe-svg { height:120px; width:auto; max-width:none; }
  dialog.pipe-dialog { width:min(1320px,96vw); height:min(860px,92vh); padding:16px 18px; border:1px solid var(--line); border-radius:12px; background:var(--panel); color:var(--text); overflow:auto; }
  dialog.pipe-dialog::backdrop { background:rgba(0,0,0,.55); }
  .pipe-dlg-head h3 { margin:0 0 10px; font-size:15px; }
  .pipe-dlg-foot { display:flex; gap:8px; align-items:center; justify-content:flex-end; margin-top:12px; position:sticky; bottom:-16px; background:var(--panel); padding:8px 0; }
  .pipe-dlg-foot .muted { margin-right:auto; }
  dialog.pipe-dialog .pipe-canvas { min-height:420px; }
  dialog.pipe-dialog .pipe-grid { grid-template-columns:minmax(300px,1fr) 340px; }
  .pipe-grid { display:grid; grid-template-columns:170px minmax(260px,1fr) 280px; gap:12px; align-items:start; }
  @media (max-width:1100px) { .pipe-grid { grid-template-columns:1fr; } }
  .pipe-palette, .pipe-inspect { border:1px solid var(--line2); border-radius:8px; padding:4px 10px 10px; background:var(--panel2); }
  .pipe-pal { display:block; width:100%; text-align:left; margin:3px 0; font-size:12px; }
  .pipe-canvas { border:1px solid var(--line2); border-radius:8px; overflow:auto; min-height:160px; background:var(--panel2); padding:4px; }
  .pipe-svg text { fill:var(--text); font-size:12px; pointer-events:none; }
  .pipe-svg text.sub { fill:var(--muted); font-size:10px; }
  .pn { cursor:pointer; }
  .pn rect, .pn circle { fill:var(--panel); stroke:var(--muted); stroke-width:1.5; }
  .pn circle.inner { fill:none; stroke-width:1; }
  .pn-event-end circle { stroke-width:4; }
  .pn.sel rect, .pn.sel circle { stroke:var(--accent); stroke-width:3; }
  .pn.conn rect, .pn.conn circle { stroke:var(--warn); stroke-dasharray:5 3; }
  .pn:hover rect, .pn:hover circle { stroke:var(--accent2); }
  .pe { fill:none; stroke:var(--muted); stroke-width:1.5; }
  .pa { fill:var(--muted); }
  .pipe-f { display:block; margin:6px 0; font-size:12px; }
  .pipe-f span { display:block; color:var(--muted); margin-bottom:2px; }
  .pipe-f input:not([type=checkbox]), .pipe-f select, .pipe-f textarea { width:100%; box-sizing:border-box; }
  .pipe-f.inline { display:flex; gap:6px; align-items:center; justify-content:flex-start; }
  .pipe-edges { margin:2px 0 8px; padding-left:16px; font-size:12px; }
  .row-actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
  .pipe-block { border:1px solid var(--line2); border-radius:8px; padding:8px 12px; margin:6px 0; }
  .pipe-block summary { cursor:pointer; }
  .pipe-flow { margin:8px 0 2px; padding-left:18px; font-size:12px; line-height:1.9; }
  button.link { border:none; background:transparent; color:var(--accent); font-size:11px; padding:0; cursor:pointer; }
  .cfg-table td, .cfg-table th { vertical-align:middle; }
  .cfg-table input, .cfg-table select { width:100%; min-width:90px; }
  .nowrap { white-space:nowrap; }
  /* The page has 20px of padding: the bar sticks to the true bottom edge and reaches into that padding. */
  .cfg-savebar { position:sticky; bottom:-20px; margin-bottom:-20px; z-index:2; display:flex; justify-content:flex-end; align-items:center; gap:12px; padding:18px 0 28px; background:linear-gradient(transparent, var(--bg) 30%); }
  /* Sticky only when it ends the page: with cards after it (the brief), it would cover their heading. */
  .cfg-savebar:not(:last-child) { position:static; margin-bottom:0; padding:4px 0 8px; background:none; }
  .config-layout { display:grid; grid-template-columns:200px minmax(0,1fr); gap:16px; align-items:start; }
  .config-nav { display:grid; gap:2px; position:sticky; top:0; align-content:start; }
  .config-nav button { text-align:left; border:none; background:transparent; padding:6px 10px; border-radius:7px; font-size:13px; }
  .config-nav button.on { background:var(--panel2); font-weight:700; }
  .pick-row { display:flex; flex-wrap:wrap; }
  .pick-row label { display:inline-flex; align-items:center; gap:6px; margin:0 16px 4px 0; font-size:12px; font-weight:400; }
  .pick-row input { width:auto; margin:0; }
  .config-main textarea { width:100%; min-height:110px; }
  @media (max-width:760px) {
    .config-layout { grid-template-columns:1fr; }
    .config-nav { position:static; }
    /* A table that would only show its first column: each row becomes a card. */
    .cfg-table.phone-cards, .cfg-table.phone-cards tbody, .cfg-table.phone-cards tr, .cfg-table.phone-cards td { display:block; width:100%; }
    .cfg-table.phone-cards thead { display:none; }
    .cfg-table.phone-cards { background:transparent; border:0; }
    .cfg-table.phone-cards tr { border:1px solid var(--line2); border-radius:8px; background:var(--panel2); padding:8px 10px; margin-bottom:8px; }
    .cfg-table.phone-cards td { border:0; padding:3px 0; }
    .cfg-table.phone-cards td[data-label]::before { content:attr(data-label) ': '; color:var(--muted); font-size:11px; }
    .cfg-table.phone-cards td.nowrap { white-space:normal; }
  }
  .config-phone-list { display:grid; gap:2px; }
  .config-phone-list .config-nav { position:static; display:grid; gap:2px; }
  .config-phone-list .config-nav button { padding:10px 12px; font-size:14px; border:1px solid var(--line2); border-radius:8px; background:var(--panel); }
  .config-phone-list .config-nav button.lvl1,
  .config-phone-list .config-nav button.lvl2,
  .config-phone-list .config-nav button.lvl3 { width:100%; margin-left:0; border-left-width:1px; border-radius:8px; }
  .config-phone-list .config-nav button.on { border-color:var(--accent); }
  .config-phone-list .config-nav button.cfg-proj { background:var(--panel3); border-color:var(--line); font-weight:600; }
  .config-phone-list .config-nav .cfg-team { padding:10px 4px 2px; }
  .unassigned-head { font-size:11px; font-weight:700; color:var(--muted); margin:6px 0 2px; }
  .team-actions { display:flex; gap:4px; align-items:center; }
  .worker { border:1px solid var(--line); border-radius:8px; padding:7px; background:var(--panel); cursor:pointer; }
  .worker.expanded { background:var(--panel3); }
  .worker.selected { border-color:var(--accent); }
  .worker.live { border-color:color-mix(in srgb, var(--ok) 45%, transparent); }
  .worker-line { display:flex; align-items:center; gap:6px; }
  .worker-name { flex:0 1 auto; min-width:0; padding:0; font-size:12px; font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; cursor:text; }
  .worker-spacer { flex:1; }
  .inline-name { font:inherit; font-size:12px; font-weight:700; padding:0 2px; min-width:60px; max-width:160px; }
  .worker-name:hover { color:var(--accent); }
  .worker-issues { margin-top:6px; padding-top:6px; border-top:1px solid var(--line2); display:grid; gap:4px; font-size:11px; }
  .worker-issue { display:flex; align-items:center; justify-content:space-between; gap:6px; color:var(--text); text-decoration:none; padding:2px 4px; border-radius:5px; }
  .worker-issue:hover { color:var(--accent); background:var(--panel3); }
  .worker-issue code { font-size:11px; }
  .worker-issues .pill { padding:1px 6px; font-size:10px; }
  .worker-issues strong { display:block; font-size:10px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); margin:0 0 2px; }
  .worker-closed-note { color:var(--muted); font-size:10px; padding:2px 4px; }
  .worker-closed-note code { font-size:10px; }
  .menu { position:relative; }
  .menu > summary { list-style:none; cursor:pointer; padding:0 4px; color:var(--muted); font-size:15px; line-height:1; user-select:none; }
  .menu > summary::-webkit-details-marker { display:none; }
  .menu[open] > summary { color:var(--text); }
  .menu-pop { position:absolute; right:0; top:18px; z-index:25; min-width:150px; background:var(--panel3); border:1px solid var(--line); border-radius:8px; padding:4px; box-shadow:0 8px 24px rgba(0,0,0,.35); }
  .menu-pop button { display:block; width:100%; text-align:left; border:none; border-radius:6px; padding:5px 7px; font-size:11px; }
  .switch { position:relative; display:inline-flex; width:30px; height:17px; flex-shrink:0; }
  .switch input { opacity:0; width:0; height:0; }
  .switch span { position:absolute; inset:0; background:var(--line); border-radius:999px; cursor:pointer; transition:background .15s; }
  .switch span::before { content:''; position:absolute; width:13px; height:13px; left:2px; top:2px; border-radius:50%; background:var(--text); transition:transform .15s; }
  .switch input:checked + span { background:var(--ok); }
  .readonly-field { display:block; padding:6px 0; color:var(--muted); }
  .driver { display:inline-flex; flex-shrink:0; border:1px solid var(--line); border-radius:999px; overflow:hidden; font-size:11px; }
  .driver button { border:0; border-radius:0; background:none; color:var(--muted); padding:1px 8px; min-height:0; cursor:pointer; }
  .driver button.on { background:color-mix(in srgb, var(--accent) 22%, transparent); color:var(--text); font-weight:600; cursor:default; }
  .switch input:disabled + span { opacity:.45; cursor:not-allowed; }
  .switch input:checked + span::before { transform:translateX(13px); background:#0b0d12; }
  .issue-switch { width:26px; height:15px; }
  .issue-switch span::before { width:11px; height:11px; }
  .issue-switch input:checked + span::before { transform:translateX(11px); }
  .toggle-wrap { display:inline-flex; align-items:center; gap:4px; }
  .toggle-caption { font-size:10px; color:var(--muted); text-transform:uppercase; letter-spacing:.05em; cursor:default; }
  .help { display:inline-grid; place-items:center; width:13px; height:13px; border:1px solid var(--line); border-radius:50%; font-size:9px; color:var(--muted); cursor:help; margin-left:2px; vertical-align:middle; }
  .issue-card { width:100%; min-width:0; text-align:left; border:1px solid var(--line2); border-radius:8px; background:var(--panel2); padding:8px; overflow:hidden; }
  .issue-card:hover { border-color:var(--line); background:var(--panel3); }
  .issue-card.selected { border-color:var(--accent); }
  .issue-card.live { border-left:3px solid var(--ok); }
  .issue-card .title { font-size:12px; font-weight:600; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow-wrap:anywhere; flex:1 1 150px; min-width:0; }
  .issue-card .row { align-items:flex-start; gap:6px; }
  .issue-card .row .actions { justify-content:flex-end; max-width:58%; }
  .issue-card .meta { font-size:10px; color:var(--muted); margin-top:2px; overflow-wrap:anywhere; }
  .issue-card .flow { font-size:10px; color:var(--muted); margin-top:4px; letter-spacing:.01em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .issue-card .pr-meta { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:4px; font-size:10px; color:var(--muted); }
  .issue-card .pr-meta .pill { padding:1px 6px; font-size:10px; }
  .pr-open-link { color:var(--accent); text-decoration:none; }
  .pr-open-link:hover { text-decoration:underline; }
  .follow-pr { border:1px solid var(--line); border-radius:9px; padding:10px; display:grid; gap:8px; }
  .follow-pr + .follow-pr { margin-top:10px; }
  .follow-pr .head { display:flex; align-items:center; gap:7px; flex-wrap:wrap; font-size:12px; }
  .follow-pr .kv { font-size:11px; color:var(--muted); }
  .follow-list { display:grid; gap:8px; max-height:52vh; overflow:auto; }
  .follow-item { display:flex; gap:9px; align-items:flex-start; border:1px solid var(--line); border-radius:8px; padding:9px 10px; }
  .follow-item p { margin:0; font-size:12px; line-height:1.45; overflow-wrap:anywhere; }
  .follow-item.done p { color:var(--muted); }
  .follow-item .pill { flex:none; }

  .workspace-head { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:6px 16px; min-height:52px; box-sizing:border-box; border-bottom:1px solid var(--line); background:var(--panel2); flex-shrink:0; flex-wrap:wrap; }
  .workspace-head .min { min-width:0; flex:1 1 240px; }
  .title-line { display:flex; align-items:center; gap:8px; min-width:0; }
  .link-chip { display:inline-flex; align-items:center; padding:1px 8px; border:1px solid var(--line); border-radius:999px; color:var(--muted); text-decoration:none; font-size:11px; flex-shrink:0; }
  .link-chip:hover { color:var(--accent); border-color:var(--accent); }
  .pr-pill { text-decoration:none; cursor:pointer; }
  .pr-pill:hover { border-color:var(--accent); }
  .head-pills { margin-top:4px; }
  .head-pills .pill[hidden] { display:none; }
  .more-menu > summary { border:1px solid var(--line); border-radius:6px; padding:4px 8px; font-size:11px; color:var(--text); }
  .more-menu .menu-pop { min-width:160px; }
  .issue-link { display:inline-grid; place-items:center; width:23px; height:23px; border:1px solid var(--line); border-radius:6px; color:var(--muted); text-decoration:none; flex-shrink:0; font-size:13px; }
  .issue-link:hover { color:var(--accent); border-color:var(--accent); }
  .workspace-head h2 { font-size:14px; margin:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .workspace-head .sub { font-size:11px; color:var(--muted); margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .workspace-head .controls { display:flex; gap:5px; flex-wrap:wrap; justify-content:flex-end; flex-shrink:0; }
  .workspace-head .controls button { padding:4px 8px; font-size:11px; }
  .pipeline { display:flex; gap:6px; align-items:center; padding:9px 16px; border-bottom:1px solid var(--line2); background:var(--panel); overflow-x:auto; flex-shrink:0; min-height:48px; }
  .stage-chip { border:1px solid var(--line); border-radius:999px; padding:4px 9px; font-size:11px; white-space:nowrap; color:var(--muted); }
  .stage-chip.done { color:var(--ok); border-color:color-mix(in srgb, var(--ok) 40%, transparent); }
  .stage-chip.live { color:var(--text); border-color:var(--accent); background:color-mix(in srgb, var(--accent) 16%, transparent); }
  .stage-chip.active { color:var(--accent); border-color:color-mix(in srgb, var(--accent) 50%, transparent); }
  .stage-chip.needs-human { color:var(--bad); border-color:color-mix(in srgb, var(--bad) 55%, transparent); background:color-mix(in srgb, var(--bad) 12%, transparent); }
  .stage-arrow { color:var(--line); }
  .sessions { align-content:start; grid-auto-rows:max-content; padding:8px 16px; border-bottom:1px solid var(--line2); background:var(--panel); display:grid; gap:4px; max-height:150px; overflow:auto; flex-shrink:0; }
  .session { display:flex; align-items:center; gap:10px; font-size:11px; color:var(--muted); padding:2px 0; }
  .session .when { width:135px; flex-shrink:0; }
  .session .stage { width:110px; flex-shrink:0; color:var(--text); }
  .session .kind { width:70px; flex-shrink:0; }
  .session .state { flex:1; }
  .session button { font-size:10px; padding:1px 6px; }

  .term-tools { display:flex; align-items:center; gap:8px; }
  #workspace.term-hidden #terminal { display:none; }
  #workspace.term-hidden #workspaceBody { flex:1 1 auto; justify-content:flex-end; }
  #workspace.term-hidden #terminalPanel { flex:0 0 auto; }
  #workspace.term-hidden .sessions { max-height:none !important; height:auto !important; flex:1 1 auto; min-height:0; overflow:auto; }
  #sessSplit { display:none; }
  #workspace:not(.term-hidden):has(#sessionList:not([hidden])) #sessSplit { display:block; }
  #workspaceBody { flex:1; min-height:0; display:flex; flex-direction:column; }
  #terminalPanel { flex:1; min-height:0; display:flex; flex-direction:column; background:#07090d; }
  .term-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 12px; background:var(--panel2); border-bottom:1px solid var(--line); font-size:11px; color:var(--muted); flex-shrink:0; }
  #terminal { flex:1; min-height:0; padding:4px 6px; overflow:hidden; background:#07090d; }
  #terminal .xterm, #terminal .xterm-viewport { height:100%; }
  .tx { --text:#cfd8e3; --muted:#8b98a8; --panel3:#171d28; --line:#2a3340; --accent:#6c8cff; --ok:#4fd18b; background:#07090d; color:#cfd8e3; white-space:normal !important; font:13px/1.55 ui-sans-serif,system-ui,-apple-system,sans-serif !important; padding:12px 18px !important; }
  .tx code { background:var(--panel3); padding:0 4px; border-radius:4px; font:12px ui-monospace,SFMono-Regular,Menlo,monospace; }
  .tx-a { display:flex; gap:9px; margin:12px 0 4px; }
  .tx-body { white-space:pre-wrap; overflow-wrap:anywhere; min-width:0; }
  .tx-dot { color:var(--text); flex-shrink:0; }
  .tx-dot.ok { color:var(--ok); }
  .tx-tool { display:flex; gap:8px; align-items:baseline; margin:10px 0 2px; font:12px ui-monospace,SFMono-Regular,Menlo,monospace; min-width:0; }
  .tx-tool b { flex-shrink:0; }
  .tx-arg { color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; }
  .tx-res { margin:2px 0 6px 18px; padding:2px 0 2px 10px; border-left:2px solid var(--line); font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace; color:var(--muted); white-space:pre-wrap; overflow-wrap:anywhere; }
  .pm-chip { cursor:pointer; border-style:dashed; }
  .term-tabs { display:flex; gap:1px; background:var(--panel2); border-bottom:1px solid var(--line); overflow-x:auto; flex-shrink:0; }
  .term-tab { display:flex; align-items:center; gap:6px; padding:6px 12px; font-size:11px; color:var(--muted); cursor:pointer; border-right:1px solid var(--line2); border-top:2px solid transparent; white-space:nowrap; user-select:none; }
  .term-tab:hover { color:var(--text); background:var(--panel3); }
  .term-tab.on { color:var(--text); background:#07090d; border-top-color:var(--accent); }
  .term-tab .x { border:none; background:transparent; color:var(--muted); padding:0 2px; font-size:13px; line-height:1; cursor:pointer; }
  .term-tab .x:hover { color:var(--bad); }
  #logPane { flex:1; min-height:0; overflow:auto; background:#07090d; }
  #workspace.term-hidden #logPane, #workspace.term-hidden .term-tabs { display:none; }
  .tx-more { display:block; border:none; background:transparent; padding:0; margin-top:2px; color:var(--accent); font:inherit; cursor:pointer; }
  .tx-more:hover { text-decoration:underline; }
  .tx-you { margin:14px 0 6px; padding:7px 11px; background:var(--panel3); border-radius:7px; border-left:3px solid var(--accent); white-space:pre-wrap; }
  .tx-meta { color:var(--muted); font-size:11px; margin-bottom:6px; }
  .tx-head { font-weight:650; margin:14px 0 4px; color:var(--text); }
  .tx-head.h1 { font-size:16px; } .tx-head.h2 { font-size:15px; } .tx-head.h3 { font-size:13.5px; } .tx-head.h4 { font-size:12.5px; color:var(--muted); }
  .tx-li { display:flex; gap:7px; margin:3px 0; }
  .tx-li::before { content:'•'; color:var(--muted); flex-shrink:0; }
  .tx-li.ordered::before { content:none; }
  .tx-li .tx-mark { color:var(--muted); flex-shrink:0; }
  .tx-li .tx-body { white-space:pre-wrap; overflow-wrap:anywhere; min-width:0; }
  .tx-rule { border:none; border-top:1px solid var(--line); margin:14px 0; }
  .tx-result { color:var(--muted); font-size:12px; }
  .headless-live { margin:0; padding:10px 12px; height:100%; overflow:auto; white-space:pre-wrap; font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace; color:#cfd8e3; }
  .term-note { padding:16px; color:var(--muted); text-align:center; font-size:12px; }
  #subscriptionsView { flex:1; overflow:auto; padding:20px 24px; width:100%; max-width:1500px; margin:0 auto; min-width:0; }
  .sub-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(320px, 1fr)); gap:12px; margin:12px 0; }
  /* Each subscription is one zone: its own frame and header band, so two providers never read as one card. */
  .sub-card { padding:0; overflow:hidden; border:1px solid color-mix(in srgb, var(--accent) 34%, var(--line)); background:var(--panel); border-radius:var(--radius); }
  .sub-card .sub-head { display:flex; justify-content:space-between; gap:8px; padding:10px 12px; background:color-mix(in srgb, var(--accent) 12%, var(--panel)); border-bottom:1px solid var(--line); }
  .sub-card .sub-head strong { font-size:15px; }
  .sub-card .sub-head .muted { font-size:11px; }
  .sub-card .sub-body { padding:6px 12px 10px; }
  .sub-card .sub-body p { margin:6px 0; font-size:12px; color:var(--muted); }
  .sub-window { margin:8px 0; }
  .sub-window-head { display:flex; justify-content:space-between; font-size:12px; }
  .sub-bar { position:relative; height:8px; border-radius:4px; background:var(--line2); margin-top:4px; overflow:visible; }
  .sub-bar i { display:block; height:100%; border-radius:4px; background:var(--ok); }
  .sub-bar i.warn { background:var(--warn); } .sub-bar i.bad { background:var(--bad); }
  .sub-bar b { position:absolute; top:-2px; width:1px; height:12px; background:var(--muted); }
  .sub-reset, .sub-spend { font-size:11px; margin-top:2px; }
  .sub-balance { display:flex; justify-content:space-between; align-items:baseline; margin:6px 0; }
  .sub-balance strong { font-size:20px; }
  .sub-spend { margin:0; padding:7px 12px; background:var(--panel2); border-top:1px solid var(--line2); }
  .sub-alerts { border-left:3px solid var(--warn); }
  .sub-alerts h3 { color:var(--warn); }
  .sub-budget { border-left:3px solid var(--accent2); }
  .sub-budget h3 { color:var(--accent2); }
  #weekView { flex:1; overflow:auto; padding:20px 24px; width:100%; max-width:1500px; margin:0 auto; min-width:0; }
  .week-line { display:flex; gap:12px; align-items:center; justify-content:space-between; }
  .week-line.stopped { border-color:var(--bad); }
  .week-table td { padding:4px 8px; vertical-align:top; }
  #weekView .dash { display:flex; gap:10px; flex-wrap:wrap; margin:8px 0; }
  .dash-stat { border:1px solid var(--line); border-radius:8px; padding:8px 14px; display:flex; flex-direction:column; min-width:110px; background:var(--panel2); }
  .dash-stat b { font-size:20px; }
  .dash-stat span { font-size:11px; color:var(--muted); }
  #dashboardView, #notificationsView, #configView, #settingsView, #archiveView, #meetingsView { flex:1; overflow:auto; padding:20px; }
  #dashboardView, #notificationsView, #configView, #settingsView, #archiveView, #meetingsView { width:100%; max-width:1500px; margin:0 auto; min-width:0; }
  #meetingsSide { display:none; }
  body.meetings-view #meetingsSide { display:block; flex:1 1 auto; overflow:auto; }
  body.meetings-view #hierarchy > :not(#meetingsSide) { display:none !important; }
  .side-head { display:flex; align-items:center; justify-content:space-between; padding:8px 12px 6px; font-size:11px; font-weight:600; letter-spacing:.04em; color:var(--muted); }
  .icon-btn { border:none; padding:0 6px; font-size:16px; line-height:1; color:var(--muted); }
  .side-group { padding:8px 12px 2px; font-size:11px; font-weight:600; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
  .side-item { padding:5px 12px 5px 20px; cursor:pointer; border-left:2px solid transparent; }
  .side-item:hover { background:var(--panel3); }
  .side-item.selected { background:color-mix(in srgb, var(--accent) 18%, transparent); border-left-color:var(--accent); }
  .side-title { display:flex; align-items:center; gap:6px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .side-meta { font-size:11px; color:var(--muted); padding-left:14px; }
  .side-empty, .side-note { padding:4px 12px; font-size:12px; }
  .state-dot { width:8px; height:8px; border-radius:50%; background:var(--muted); flex-shrink:0; }
  .state-dot.running { background:var(--ok); }
  .state-dot.open { background:var(--accent); }
  .meetings { display:grid; grid-template-columns:minmax(220px, 300px) 1fr; gap:16px; min-height:0; }
  @media (max-width: 800px) { .meetings { grid-template-columns:1fr; } }
  .meeting-list .item { border:1px solid var(--line); border-radius:var(--radius); padding:8px 10px; margin-bottom:6px; cursor:pointer; }
  .meeting-list .item.selected { border-color:var(--accent); }
  .meeting-list .item .meta { color:var(--muted); font-size:12px; }
  .meeting-room { display:flex; flex-direction:column; gap:10px; min-width:0; }
  .meeting-people { display:flex; flex-wrap:wrap; gap:6px; }
  .meeting-people .pill.chair { border-color:var(--accent); }
  .chat { border:1px solid var(--line); border-radius:var(--radius); padding:10px; max-height:58vh; overflow:auto; display:flex; flex-direction:column; gap:8px; }
  .chat .msg { max-width:80%; padding:6px 10px; border-radius:10px; background:color-mix(in srgb, var(--panel) 70%, var(--line)); white-space:pre-wrap; overflow-wrap:anywhere; }
  .chat .msg.mine { align-self:flex-end; background:color-mix(in srgb, var(--accent) 20%, var(--panel)); }
  .chat .msg.room { align-self:center; background:none; color:var(--muted); font-size:12px; }
  .chat .msg.asks-me { outline:1px solid var(--warn); }
  .chat .who { font-size:11px; color:var(--muted); margin-bottom:2px; }
  .composer { display:flex; flex-direction:column; gap:6px; }
  .composer textarea { width:100%; min-height:60px; }
  .composer .row, .meeting-form .row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .meeting-form { border:1px solid var(--line); border-radius:var(--radius); padding:12px; display:flex; flex-direction:column; gap:8px; }
  .meeting-form textarea { min-height:70px; }
  .button-like { border:1px solid var(--line); border-radius:6px; padding:3px 10px; cursor:pointer; }
  .advisor-files { display:grid; gap:4px; margin:6px 0; }
  .advisor-file { display:flex; justify-content:space-between; align-items:center; gap:8px; border:1px solid var(--line2); border-radius:7px; padding:5px 8px; font-size:12px; }
  .advisor-file .muted { font-size:11px; }
  .meeting-top { margin-bottom:10px; }
  .meeting-top .back { border:1px solid var(--line); background:var(--panel3); }
  a.slack-answer { display:inline-flex; align-items:center; gap:6px; flex:none; white-space:nowrap; padding:5px 12px; border-radius:4px; background:var(--accent); border:1px solid var(--accent); color:#fff; text-decoration:none; font-size:12px; font-weight:600; }
  a.slack-answer:hover { background:color-mix(in srgb, var(--accent) 85%, #fff); color:#fff; text-decoration:none; }
  a.slack-answer svg { width:13px; height:13px; }
  .merged-list { border:1px solid var(--line); border-radius:8px; overflow:hidden; }
  .merged-row { display:grid; grid-template-columns:minmax(0,1fr) auto 150px 64px; gap:14px; align-items:center; padding:7px 12px; border-top:1px solid var(--line2); }
  .merged-row:first-child { border-top:0; }
  .merged-row:hover { background:var(--panel2); }
  .merged-title { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .merged-links { display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; }
  .merged-links a { font-size:11px; padding:1px 7px; border:1px solid var(--line); border-radius:10px; color:var(--muted); text-decoration:none; white-space:nowrap; }
  .merged-links a:hover { color:var(--text); border-color:var(--accent); }
  .merged-size { display:flex; align-items:center; gap:8px; font-size:11px; color:var(--muted); font-variant-numeric:tabular-nums; }
  .merged-size .bar { flex:1; height:4px; border-radius:2px; background:var(--line2); overflow:hidden; }
  .merged-size .bar i { display:block; height:100%; background:var(--accent2); }
  .merged-size.big { color:var(--bad); }
  .merged-size.big .bar i { background:var(--bad); }
  .merged-when { font-size:11px; color:var(--muted); text-align:right; white-space:nowrap; }
  .merged-more > summary { padding:7px 12px; cursor:pointer; color:var(--muted); font-size:12px; border-top:1px solid var(--line2); }
  .broken-row { display:flex; gap:12px; align-items:center; justify-content:space-between; padding:7px 0; border-top:1px solid var(--line2); }
  .broken-row:first-child { border-top:0; }
  .broken-row .why { color:var(--muted); font-size:12px; }
  #workerView { flex:1; overflow:auto; padding:20px; }
  #emptyView { flex:1; display:grid; place-items:safe center; padding:30px; overflow:auto; min-height:0; }
  .dash, .cards, .form-row, .table-wrap { min-width:0; }
  .empty-card { max-width:430px; text-align:center; color:var(--muted); }
  .empty-card h2 { color:var(--text); margin:0 0 6px; font-size:20px; letter-spacing:-.02em; }
  .empty-card p { margin:0; font-size:13px; }
  .worker-hero { background:linear-gradient(180deg, var(--panel3), var(--panel)); border:1px solid var(--line); border-radius:14px; padding:16px; margin-bottom:14px; }
  .worker-hero .top { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; }
  .worker-hero h2 { margin:0; font-size:20px; letter-spacing:-.02em; }
  .worker-hero .sub { color:var(--muted); font-size:12px; margin-top:3px; }
  .worker-kv { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:10px; margin-top:14px; }
  .worker-kv > div { background:var(--bg); border:1px solid var(--line2); border-radius:9px; padding:8px 10px; min-width:0; }
  .worker-kv .label { color:var(--muted); font-size:10px; text-transform:uppercase; letter-spacing:.07em; }
  .worker-kv .value { font-size:12px; margin-top:2px; overflow-wrap:anywhere; }
  .overview { padding:20px 28px; max-width:1100px; }
  .overview h3 { font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); margin:18px 0 6px; }
  .overview-cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(320px, 1fr)); gap:8px; }
  .worker-hero .actions button { border:1px solid var(--line); background:var(--panel3); color:var(--text); padding:3px 12px; }
  .worker-hero .actions button:hover { border-color:var(--accent); }
  .wstats { display:flex; gap:24px; margin-top:10px; }
  .wstat .v { font-size:18px; font-weight:600; margin-right:6px; }
  .wstat .l { color:var(--muted); font-size:12px; }
  .worker-panel .srow + .srow { margin-top:1px; }
  .worker-grid .worker-panel:nth-child(2) { max-height:60vh; overflow:auto; }
  .workspace-head .back { border:1px solid var(--line); background:var(--panel3); margin-right:10px; align-self:center; }
  .srow { display:grid; grid-template-columns:10px minmax(0,1fr) auto; column-gap:8px; row-gap:1px; align-items:center; padding:3px 6px; cursor:pointer; border-radius:3px; }
  .srow:hover { background:var(--panel3); }
  .srow .wdot { width:8px; height:8px; border-radius:50%; background:var(--muted); }
  .srow .wdot.on.idle { background:var(--warn); }
  .srow .wdot.on { background:var(--ok); }
  .srow .sname { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .srow .smeta { font-size:11px; color:var(--muted); }
  .smodel { font-size:10.5px; color:var(--muted); border:1px solid var(--line); border-radius:3px; padding:0 5px; white-space:nowrap; flex:none; font-family:var(--mono, monospace); justify-self:start; max-width:100%; overflow:hidden; text-overflow:ellipsis; }
  .srow .smodel { grid-column:2 / 4; border:0; padding:0; }
  .smodel.look { border-style:dashed; }
  .worker-grid { display:grid; grid-template-columns:minmax(0,1.45fr) minmax(280px,1fr); gap:14px; align-items:start; }
  @media (max-width:1100px) { .worker-grid { grid-template-columns:1fr; } }
  .worker-panel { background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:12px; min-width:0; }
  .worker-panel h3 { margin:0 0 10px; font-size:12px; text-transform:uppercase; letter-spacing:.07em; color:var(--muted); }
  .metric-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(92px,1fr)); gap:8px; }
  .metric { background:var(--bg); border:1px solid var(--line2); border-radius:9px; padding:9px; }
  .metric .value { font-size:18px; font-weight:750; letter-spacing:-.02em; }
  .metric .label { color:var(--muted); font-size:10px; }
  .trail { display:flex; flex-direction:column; gap:2px; }
  .trail-day { font-size:10px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); padding:10px 0 4px; }
  .trail-item { display:grid; grid-template-columns:64px 110px minmax(0,1fr); gap:8px; align-items:start; padding:7px 9px; border-left:2px solid var(--line2); background:var(--bg); border-radius:0 7px 7px 0; font-size:11px; }
  .trail-item.alert { border-left-color:var(--bad); }
  .trail-item.alert.grouped { background:color-mix(in srgb, var(--bad) 6%, var(--bg)); }
  .trail-item.selection { border-left-color:var(--accent); }
  .trail-item.assignment { border-left-color:var(--ok); }
  .trail-item .time { color:var(--muted); white-space:nowrap; }
  .trail-item .kind { color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .trail-item .msg { overflow-wrap:anywhere; }
  .trail-item .msg code { color:var(--text); }
  .trail-filter { display:flex; gap:5px; flex-wrap:wrap; margin-bottom:8px; }
  .trail-filter button.active { border-color:var(--accent); color:var(--accent); }
  .worker-issue-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:7px 8px; border:1px solid var(--line2); border-radius:8px; background:var(--bg); margin-bottom:5px; cursor:pointer; }
  .worker-issue-row:hover { border-color:var(--line); background:var(--panel3); }
  .worker-issue-row .key { font-size:11px; font-weight:650; }
  .worker-issue-row .meta { font-size:10px; color:var(--muted); }
  .selection-panel { margin-bottom:14px; }
  .selection-idle { border:1px solid var(--line2); border-left:3px solid var(--warn); border-radius:0 8px 8px 0; background:var(--bg); padding:8px 10px; margin:8px 0; font-size:12px; }
  .selection-idle.bad { border-left-color:var(--bad); }
  .selection-idle.ok { border-left-color:var(--ok); }
  .selection-idle.muted { border-left-color:var(--muted); }
  .selection-counts { display:flex; flex-wrap:wrap; gap:6px 10px; font-size:11px; color:var(--muted); margin:6px 0; }
  .selection-row { display:flex; align-items:flex-start; gap:8px; padding:5px 6px; border-bottom:1px solid var(--line2); font-size:11px; border-radius:5px; }
  .selection-row[data-issue-select] { cursor:pointer; }
  .selection-row[data-issue-select]:hover { background:var(--panel3); }
  .selection-row .issue { font-weight:650; white-space:nowrap; }
  .selection-row .detail { color:var(--muted); overflow-wrap:anywhere; }
  .selection-row .spacer { flex:1; }
  .selection-group { margin-top:8px; }
  .selection-group > summary { cursor:pointer; font-size:11px; color:var(--muted); padding:4px 0; }
  .selection-decision { background:var(--bg); border:1px solid var(--line2); border-radius:8px; padding:7px 9px; margin:7px 0; font-size:11px; overflow-wrap:anywhere; }
  .selection-prompt { max-height:220px; overflow:auto; white-space:pre-wrap; font-size:10px; background:var(--bg); border:1px solid var(--line2); border-radius:8px; padding:8px; margin-top:6px; }
  .blocked-row { border-bottom:1px solid var(--line2); padding:6px 0; font-size:11px; }
  .blocked-row .deps { display:flex; flex-wrap:wrap; gap:5px; margin-top:4px; align-items:center; }
  .dash { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px; margin-bottom:18px; }
  .dash-filters { display:flex; gap:14px; align-items:center; flex-wrap:wrap; margin:0 0 14px; }
  .dash-filters label { display:flex; gap:6px; align-items:center; font-size:12px; color:var(--muted); }
  .stat { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:12px; }
  .stat .label { font-size:11px; color:var(--muted); }
  .stat .value { font-size:24px; font-weight:750; margin-top:2px; letter-spacing:-.03em; }
  .stat .stat-sub { font-size:10px; color:var(--muted); margin-top:2px; }
  .chart-grid { display:grid; grid-template-columns:1fr; gap:14px; margin:10px 0 16px; }
  @media (min-width:1200px) { .chart-grid { grid-template-columns:repeat(2,minmax(0,1fr)); } }
  .chart-card { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:14px 16px; min-width:0; }
  .chart-card h4 { margin:0 0 10px; font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:.06em; }
  .chart-card.chart-wide { grid-column:1/-1; }
  .chart-head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:8px; }
  .chart-head h4 { margin:0; }
  .chart-head select { min-height:30px; padding:4px 28px 4px 9px; font-size:12px; }
  .chart .metric-line { fill:none; stroke:var(--accent); stroke-width:2.2; stroke-linejoin:round; stroke-linecap:round; }
  .chart .metric-area { fill:color-mix(in srgb, var(--accent) 13%, transparent); stroke:none; }
  .chart .metric-hit { fill:transparent; }
  .chart { width:100%; height:auto; display:block; }
  .session-alert { display:flex; gap:12px; align-items:center; justify-content:space-between; padding:10px 14px; background:color-mix(in srgb, var(--warn) 10%, var(--panel)); border-bottom:1px solid color-mix(in srgb, var(--warn) 45%, transparent); font-size:12px; }
  .session-alert[hidden] { display:none; }
  .chart .chart-bar { fill:var(--accent); opacity:.9; }
  .chart .chart-track { fill:var(--line2); }
  .chart line.chart-grid { stroke:var(--line2); stroke-width:1; }
  .chart-axis { fill:var(--muted); font-size:13px; }
  .chart-label { fill:var(--muted); font-size:14px; }
  .chart-value { fill:var(--text); font-size:13px; }
  .chart-legend { fill:var(--muted); font-size:13px; }
  .chart-empty { color:var(--muted); font-size:12px; padding:10px 0; }
  .chart-tip { position:fixed; z-index:80; pointer-events:none; background:var(--panel3); border:1px solid var(--line); border-radius:6px; padding:5px 8px; font-size:12px; color:var(--text); box-shadow:0 6px 18px rgba(0,0,0,.35); max-width:280px; }
  .usage-details { margin:6px 0; }
  .usage-details summary { cursor:pointer; color:var(--muted); font-size:11px; }
  .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:10px; }
  .config-card { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:12px; min-width:0; }
  .config-card h3 { margin:0 0 8px; font-size:13px; }
  .config-card p { margin:5px 0; font-size:12px; color:var(--muted); }
  .config-card label { display:grid; gap:4px; color:var(--muted); font-size:11px; }
  .config-card label.check { display:flex; flex-direction:row; align-items:center; gap:6px; color:var(--text); font-size:12px; }
  .config-card label.check input { width:auto; }
  .config-card .check-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px 12px; }
  .config-card.span-2 { grid-column:span 2; }
  @media (max-width:900px) { .config-card.span-2 { grid-column:span 1; } }
  .config-card input, .config-card select, .config-card textarea { width:100%; }
  .config-card .form-row { align-items:start; }
  .cards { align-items:start; }
  button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline:2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset:1px; }
  #notifBadge { margin-left:6px; }
  .notif-list { display:flex; flex-direction:column; gap:9px; }
  .notif-day { font-size:10px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); padding:10px 0 2px; }
  .notif-item { display:grid; grid-template-columns:34px minmax(0,1fr) auto; gap:12px; align-items:start; background:linear-gradient(180deg, var(--panel3), var(--panel)); border:1px solid var(--line); border-left:3px solid var(--line); border-radius:12px; padding:12px 14px; }
  .notif-item.unread { background:linear-gradient(180deg, color-mix(in srgb, var(--accent) 10%, var(--panel3)), var(--panel)); border-color:color-mix(in srgb, var(--accent) 55%, var(--line)); border-left-color:var(--accent); box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--accent) 18%, transparent); }
  .notif-item.read { background:var(--panel); border-color:var(--line2); }
  .notif-item.read .notif-main { opacity:.68; }
  .notif-item.read .notif-icon { opacity:.5; }
  .notif-item.kind-human-review { border-left-color:var(--accent); }
  .notif-item.kind-blocked, .notif-item.kind-interrupted, .notif-item.kind-invalid { border-left-color:var(--bad); }
  .notif-item.kind-budget { border-left-color:var(--warn); }
  .notif-icon { width:34px; height:34px; display:grid; place-items:center; border-radius:9px; background:var(--bg); border:1px solid var(--line2); color:var(--muted); }
  .notif-item.unread .notif-icon { color:var(--accent); background:color-mix(in srgb, var(--accent) 12%, var(--bg)); border-color:color-mix(in srgb, var(--accent) 35%, var(--line2)); }
  .notif-main { min-width:0; }
  .notif-meta { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:11px; color:var(--muted); }
  .notif-kind { font-size:10px; text-transform:uppercase; letter-spacing:.07em; font-weight:700; }
  .notif-kind.bad { color:var(--bad); } .notif-kind.review { color:var(--accent); } .notif-kind.warn { color:var(--warn); }
  .notif-title { margin:5px 0 0; font-size:13px; font-weight:650; color:var(--text); overflow-wrap:anywhere; display:flex; align-items:center; gap:7px; }
  .notif-item.unread .notif-title { font-weight:750; }
  .unread-dot { width:7px; height:7px; border-radius:50%; background:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 15%, transparent); flex:none; }
  .notif-msg { margin:4px 0 0; font-size:12px; color:var(--muted); overflow-wrap:anywhere; }
  .notif-time { margin-left:auto; white-space:nowrap; }
  .notif-actions { display:flex; gap:3px; align-items:center; }
  .icon-btn { display:inline-grid; place-items:center; width:28px; height:28px; padding:0; border:1px solid transparent; border-radius:7px; color:var(--muted); text-decoration:none; }
  .icon-btn:hover { color:var(--accent); background:var(--panel3); border-color:var(--line); }
  .icon-btn.bad:hover { color:var(--bad); }
  .icon-btn .ico { width:14px; height:14px; }
  .notif-empty { display:flex; flex-direction:column; align-items:center; gap:6px; padding:34px 16px; color:var(--muted); }
  .notif-empty .ico { width:28px; height:28px; }
  .dash-section { margin-bottom:18px; }
  .dash-section header { display:flex; align-items:baseline; gap:10px; margin:6px 0 8px; }
  .dash-section h3 { margin:0; font-size:14px; }
  .dash-attn { padding:9px 12px; border-radius:var(--radius); border:1px solid var(--line); margin-bottom:16px; font-size:13px; }
  .dash-attn.warn { border-color:color-mix(in srgb, var(--warn) 50%, transparent); background:color-mix(in srgb, var(--warn) 9%, transparent); }
  .dash-attn.ok { color:var(--ok); border-color:color-mix(in srgb, var(--ok) 40%, transparent); }
  .stat.ok { border-left:3px solid var(--ok); } .stat.warn { border-left:3px solid var(--warn); } .stat.bad { border-left:3px solid var(--bad); }
  .notif-rules { display:grid; gap:12px; max-width:720px; }
  .notif-events { display:grid; gap:10px; }
  .config-card label.notif-event { display:flex; flex-direction:row; gap:10px; align-items:flex-start; color:var(--text); font-size:12px; }
  .config-card label.notif-event input { width:auto; margin-top:2px; }
  .notif-event > span { display:grid; gap:1px; }
  .notif-unread-only { margin-left:auto; }
  .notif-settings { margin:12px 0; }
  .notif-settings > summary { cursor:pointer; list-style:none; }
  .notif-settings > summary::-webkit-details-marker { display:none; }
  .notif-settings > summary::before { content:'▸'; display:inline-block; width:14px; color:var(--muted); }
  .notif-settings[open] > summary::before { content:'▾'; }
  .notif-settings .settings-body { display:grid; gap:9px; margin-top:10px; }
  table { width:100%; border-collapse:collapse; background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); overflow:hidden; font-size:12px; }
  th, td { text-align:left; padding:7px 9px; border-bottom:1px solid var(--line2); vertical-align:top; }
  th { color:var(--muted); font-size:10px; text-transform:uppercase; letter-spacing:.06em; }
  tr:last-child td { border-bottom:none; }
  .table-wrap { overflow:auto; border-radius:var(--radius); }
  .table-wrap table { min-width:560px; }

  dialog { width:min(980px,94vw); max-height:88vh; background:var(--panel); color:var(--text); border:1px solid var(--line); border-radius:12px; padding:0; }
  dialog::backdrop { background:rgba(0,0,0,.55); }
  dialog form.dialog-head { padding:10px 14px; display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid var(--line); margin:0; }
  .dialog-body { padding:14px; overflow:auto; max-height:calc(88vh - 53px); display:grid; gap:12px; }
  dialog pre { margin:0; padding:14px; overflow:auto; height:calc(100% - 53px); white-space:pre-wrap; font:12px/1.5 ui-monospace,monospace; }
  #confirmDialog { width:min(440px,92vw); height:fit-content; max-height:min(70vh,420px); }
  #confirmDialog .dialog-body { display:block; max-height:none; padding:12px 14px 14px; }
  #confirmDialog #confirmMessage { margin:0; font-size:13px; line-height:1.45; }
  #confirmDialog .actions { margin-top:12px; }
  /* A try-out is its own window: a provider's terminal, no project, no teams. Closing it ends the session. */
  #tryDialog { width:min(1100px,96vw); max-height:92vh; }
  #tryDialog.running { height:min(780px,92vh); }
  #tryDialog .dialog-body { display:flex; flex-direction:column; max-height:calc(88vh - 53px); overflow:auto; }
  #tryDialog.running .dialog-body { height:calc(100% - 53px); max-height:none; overflow:hidden; }
  #tryDialog .try-setup { display:grid; gap:12px; max-width:560px; }
  #tryDialog .try-setup p { margin:0; }
  #tryDialog #tryTerminalWrap { flex:1; min-height:0; display:flex; background:#07090d; border:1px solid var(--line); border-radius:8px; overflow:hidden; }
  #tryDialog #tryTerminal { flex:1; min-height:0; padding:4px 6px; }
  #tryDialog #tryTerminal .xterm, #tryDialog #tryTerminal .xterm-viewport { height:100%; }
  .form-grid { display:grid; gap:10px; }
  .form-grid label { display:grid; gap:4px; color:var(--muted); font-size:12px; }
  .form-grid input, .form-grid select, .form-grid textarea { width:100%; }
  .form-row { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px; }
  .check { display:flex; flex-direction:row; align-items:center; gap:6px; color:var(--text); font-size:12px; }
  .repo-list { display:grid; grid-template-columns:repeat(auto-fit,minmax(230px,1fr)); gap:4px 12px; max-height:160px; overflow:auto; border:1px solid var(--line); border-radius:8px; padding:8px; }
  .repo-list label { display:flex; flex-direction:row; align-items:center; gap:6px; font-size:12px; }
  .worker-auto { border:1px solid var(--line); border-radius:8px; padding:10px; display:grid; gap:8px; }
  .advice-comment { height:auto !important; background:var(--bg); border:1px solid var(--line); border-radius:6px; padding:8px; margin:6px 0; }
  .terminal-note { padding:18px; color:var(--muted); text-align:center; }
  .mobile-only { display:none; }
  .mobile-bar { gap:6px; padding:8px 10px; border-bottom:1px solid var(--line); background:var(--panel2); flex-shrink:0; overflow-x:auto; }
  .mobile-bar button { flex:none; padding:5px 10px; }
  .mobile-bar button.on { border-color:var(--accent); color:var(--text); }
  #auth { max-width:520px; margin:12px; }
  #auth input { width:100%; margin:8px 0; }
  #problemBox { position:fixed; right:16px; bottom:38px; z-index:90; max-width:min(520px,calc(100vw - 32px)); padding:10px 38px 10px 14px; border-radius:10px; background:var(--panel3); border:1px solid var(--bad); color:var(--text); box-shadow:0 10px 30px rgba(0,0,0,.35); font-size:13px; line-height:1.4; }
  #problemBox[hidden] { display:none; }
  #problemClose { position:absolute; top:4px; right:6px; width:24px; height:24px; padding:0; border:0; border-radius:6px; background:none; color:var(--muted); font-size:18px; line-height:1; cursor:pointer; }
  #problemClose:hover { background:var(--panel2); color:var(--text); }
  #actionStatus { font-size:11px; max-width:22ch; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  button.busy { opacity:.6; cursor:progress; }
  @media (max-width:1000px) {
    #app { grid-template-columns:1fr; height:calc(100vh - 26px); }
    .splitter { display:none; }
    #showGlobal { display:none !important; }
    #global, #hierarchy { display:none; }
    body.show-global #global, body.show-hierarchy #hierarchy { display:flex; position:fixed; top:0; bottom:0; left:0; width:min(340px, 88vw); z-index:30; overflow:auto; box-shadow:0 0 0 100vmax rgba(0,0,0,.35); }
    body.show-global #hierarchy, body.show-hierarchy #global { display:none; }
    .mobile-only { display:flex; }
  }
  @media (max-width:640px) {
      .workspace-head { flex-wrap:wrap; }
      #weekView, #subscriptionsView, #meetingsView { padding:12px; }
      .merged-row { grid-template-columns:minmax(0,1fr) auto; }
      .merged-size, .merged-when { display:none; }
      .waiting-row { flex-direction:column; align-items:stretch; }
      .sub-grid { grid-template-columns:1fr; }
      .form-row { grid-template-columns:1fr !important; display:grid; }
      .meeting-room .composer textarea { min-height:90px; }
      /* A meeting form is one column too; a participant line keeps its checkbox beside the name. */
      .meeting-form label { display:grid; gap:4px; }
      .meeting-form label:has(> input[type=checkbox]) { display:inline-flex; align-items:center; gap:8px; vertical-align:middle; margin:3px 0; }
      .meeting-form input:not([type=checkbox]), .meeting-form select, .meeting-form textarea { width:100%; }
      .meeting-list-phone .side-title { white-space:normal; overflow:visible; }
      /* SVG chart text is scaled down on a phone: enlarge it in the chart's own units so it stays legible. */
      .chart-axis, .chart-value { font-size:22px; }
      .chart-label { font-size:24px; }
      .chart-legend { font-size:18px; }
  }


  /* Notifications: a VS Code-like list */
  .panel-head { display:flex; align-items:baseline; gap:10px; margin-bottom:6px; }
  .panel-head h2 { margin:0; }
  .panel-tabs { display:flex; gap:16px; border-bottom:1px solid var(--line); margin-bottom:8px; }
  .panel-tabs button { border:none; border-bottom:1px solid transparent; border-radius:0; padding:6px 0; color:var(--muted); text-transform:uppercase; font-size:11px; letter-spacing:.04em; background:transparent; }
  .panel-tabs button.on { color:var(--text); border-bottom-color:var(--accent); }
  .panel-tabs .badge { background:var(--accent); color:#fff; border-radius:999px; padding:0 5px; font-size:10px; margin-left:4px; }
  .ntool { display:flex; align-items:center; gap:6px; padding:4px 0 8px; flex-wrap:wrap; }
  .ntool .spacer { flex:1; }
  .ntool .chip { border:1px solid var(--line); border-radius:999px; padding:1px 9px; font-size:12px; color:var(--muted); background:transparent; }
  .ntool .chip.on { border-color:var(--accent); color:var(--text); background:color-mix(in srgb, var(--accent) 14%, transparent); }
  .ntool .chip .count { opacity:.7; margin-left:2px; }
  .ntool .check { font-size:12px; color:var(--muted); display:flex; align-items:center; gap:4px; }
  .nlist { border-top:1px solid var(--line); }
  .nday { font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); padding:10px 8px 4px; }
  .nrow.nested { padding-left:32px; opacity:.85; }
  .ncount { border:1px solid var(--line); border-radius:999px; padding:0 6px; font-size:11px; color:var(--muted); background:transparent; }
  .nrow { display:grid; grid-template-columns:20px minmax(0,1fr) auto auto 52px 92px; align-items:center; gap:8px; padding:3px 8px; min-height:26px; border-left:2px solid transparent; }
  .nrow:hover { background:var(--panel3); }
  .nrow.unread { border-left-color:var(--accent); }
  .nrow .nicon { display:flex; color:var(--muted); }
  .nrow .nicon .ico { width:15px; height:15px; }
  .nrow .nicon.bad { color:var(--bad); } .nrow .nicon.warn { color:var(--warn); } .nrow .nicon.review { color:var(--accent); }
  .nrow .ntext { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .nrow .ntitle { color:var(--text); margin-right:8px; }
  .nrow.unread .ntitle { font-weight:600; }
  .nrow .nmsg { color:var(--muted); }
  .nrow .nsrc { color:var(--muted); font-size:11px; background:none; }
  .nrow .ntime { color:var(--muted); font-size:11px; text-align:right; }
  .nrow .nact { display:flex; justify-content:flex-end; gap:2px; visibility:hidden; }
  .nrow:hover .nact { visibility:visible; }
  .nact .icon-btn, .ntool .icon-btn { padding:3px; border:none; border-radius:3px; display:inline-flex; color:var(--muted); }
  .nact .icon-btn:hover, .ntool .icon-btn:hover { background:var(--panel3); color:var(--text); }
  /* On a phone the title wraps instead of being cut, and the actions sit under the time. */
  @media (max-width:640px) {
    .nrow { grid-template-columns:20px minmax(0,1fr) auto; grid-template-areas:'icon text time' 'icon text act'; align-items:start; row-gap:2px; }
    .nrow .nicon { grid-area:icon; margin-top:2px; }
    .nrow .ntext { grid-area:text; white-space:normal; overflow:visible; }
    .nrow .ntime { grid-area:time; }
    .nrow .nact { grid-area:act; visibility:visible; }
    .nrow .nsrc, .nrow .ncount, .nrow > span:empty { display:none; }
  }
  .nact .ico, .ntool .ico { width:15px; height:15px; }
  /* The side bar: an informative roster */
  #hierarchy > .section, #hierarchy > .vsplit { display:none !important; }
  .roster { flex:1 1 auto; overflow:auto; padding:2px 0 8px; }
  .rhead { padding:10px 12px 4px; font-size:11px; font-weight:600; letter-spacing:.04em; text-transform:uppercase; color:var(--muted); }
  .rteam { margin:2px 0 6px; border-left:3px solid var(--team, var(--line)); }
  .rteam-name { padding:4px 10px 2px; font-size:12px; font-weight:600; color:var(--text); }
  .rteam-name::before { content:''; display:inline-block; width:8px; height:8px; border-radius:2px; background:var(--team, var(--muted)); margin-right:6px; }
  .rrow { display:grid; grid-template-columns:10px auto 1fr auto; grid-template-areas:'dot name role sw' 'dot state state sw'; column-gap:6px; align-items:center; padding:3px 10px 3px 12px; cursor:pointer; }
  .rrow:hover { background:var(--panel3); }
  .rrow.selected { background:color-mix(in srgb, var(--accent) 22%, transparent); outline:1px solid color-mix(in srgb, var(--accent) 60%, transparent); outline-offset:-1px; }
  .rrow.lead .rname { font-weight:600; }
  .rrow .wdot { grid-area:dot; width:8px; height:8px; border-radius:50%; background:var(--warn); }
  .rrow .wdot.on { background:var(--ok); }
  .rrow .wdot.person { background:var(--accent); }
  .rrow .rname { grid-area:name; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .rrow .rrole { grid-area:role; font-size:11px; color:var(--muted); white-space:nowrap; }
  .rrow .rstate { grid-area:state; font-size:11px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .rrow .driver { grid-area:sw; }
  .rempty { padding:2px 12px; color:var(--muted); font-size:12px; }
  /* Team colours */
  .team { border-left:3px solid var(--team, var(--line)) !important; }
  .team > .team-head .name::before { content:''; display:inline-block; width:8px; height:8px; border-radius:2px; background:var(--team, var(--muted)); margin-right:6px; vertical-align:middle; }
  .cfg-team::before { content:''; display:inline-block; width:8px; height:8px; border-radius:2px; background:var(--team, var(--muted)); margin-right:6px; vertical-align:middle; }
  .team-head { overflow:hidden; }
  .team-actions { flex-shrink:0; }
  /* ---- VS Code look (Dark/Light Modern): activity bar, side bar, editor, status bar ---- */
  :root {
    --bg:#1f1f1f; --panel:#181818; --panel2:#181818; --panel3:#2a2d2e;
    --line:#2b2b2b; --line2:#2b2b2b; --text:#cccccc; --muted:#9d9d9d;
    --accent:#0078d4; --accent2:#4daafc; --ok:#2ea043; --warn:#cca700; --bad:#f85149;
    --radius:4px;
  }
  @media (prefers-color-scheme: light) {
    :root { --bg:#ffffff; --panel:#f8f8f8; --panel2:#f8f8f8; --panel3:#e8e8e8; --line:#e5e5e5; --line2:#e5e5e5; --text:#3b3b3b; --muted:#6e6e6e; --accent:#005fb8; --accent2:#0078d4; }
  }
  body { font:13px/1.4 "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif; }
  button { border-radius:2px; padding:3px 10px; border-color:var(--line); }
  button:hover { background:var(--panel3); }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  button.primary:hover { background:color-mix(in srgb, var(--accent) 85%, #fff); }
  input, select, textarea { border-radius:2px; background:color-mix(in srgb, var(--bg) 80%, var(--line)); border-color:var(--line); padding:4px 8px; }
  input:focus, select:focus, textarea:focus { box-shadow:none; border-color:var(--accent); outline:1px solid var(--accent); outline-offset:-1px; }
  h1 { font-size:13px; font-weight:600; }
  h2 { font-size:15px; font-weight:600; }
  h3 { font-size:13px; font-weight:600; }
  .pill { border-radius:999px; font-size:11px; }
  .cfg-card, .config-card { background:transparent !important; border:none !important; border-bottom:1px solid var(--line) !important; border-radius:0 !important; box-shadow:none !important; padding:14px 0 !important; }
  .cfg-card header h3 { text-transform:none; }
  .empty-card { border:none; background:transparent; text-align:center; margin-top:15vh; color:var(--muted); }
  #statusbar { background:var(--panel); border-top:1px solid var(--line); height:22px; font-size:12px; }

  @media (min-width:1001px) {
    #app { grid-template-columns:48px 0 var(--middle,300px) 4px minmax(0,1fr) !important; }
    body.global-view #app { grid-template-columns:48px 0 minmax(0,1fr) !important; }
    #splitGlobal { visibility:hidden; pointer-events:none; min-width:0; }
    #global { width:48px; background:var(--panel); border-right:1px solid var(--line); align-items:stretch; overflow:visible; }
    #global .brand { height:40px; justify-content:center; padding:0; border:none; }
    #global .brand strong, #global .brand .collapse, #global .nav-section, #global .nav-head, #showGlobal { display:none !important; }
    #global .nav-group { border:none; margin:0; padding:4px 0; display:flex; flex-direction:column; }
    #global .nav-group > button, #global .nav-bottom > button { position:relative; font-size:0; justify-content:center; padding:12px 0; border-radius:0; color:var(--muted); background:transparent; box-shadow:none; border-left:2px solid transparent; }
    #global .nav-group > button:hover, #global .nav-bottom > button:hover { color:var(--text); background:transparent; }
    #global .nav-group > button.active, #global .nav-bottom > button.active { color:var(--text); border-left-color:var(--text); box-shadow:none; background:transparent; }
    #global .ico { width:24px; height:24px; stroke-width:1.5; }
    #global .nav-group > button .pill, #global .nav-group > button .need-badge { position:absolute; top:6px; right:6px; font-size:9px; min-width:15px; padding:0 4px; line-height:15px; background:var(--accent); color:#fff; border:none; }
    #global .nav-bottom { border:none; padding:0 0 6px; }
    #hierarchy { background:var(--panel); }
  }
  .hier-head { padding:8px 12px; border-bottom:none; display:flex; align-items:center; gap:6px; }
  .hier-head h1 { text-transform:uppercase; font-size:11px; letter-spacing:.04em; color:var(--muted); margin:0; }
  #projectSwitch { font-size:12px; padding:1px 4px; max-width:150px; }
  .section-head { padding:4px 12px; }
  .section-title { text-transform:uppercase; font-size:11px; font-weight:600; letter-spacing:.04em; }
  #workspace { background:var(--bg); }
  #dashboardView, #notificationsView, #configView, #settingsView, #archiveView, #meetingsView { padding:16px 24px; }
</style>
</head>
<body>
<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">
  <symbol id="i-dashboard" viewBox="0 0 24 24"><path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 6-7"/><path d="M20 7v4M20 7h-4"/></symbol>
  <symbol id="i-files" viewBox="0 0 24 24"><path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4"/><path d="M9 12h6M9 16h6"/></symbol>
  <symbol id="i-chat" viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/></symbol>
  <symbol id="i-bell" viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></symbol>
  <symbol id="i-alert" viewBox="0 0 24 24"><path d="M12 3 2 21h20L12 3z"/><path d="M12 9v5M12 17h.01"/></symbol>
  <symbol id="i-eye" viewBox="0 0 24 24"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></symbol>
  <symbol id="i-external" viewBox="0 0 24 24"><path d="M14 3h7v7M21 3l-9 9"/><path d="M19 14v6H4V5h6"/></symbol>
  <symbol id="i-check" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></symbol>
  <symbol id="i-trash" viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15M10 11v6M14 11v6"/></symbol>
  <symbol id="i-inbox" viewBox="0 0 24 24"><path d="M4 4h16l2 11h-6l-2 3h-4l-2-3H2L4 4z"/><path d="M4 15V4"/></symbol>
  <symbol id="i-sliders" viewBox="0 0 24 24"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/></symbol>
  <symbol id="i-gauge" viewBox="0 0 24 24"><path d="M4 18a8 8 0 1 1 16 0"/><path d="M12 18l4-6"/></symbol>
  <symbol id="i-calendar" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></symbol>
  <symbol id="i-archive" viewBox="0 0 24 24"><path d="M3 7h18v13H3z"/><path d="M3 7l2-4h14l2 4"/><path d="M10 11h4"/></symbol>
  <symbol id="i-gear" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21h-4v-.2a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3v-4h.2a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.6V3h4v.2a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1z"/></symbol>
</svg>
<div id="titlebar"><img src="/icon.svg" alt=""><span>SoftDevry</span></div>
<div id="app">
  <button id="showGlobal" hidden title="Show projects"><img src="/icon.svg" alt="SoftDevry"><span>»</span></button>
  <aside id="global">
    <div class="brand"><img class="logo" src="/icon.svg" alt="SoftDevry"><strong>SoftDevry</strong><button class="collapse" id="collapseGlobal" title="Hide projects">«</button></div>
    <div class="nav-section">
      <div class="nav-head"><span>Projects</span><button id="newProject" title="New project">+</button></div>
      <div id="projects"></div>
    </div>
    <div class="nav-group">
      <div class="nav-head"><span>Factory</span></div>
      <button data-activity="explorer" title="Explorer: teams, workers and work"><svg class="ico"><use href="#i-files"></use></svg>Explorer</button>
      <button data-view="week" title="Your week: what was merged, how good it is, and what waits for you"><svg class="ico"><use href="#i-calendar"></use></svg>Week <span id="weekBadge" class="pill bad" hidden></span></button>
      <button data-view="dashboard"><svg class="ico"><use href="#i-dashboard"></use></svg>Dashboard</button>
      <button data-view="subscriptions" title="Subscriptions: each provider's limits, spend, alerts and budget"><svg class="ico"><use href="#i-gauge"></use></svg>Subscriptions</button>
      <button data-view="notifications"><svg class="ico"><use href="#i-bell"></use></svg>Notifications <span id="notifBadge" class="pill bad" hidden></span></button>
      <button data-view="meetings"><svg class="ico"><use href="#i-chat"></use></svg>Meetings <span id="meetingBadge" class="pill" hidden></span></button>
      <button data-view="config"><svg class="ico"><use href="#i-sliders"></use></svg>Configuration</button>
      <button data-view="archive"><svg class="ico"><use href="#i-archive"></use></svg>Archive</button>
    </div>
    <div class="nav-bottom">
      <button data-view="settings"><svg class="ico"><use href="#i-gear"></use></svg>Settings</button>
    </div>
  </aside>
  <div class="splitter" id="splitGlobal" title="Drag to resize"></div>

  <section id="hierarchy">
    <div class="hier-head">
      <div style="min-width:0;flex:1"><h1 id="projectTitle">Factory</h1><div class="owner" id="projectOwner">loading…</div></div>
      <select id="projectSwitch" title="Project"></select><button id="newProjectSide" class="icon-btn" title="New project">+</button>
    </div>
    <div class="health" id="projectHealth"></div>
    <div id="meetingsSide" class="side-list"></div>
    <div id="roster" class="roster"></div>
    <div class="section" data-section="pm">
      <div class="section-head"><span class="section-title" data-section-toggle="pm" title="Show or hide this space">Project Manager</span><div class="pm-controls">
        <div class="segmented" id="pmMode"><button data-pm-mode="normal">Normal</button><button data-pm-mode="auto">Full auto</button></div>
      </div></div>
      <div id="pmWorker"></div>
      <div class="filter-row" id="pmFilters">
        <input id="pmFilterQuery" type="search" placeholder="Search sessions" autocomplete="off">
        <span class="filter-count" id="pmFilterCount"></span>
        <button id="newPm" class="small">+ Session</button>
      </div>
      <details class="filters" id="pmMoreFilters"><summary>More filters</summary><div class="filter-row">
        <select id="pmFilterRepo" title="Repository"><option value="">all repos</option></select>
        <select id="pmFilterLive" title="Live state"><option value="all">all sessions</option><option value="live">live</option><option value="ended">ended</option></select>
      </div></details>
      <div id="pmSessions" class="list" style="margin-top:8px"></div>
    </div>
    <div class="vsplit" data-vsplit="pm" title="Drag to resize"></div>
    <div class="section" data-section="teams">
      <div class="section-head"><span class="section-title" data-section-toggle="teams" title="Show or hide this space">Teams</span><div class="actions"><span class="muted" id="issueCount"></span><button id="newIssue" title="Hand an issue to a contributor">+ Assign issue</button><button id="newTeam">+ Team</button></div></div>
      <div id="teams" class="list"></div>
    </div>
  </section>
  <div class="splitter" id="splitHierarchy" title="Drag to resize"></div>

  <main id="workspace">
    <div class="mobile-only mobile-bar"><button id="mobileGlobal" title="Every view, projects and settings">☰</button><button data-view="week">Week</button><button data-view="meetings">Meetings</button><button data-view="subscriptions">Limits</button><button id="mobileHierarchy">Teams</button></div>
    <div class="workspace-head" id="workspaceHead">
      <button id="backToWorker" class="back" hidden>←</button>
      <div class="min"><div class="title-line"><h2 id="workspaceTitle">Workspace</h2><a id="issueLink" class="link-chip" target="_blank" rel="noreferrer" title="Open this issue on GitHub" hidden>Issue ↗</a></div><div class="sub" id="workspaceSubtitle">Select an issue or session.</div><div class="head-pills"><a class="pill pr-pill" id="prBadge" target="_blank" rel="noreferrer" hidden></a></div></div>
      <div class="controls">
        <span class="pill" id="liveBadge">—</span>
        <button id="openStage" class="primary" hidden>Open stage</button>
        <button id="continueIssue" class="primary" hidden title="Clear a pause and let the issue continue">Continue</button>
        <button id="resumeRun" class="primary" hidden title="Continue the interrupted session from where it stopped">Resume run</button>
        <div class="toggle-wrap" id="issueToggleWrap" title="On: automatically continue/resume this issue's current stage. Off: let the current step finish and start no next stage."><label class="switch"><input id="issueToggle" type="checkbox" aria-label="Auto-follow this issue"><span></span></label><span class="toggle-caption">auto</span></div>
        <details class="menu more-menu"><summary title="More actions">More ⋮</summary><div class="menu-pop">
          <button id="followUpsButton" data-follow-ups="1" hidden title="Open the PR follow-ups checklist">Follow-ups</button>
          <button id="restartStage" hidden title="Discard the interrupted session and run the stage again">Restart stage</button>
          <button id="sessionSettings" data-settings="1" hidden>Issue settings</button>
          <button id="trackIssue" title="Track or untrack this issue">Untrack</button>
          <button id="forceStop" class="bad" data-issue-action="stop" title="Stop the running session now">Force stop</button>
        </div></details>
        <span id="actionStatus" class="muted" role="status" aria-live="polite"></span>
      </div>
    </div>
    <div id="sessionAlert" class="session-alert" hidden></div>
    <div class="pipeline" id="pipelineStrip"></div>
    <div class="sessions" id="sessionList"></div>
    <div class="vsplit" id="sessSplit" title="Drag to resize the session list"></div>
    <div id="workspaceBody">
      <div id="terminalPanel">
        <div class="term-head"><span id="terminalTitle">No session selected</span><span class="term-tools"><span id="terminalState" class="muted"></span><button id="termToggle" class="small" title="Show or hide the terminal">Hide terminal</button></span></div>
        <div class="term-tabs" id="termTabs" hidden></div>
        <div id="terminal"></div>
        <div id="logPane" hidden></div>
      </div>
      <div id="emptyView" hidden></div>
      <div id="workerView" hidden></div>
      <div id="dashboardView" hidden></div>
      <div id="notificationsView" hidden></div>
      <div id="configView" hidden></div>
      <div id="settingsView" hidden><div id="settingsApp"></div></div>
      <div id="meetingsView" hidden></div>
      <div id="weekView" hidden></div>
      <div id="subscriptionsView" hidden></div>
      <div id="archiveView" hidden>
        <h2 style="margin-top:0">Archive</h2>
        <p class="muted">Closed issues and ended manual sessions, kept for reference.</p>
        <div id="archiveStats" class="dash"></div>
        <div class="dash-filters"><label>Search <input id="archiveSearch" type="search" placeholder="issue, stage, worker…"></label><label>Show <select id="archiveKind"><option value="all">issues and sessions</option><option value="issue">closed issues</option><option value="session">sessions</option></select></label><label>Project <select id="archiveProject"><option value="">all projects</option></select></label><span id="archiveCount" class="muted"></span></div>
        <div class="table-wrap"><table><thead><tr><th>Issue / session</th><th>Kind</th><th>Worker</th><th>Stage</th><th>Project</th><th>State</th><th></th></tr></thead><tbody id="archive"></tbody></table></div>
      </div>
    </div>
  </main>
</div>

<div id="statusbar" role="status" aria-label="Machine status"></div>
<div id="toast" hidden role="status"></div>
<div id="problemBox" hidden role="alert"><span id="problem"></span><button type="button" id="problemClose" aria-label="Close message" title="Close">×</button></div>
<div id="auth" class="config-card" hidden>
  <h3>Console token required</h3>
  <p class="muted">Open the URL printed by <code>softdev console</code>, or paste its token here.</p>
  <input id="tokenInput" type="password" placeholder="console token">
  <button id="saveToken" class="primary">Use token</button>
</div>

<dialog id="transcript"><form method="dialog" class="dialog-head"><strong id="transcript-title">Transcript</strong><button>Close</button></form><pre id="transcript-body"></pre></dialog>
<dialog id="settingsDialog">
  <form method="dialog" class="dialog-head"><strong>Stage settings · <span id="settingsIssue"></span></strong><button>Close</button></form>
  <div class="dialog-body">
    <p class="muted">Settings apply to stages that have not started. A running stage keeps the provider, model and effort it started with.</p>
    <div class="table-wrap"><table><thead><tr><th>Stage</th><th>Provider</th><th>Model</th><th>Effort</th></tr></thead><tbody id="settingsRows"></tbody></table></div>
    <div class="actions"><button id="saveSettings" class="primary">Save stage settings</button><span id="settingsProblem" class="bad"></span></div>
  </div>
</dialog>
<dialog id="followUpsDialog">
  <form method="dialog" class="dialog-head"><strong>PR follow-ups · <span id="followUpsTitle"></span></strong><button>Close</button></form>
  <div class="dialog-body"><div id="followUpsBody"></div></div>
</dialog>
<dialog id="assignDialog">
  <form method="dialog" class="dialog-head"><strong>Assign to a worker</strong><button>Close</button></form>
  <div class="dialog-body form-grid">
    <p id="assignIssue" class="muted"></p>
    <label>Worker<select id="assignWorker"></select></label>
    <p id="assignNote" class="muted"></p>
    <p class="muted">The worker takes the issue as if it had picked it: its provider, models and limits apply, and interactive stages such as Prepare run without a terminal.</p>
    <div class="actions"><button id="assignButton" class="primary">Assign</button><span id="assignProblem" class="bad"></span></div>
  </div>
</dialog>
<dialog id="startIssueDialog">
  <form method="dialog" class="dialog-head"><strong>Start an issue</strong><button>Close</button></form>
  <div class="dialog-body">
    <p class="muted">Choose a configured repository and an open issue, and who runs it. A worker takes it as if it had picked it. Run it by hand to set the stages yourself; its interactive stages then open in detached tmux/Remote Control under <code>serve</code>.</p>
    <div class="form-row"><label>Repository<select id="startRepo"></select></label><label>Issue<select id="startIssue"></select></label></div>
    <label>Run by<select id="startWorker"></select></label>
    <p id="startWorkerNote" class="muted"></p>
    <div class="table-wrap" id="startStages"><table><thead><tr><th>Stage</th><th>Provider</th><th>Model</th><th>Effort</th></tr></thead><tbody id="startRows"></tbody></table></div>
    <div class="actions"><button id="startIssueButton" class="primary">Start issue</button><span id="startProblem" class="bad"></span></div>
  </div>
</dialog>
<dialog id="workerSettingsDialog">
  <form method="dialog" class="dialog-head"><strong>Worker settings · <span id="workerSettingsName"></span></strong><button>Close</button></form>
  <div class="dialog-body form-grid">
    <p class="muted">Saved settings apply on the next poll. Working hours only gate new issue selection; running sessions continue.</p>
    <div class="sx-tabs" id="workerTabs"><button type="button" data-wtab="models" class="on">Models</button><button type="button" data-wtab="scope">Scope</button><button type="button" data-wtab="schedule">Schedule &amp; limits</button></div>
    <div data-wpane="models">
      <div class="form-row"><label><span id="workerNameLabel">Name</span><input id="workerName" type="text" placeholder="lowercase-name"></label><label>Provider<select id="workerProfile"></select></label><label>Model<select id="workerModel"></select></label><label>Effort<select id="workerEffort"></select></label></div>
      <p class="muted" id="workerIdLine" hidden></p>
      <div class="section-head" style="margin-top:14px"><span>Slack persona</span></div>
      <p class="muted" style="margin:-4px 0 8px">Its display name is its name in Slack. People address it with @handle; other names also reach it. Empty handle: made from the display name.</p>
      <div class="form-row"><label>Handle<input id="workerPersonaHandle" type="text" placeholder="david"></label><label>Also answers to<input id="workerPersonaAliases" type="text" placeholder="dan, dani"></label><label>Icon<input id="workerPersonaIcon" type="text" placeholder=":technologist:"></label></div>
      <div class="section-head" style="margin-top:14px"><span>Planner</span></div>
      <p class="muted" style="margin:-4px 0 8px">The planner only chooses the next issue. It can use a cheaper provider/model than the stage sessions; leave a field on its default to inherit the worker setting.</p>
      <div class="form-row"><label>Planner provider<select id="workerPlannerProfile"></select></label><label>Planner model<select id="workerPlannerModel"></select></label><label>Planner effort<select id="workerPlannerEffort"></select></label></div>
    </div>
    <div data-wpane="scope" hidden>
      <div class="section-head"><span>Repositories</span></div>
      <div class="scope-repos" id="workerRepos"></div>
      <div id="workerRulesBlock">
      <div class="section-head" style="margin-top:16px"><span>Which issues can this worker pick?</span><button type="button" id="workerScopeAdd">+ Add rule</button></div>
      <p class="muted" style="margin:-4px 0 8px">Every rule must match. A rule matches when the issue has <strong>any</strong> of its values. Values are read from the repositories above.</p>
      <div id="workerScopeRules"></div>
      <div id="workerScopePreview" class="scope-preview"></div>
      </div>
    </div>
    <div data-wpane="schedule" hidden>
      <div class="form-row"><label>Poll seconds<input id="workerPoll" type="number" min="0.01" step="0.01"></label><label><span>Max active issues <span class="help" title="Working issues (running, ready, deferred). Issues waiting for you (waiting:*), interrupted, invalid and paused stay assigned but do not reserve a slot. Final human review does not count.">?</span></span><input id="workerMaxActive" type="number" min="1" step="1"></label><label><span>Max working <span class="help" title="How many assigned issues may have a live Claude session at once.">?</span></span><input id="workerMaxWorking" type="number" min="1" step="1"></label></div>
      <div id="workerHoursBlock">
      <div class="section-head" style="margin-top:16px"><span>Working hours</span></div>
      <label class="check"><input id="workerHoursEnabled" type="checkbox"> Only select new issues during working hours</label>
      <div class="form-row" style="margin-top:10px"><label>From<input id="workerFrom" type="time"></label><label>To<input id="workerTo" type="time"></label><label>Time zone<input id="workerTimezone" type="text" placeholder="Europe/London"></label></div>
      <div class="days" id="workerDays"></div>
      </div>
    </div>
    <div class="actions"><button id="saveWorkerSettings" class="primary">Save worker settings</button><button id="deleteWorker" class="bad" hidden>Delete worker</button><span id="workerSettingsProblem" class="bad"></span></div>
  </div>
</dialog>
<dialog id="pmDialog">
  <form method="dialog" class="dialog-head"><strong id="pmDialogTitle">New Project Manager session</strong><button>Close</button></form>
  <div class="dialog-body form-grid">
    <div class="form-row"><label>Name<input id="pmName" type="text" placeholder="PM · sprint planning"></label><label>Provider<select id="pmProfile"></select></label><label>Model<select id="pmModel"></select></label><label>Effort<select id="pmEffort"></select></label></div>
    <p class="muted" id="pmDialogNote">The session opens without a prompt. Pick the model for this session: a strong one for planning, a normal one for routine questions.</p>
    <div class="actions"><button id="startPm" class="primary">Start session</button><span id="pmProblem" class="bad"></span></div>
  </div>
</dialog>
<dialog id="textDialog">
  <form method="dialog" class="dialog-head"><strong id="textTitle">Name</strong><button>Cancel</button></form>
  <div class="dialog-body form-grid">
    <p id="textMessage" class="muted"></p>
    <input id="textValue" type="text" autocomplete="off" spellcheck="false">
    <div class="actions"><button id="textOk" class="primary">Add</button></div>
  </div>
</dialog>
<dialog id="confirmDialog">
  <form method="dialog" class="dialog-head"><strong id="confirmTitle">Confirm</strong><button>Cancel</button></form>
  <div class="dialog-body form-grid">
    <p id="confirmMessage" class="muted"></p>
    <div class="actions"><button id="confirmOk" class="primary">Continue</button></div>
  </div>
</dialog>
<dialog id="tryDialog">
  <form method="dialog" class="dialog-head"><strong id="tryTitle">Try a provider</strong><button id="tryClose">Close and end</button></form>
  <div class="dialog-body">
    <div id="trySetup" class="try-setup">
      <p class="muted" id="tryNote">A session of its own, in an empty folder: no project and no worker, so you can ask the provider anything first (can you read my Notion? my Figma?). Closing this window ends it.</p>
      <div class="form-row">
        <label>Model<select id="tryModel"></select></label>
        <label>Effort<select id="tryEffort"></select></label>
      </div>
      <p class="muted" id="tryModelNote"></p>
      <div class="actions"><button id="tryStart" class="primary">Start the try-out</button><span id="tryProblem" class="bad"></span></div>
    </div>
    <div id="tryTerminalWrap" hidden><div id="tryTerminal"></div></div>
  </div>
</dialog>
<dialog id="projectDialog">
  <form method="dialog" class="dialog-head"><strong>Project settings</strong><button>Close</button></form>
  <div class="dialog-body form-grid">
    <div class="form-row"><label>Name<input id="projectName" type="text" placeholder="Acme"></label><label>Stable id<input id="projectId" type="text" placeholder="acme"></label></div>
    <label>GitHub owner or organisation<input id="projectOwnerInput" type="text" placeholder="acme-org"></label>
    <label>Project Manager working directory<input id="projectRootPath" type="text" placeholder="Default: common parent of the project's local repositories"></label>
    <label>Repository catalog (one per line)<textarea id="projectRepos" placeholder="acme-org/api&#10;acme-org/widgets"></textarea></label>
    <div class="actions"><button id="saveProject" class="primary">Save project</button><button id="deleteProject" class="bad" hidden>Delete project</button><span id="projectProblem" class="bad"></span></div>
  </div>
</dialog>
<dialog id="teamDialog">
  <form method="dialog" class="dialog-head"><strong>Team</strong><button>Close</button></form>
  <div class="dialog-body form-grid">
    <label>Name<input id="teamName" type="text" placeholder="Core Development"></label>
    <label>Description<input id="teamDescription" type="text" placeholder="Backend work"></label>
    <div class="actions"><button id="saveTeam" class="primary">Save team</button><span id="teamProblem" class="bad"></span></div>
  </div>
</dialog>
<script src="/xterm.js"></script>
<script src="/addon-fit.js"></script>
<script>
const tokenKey = 'softdev-console-token';
const fromHash = new URLSearchParams(location.hash.slice(1)).get('token');
const fromQuery = new URLSearchParams(location.search).get('token');
const supplied = fromQuery || fromHash;
if (supplied) { localStorage.setItem(tokenKey, supplied); history.replaceState(null, '', location.pathname); }
let token = localStorage.getItem(tokenKey) || '';
const problem = document.getElementById('problem');
// The message sits above the status bar and stays until the person closes it.
const problemBox = document.getElementById('problemBox');
new MutationObserver(() => { problemBox.hidden = !problem.textContent; }).observe(problem, { childList: true, characterData: true, subtree: true });
document.getElementById('problemClose').addEventListener('click', () => { problem.textContent = ''; });
const auth = document.getElementById('auth');

let snapshot = { owner: null, workers: [], factory: { projects: [] }, issues: [], runs: [], events: [], pmSessions: [], usage: null, notifications: { items: [], unread: 0 }, pulls: {}, pullsAt: '', pullsErrors: [] };
let refreshError = '';
let pullsFetchedAt = 0;
let pullsInFlight = false;
const PULLS_INTERVAL_MS = 30000;
let selectedProjectId = localStorage.getItem('softdev-project') || '';
let selectedIssue = localStorage.getItem('softdev-issue') || '';
let collapsedSections = new Set();
try { collapsedSections = new Set(JSON.parse(localStorage.getItem('softdev-collapsed') || '[]')); } catch (error) {}
function applySections() {
  document.querySelectorAll('[data-section]').forEach((el) => el.classList.toggle('collapsed', collapsedSections.has(el.getAttribute('data-section'))));
}
document.addEventListener('click', (event) => {
  const title = event.target.closest && event.target.closest('[data-section-toggle]');
  if (!title) return;
  const key = title.getAttribute('data-section-toggle');
  if (collapsedSections.has(key)) collapsedSections.delete(key); else collapsedSections.add(key);
  try { localStorage.setItem('softdev-collapsed', JSON.stringify([...collapsedSections])); } catch (error) {}
  applySections();
});
window.addEventListener('DOMContentLoaded', applySections);
const staleSeen = new Map();
document.addEventListener('toggle', (event) => {
  const menu = event.target;
  if (!menu || !menu.classList || !menu.classList.contains('menu') || !menu.open) return;
  const pop = menu.querySelector('.menu-pop');
  const summary = menu.querySelector('summary');
  if (!pop || !summary) return;
  const rect = summary.getBoundingClientRect();
  pop.style.position = 'fixed';
  pop.style.left = 'auto';
  pop.style.right = Math.max(4, window.innerWidth - rect.right) + 'px';
  const height = pop.getBoundingClientRect().height;
  pop.style.top = (rect.bottom + 4 + height > window.innerHeight - 30 ? Math.max(4, rect.top - height - 4) : rect.bottom + 4) + 'px';
}, true);
(function setupSectionSplitters() {
  const apply = (key, height) => {
    const section = document.querySelector('[data-section="' + key + '"]');
    if (!section) return;
    section.style.flex = '0 1 ' + height + 'px';
    section.style.maxHeight = 'none';
  };
  window.addEventListener('DOMContentLoaded', () => {
    for (const key of ['pm']) {
      let saved = 0;
      try { saved = Number(localStorage.getItem('softdev-vsplit-' + key)) || 0; } catch (error) {}
      if (saved >= 44) apply(key, saved);
    }
    document.querySelectorAll('[data-vsplit]').forEach((handle) => {
      const key = handle.getAttribute('data-vsplit');
      let startY = 0;
      let startHeight = 0;
      let active = false;
      handle.addEventListener('pointerdown', (event) => {
        const section = document.querySelector('[data-section="' + key + '"]');
        if (!section) return;
        active = true;
        startY = event.clientY;
        startHeight = section.getBoundingClientRect().height;
        handle.classList.add('dragging');
        handle.setPointerCapture(event.pointerId);
        event.preventDefault();
      });
      handle.addEventListener('pointermove', (event) => {
        if (!active) return;
        const max = Math.max(120, $('hierarchy').getBoundingClientRect().height - 220);
        apply(key, Math.round(Math.min(max, Math.max(44, startHeight + event.clientY - startY))));
      });
      const end = () => {
        if (!active) return;
        active = false;
        handle.classList.remove('dragging');
        const section = document.querySelector('[data-section="' + key + '"]');
        try { localStorage.setItem('softdev-vsplit-' + key, String(Math.round(section.getBoundingClientRect().height))); } catch (error) {}
      };
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    });
  });
})();
document.addEventListener('click', (event) => {
  const inside = event.target.closest && event.target.closest('.menu');
  document.querySelectorAll('details.menu[open]').forEach((menu) => {
    if (menu !== inside || (event.target.closest('.menu-pop button'))) menu.open = false;
  });
});
(function setupTerminalControls() {
  const apply = () => {
    let hidden = false;
    try { hidden = localStorage.getItem('softdev-term-hidden') === '1'; } catch (error) {}
    $('workspace').classList.toggle('term-hidden', hidden);
    $('termToggle').textContent = hidden ? 'Show terminal' : 'Hide terminal';
    if (!hidden && fitAddon) requestAnimationFrame(() => { try { fitAddon.fit(); } catch (error) {} });
  };
  window.addEventListener('DOMContentLoaded', () => {
    apply();
    $('termToggle').addEventListener('click', () => {
      const hidden = !$('workspace').classList.contains('term-hidden');
      try { localStorage.setItem('softdev-term-hidden', hidden ? '1' : '0'); } catch (error) {}
      apply();
    });
    let saved = 0;
    try { saved = Number(localStorage.getItem('softdev-sessions-height')) || 0; } catch (error) {}
    const list = $('sessionList');
    if (saved >= 40) { list.style.maxHeight = saved + 'px'; list.style.height = saved + 'px'; }
    const handle = $('sessSplit');
    let active = false; let startY = 0; let startH = 0;
    handle.addEventListener('pointerdown', (event) => { active = true; startY = event.clientY; startH = list.getBoundingClientRect().height; handle.classList.add('dragging'); handle.setPointerCapture(event.pointerId); event.preventDefault(); });
    handle.addEventListener('pointermove', (event) => {
      if (!active) return;
      const max = Math.max(120, $('workspace').getBoundingClientRect().height - 260);
      const h = Math.round(Math.min(max, Math.max(40, startH + event.clientY - startY))) + 'px';
      list.style.maxHeight = h; list.style.height = h;
    });
    const end = () => {
      if (!active) return;
      active = false; handle.classList.remove('dragging');
      try { localStorage.setItem('softdev-sessions-height', String(Math.round(list.getBoundingClientRect().height))); } catch (error) {}
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  });
})();
document.addEventListener('change', (event) => {
  if (!event.target.matches || !event.target.matches('input[type="radio"][name$="McpMode"]')) return;
  const prefix = event.target.name.slice(0, -'McpMode'.length);
  const only = event.target.value === 'only';
  document.querySelectorAll('[data-' + prefix + '-mcp]').forEach((box) => { box.disabled = !only; });
  const list = document.getElementById(prefix + 'McpList');
  if (list) list.classList.toggle('off', !only);
});
let pmHistoryOpen = false;
let pmActiveOpen = true;
document.addEventListener('toggle', (event) => {
  const hist = event.target && event.target.getAttribute && event.target.getAttribute('data-hist');
  if (hist === 'past') pmHistoryOpen = event.target.open;
  if (hist === 'active') pmActiveOpen = event.target.open;
}, true);
let pmFilter = loadFilter('softdev-pm-filter', { query: '', repo: '', live: 'all' });
let issueFilter = loadFilter('softdev-issue-filter', { label: '', auto: 'all', tracked: 'all', repo: '' });
const expandedWorkers = new Set();
let currentView = 'workspace';
let pipeline = null;
let selectedRun = { issue: '', runId: '', title: '' };
let selectedWorker = '';
let workerPageData = null;
let workerPageLoading = false;
let workerTrailFilter = 'all';
let workerTab = 'overview';
let backToWorker = '';
let launchChoices = { mcp: [], plugins: [] };
let toastTimer = null;
/** A confirmation that goes away by itself; problems and refusals use the message box instead. */
function toast(text) {
  const box = $('toast');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 3500);
}
try { const storedWorkerTab = localStorage.getItem('softdev-worker-tab'); if (storedWorkerTab) workerTab = storedWorkerTab; } catch (error) {}
let workerDetailsOpen = new Set();
let notifTab = 'inbox';
let notifFilter = 'all';
let notifUnreadOnly = false;
let dashboardTab = 'overview';
let configScope = 'project';
/** On a narrow screen Configuration is two pages: the list of scopes, then the one opened. */
let configPhoneOpen = false;
/** Set just before a setView('config') that should open a page (a worker's Configure), not the list. */
let openConfigPage = false;
let collapsedTeams = new Set();
try { collapsedTeams = new Set(JSON.parse(localStorage.getItem('softdev-teams-collapsed') || '[]')); } catch (error) { collapsedTeams = new Set(); }
let configDirty = false;
let configNavOpen = new Set();
/** Projects the person collapsed by hand, including the active one (which is open by default). */
let configNavClosed = new Set();
let archiveQuery = '';
let archiveKind = 'all';
let archiveProject = '';
let archiveProjectKey = '';
let dashboardActor = '';
let xterm;
let fitAddon;
let terminalAbort;
let terminalObserver;
let terminalRunId = '';
let endedRunId = '';
let headlessTimer;
let headlessRunId = '';
let configLoaded = false;
let ghStatus = null;
let workerDefaults = null;
let notificationSettings = { version: 1, enabled: true };
/** The people above the project roles and the escalations channel (people.json), and their unanswered questions. */
let peopleSettings = { people: [] };
/** Lists a person opened or closed (ended sessions): kept so across the page's refreshes. */
const keptOpen = {};
document.addEventListener('toggle', (event) => {
  const target = event.target;
  if (target instanceof HTMLDetailsElement && target.dataset.keepOpen) keptOpen[target.dataset.keepOpen] = target.open;
}, true);
let escalationsWaiting = [];
let dashboardKey = '';
let dashboardHtml = '';
let dashboardDays = 14;
let dashboardRepo = '';
/** The delivery KPI shown in the history chart (Completion, cycle, failure rate...). */
let dashboardMetric = 'completed';
let metricsData = null;
let metricsError = '';
let metricsQuery = '';
let metricsAt = 0;
try {
  const storedDays = Number(localStorage.getItem('softdev-dash-days'));
  if (storedDays === 7 || storedDays === 14 || storedDays === 30 || storedDays === 90) dashboardDays = storedDays;
  dashboardRepo = localStorage.getItem('softdev-dash-repo') || '';
  const storedTab = localStorage.getItem('softdev-dash-tab');
  if (['overview', 'delivery', 'spend', 'activity'].includes(storedTab)) dashboardTab = storedTab;
  const storedMetric = localStorage.getItem('softdev-dash-metric');
  if (['completed', 'sessions', 'cycle', 'stage', 'failure', 'handed', 'queue', 'handoff'].includes(storedMetric)) dashboardMetric = storedMetric;
  const storedNotifTab = localStorage.getItem('softdev-notif-tab');
  if (storedNotifTab === 'inbox' || storedNotifTab === 'rules') notifTab = storedNotifTab;
} catch { /* storage can be unavailable */ }

async function loadMetrics(force) {
  const query = dashboardDays + '|' + dashboardRepo;
  if (!force && metricsData && metricsQuery === query && Date.now() - metricsAt < 30000) return;
  try {
    const data = await (await api('/api/metrics?days=' + dashboardDays + '&repo=' + encodeURIComponent(dashboardRepo))).json();
    metricsData = data;
    metricsError = '';
    metricsQuery = query;
    metricsAt = Date.now();
    dashboardKey = '';
    if (currentView === 'dashboard') renderDashboard();
  } catch (err) {
    metricsError = err.message;
    dashboardKey = '';
    if (currentView === 'dashboard') renderDashboard();
  }
}
let pmSettings = { auto: false, autoStart: false };
let pmPromptDefaults = { humanReview: { prompt: '', autoPrompt: '' }, needsHuman: { prompt: '', autoPrompt: '' } };

const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const when = (iso) => iso ? new Date(iso).toLocaleString() : '—';
/** A short date for cards that show many of them: "28 Nov, 10:00". */
const compactWhen = (iso) => { if (!iso) return '—'; const date = new Date(iso); return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); };
/** Below 1000px the side panels are overlays, so a page must offer its own list. Below 760px a page is one column. */
const phoneLayout = () => window.matchMedia('(max-width: 1000px)').matches;
const narrowLayout = () => window.matchMedia('(max-width: 760px)').matches;
const shortWhen = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
const tokenText = (value) => {
  const tokens = Number(value || 0);
  if (tokens >= 1000000) return (tokens / 1000000).toFixed(tokens >= 10000000 ? 0 : 1) + 'M';
  if (tokens >= 1000) return (tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1) + 'k';
  return String(tokens);
};
const usdText = (value) => '$' + Number(value || 0).toFixed(2);
const usageText = (row) => tokenText(row.totalTokens) + ' tokens · ' + usdText(row.costUsd) + ' · ' + row.runs + ' record' + (row.runs === 1 ? '' : 's');
const notifChecked = (key) => notificationSettings[key] === false ? '' : ' checked';
const toneFor = (status) => status === 'running' ? 'ok' : status === 'error' ? 'bad' : status === 'paused' ? 'warn' : 'muted';
const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const headers = Object.assign({}, options.headers || {}, { authorization: 'Bearer ' + token });
  const response = await fetch(path, Object.assign({}, options, { headers }));
  if (response.status === 401) throw new Error('Authentication failed. Reopen the console URL printed by softdev console.');
  if (!response.ok) {
    const text = await response.text();
    try {
      const parsed = JSON.parse(text);
      throw new Error(parsed.error || parsed.message || ('HTTP ' + response.status));
    } catch (err) {
      if (err instanceof SyntaxError) throw new Error(text || ('HTTP ' + response.status));
      throw err;
    }
  }
  return response;
}

async function openExternal(url) {
  try {
    const result = await (await api('/api/open-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    })).json();
    if (!result.ok) throw new Error(result.error || 'could not open the link');
  } catch (err) { problem.textContent = err.message; }
}

// Chrome runs this app, but GitHub/Notion links should open in the user's
// default browser (Firefox) with its existing logins. On a phone or tablet the link must open there, not on the
// computer that runs the app, so those devices get the link's normal behaviour.
const openLinksOnThisDevice = () => window.matchMedia('(pointer: coarse)').matches;
document.addEventListener('click', (event) => {
  const target = event.target;
  // Icon-only links put an <svg>/<use> in event.target; SVGElement is not an
  // HTMLElement, so checking HTMLElement silently skipped those links.
  if (!(target instanceof Element)) return;
  const link = target.closest('a[href^="http"]');
  if (!link) return;
  if (openLinksOnThisDevice()) return;
  event.preventDefault();
  event.stopPropagation();
  void openExternal(link.href);
}, true);

function projects() { return (snapshot.factory && snapshot.factory.projects) || []; }
function projectById(id) { return projects().find((project) => project.id === id); }
function activeProject() { return projectById(selectedProjectId) || projects()[0]; }

function workerProject(worker) {
  if (worker.projectId) {
    const byId = projectById(worker.projectId);
    if (byId) return byId;
  }
  return projects().find((project) => project.name === worker.project || project.owner === worker.project) || null;
}

function teamIdOf(worker) {
  return worker.teamId || (worker.role === 'advisor' ? 'advisory' : worker.role === 'pm' ? 'management' : 'development');
}

function workersOf(project) {
  if (!project) return snapshot.workers;
  return snapshot.workers.filter((worker) => {
    const place = workerProject(worker);
    return place ? place.id === project.id : worker.project === project.name || worker.project === project.owner;
  });
}

function loadFilter(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? Object.assign({}, fallback, JSON.parse(raw)) : Object.assign({}, fallback);
  } catch {
    return Object.assign({}, fallback);
  }
}

function saveFilter(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode or storage disabled */ }
}

function pmIdentity(run) {
  const name = (run && run.issue) || '';
  const match = /^PM\\s*[·-]\\s*([^#\\s·]+)#(\\d+)/.exec(name);
  return { name, repo: match ? match[1] : '', ref: match ? match[1] + '#' + match[2] : '' };
}

function repoShortName(repo) {
  const text = String(repo || '');
  return text.indexOf('/') >= 0 ? text.slice(text.lastIndexOf('/') + 1) : text;
}

function repoNameOfIssue(key) {
  const parts = issueParts(key);
  return parts ? parts.repo : '';
}

function fillFilterSelect(selectId, values, selected, allLabel) {
  const select = $(selectId);
  if (!select) return selected;
  const signature = values.join('\u0000');
  if (select.dataset.signature !== signature) {
    select.innerHTML = '<option value="">' + esc(allLabel) + '</option>'
      + values.map((value) => '<option value="' + esc(value) + '">' + esc(value) + '</option>').join('');
    select.dataset.signature = signature;
  }
  const wanted = String(selected == null ? '' : selected);
  const next = values.indexOf(wanted) >= 0 ? wanted : '';
  if (select.value !== next) select.value = next;
  return next;
}

function syncFilterInputs() {
  if (['all', 'live', 'ended'].indexOf(pmFilter.live) < 0) pmFilter.live = 'all';
  if (['all', 'on', 'off'].indexOf(issueFilter.auto) < 0) issueFilter.auto = 'all';
  if (['all', 'tracked', 'untracked'].indexOf(issueFilter.tracked) < 0) issueFilter.tracked = 'all';
  if ($('pmFilterQuery')) $('pmFilterQuery').value = pmFilter.query || '';
  if ($('pmFilterLive')) $('pmFilterLive').value = pmFilter.live;
  if ($('issueFilterAuto')) $('issueFilterAuto').value = issueFilter.auto;
  if ($('issueFilterTracked')) $('issueFilterTracked').value = issueFilter.tracked;
}

function issueParts(key) {
  const match = /^([^/]+)\\/([^#]+)#(\\d+)$/.exec(key || '');
  return match ? { owner: match[1], repo: match[2], number: Number(match[3]) } : null;
}

function issueUrl(key) {
  const parts = issueParts(key);
  return parts ? 'https://github.com/' + parts.owner + '/' + parts.repo + '/issues/' + parts.number : '';
}

function pullViewFor(key) {
  return (snapshot.pulls && snapshot.pulls[key]) || null;
}

function primaryPull(view) {
  return view ? (view.primary || (view.pullRequests && view.pullRequests[0]) || null) : null;
}

function pullTone(tone) {
  return tone === 'muted' ? '' : tone || '';
}

function followUpsText(pull) {
  const follow = pull && pull.followUps;
  if (!follow) return '';
  if (!follow.present) return pull.state === 'OPEN' ? 'Follow-ups missing' : '';
  if (follow.unticked > 0) return 'Follow-ups ' + follow.unticked + ' open';
  if (follow.ticked > 0) return 'Follow-ups done';
  return 'Follow-ups none';
}

function cleanFollowText(text) {
  return String(text || '').replace(/\\[([^\\]]+)\\]\\((?:https?:\\/\\/)[^)]+\\)/g, '$1');
}

function followUpsHtml(view) {
  if (!view || !view.pullRequests || !view.pullRequests.length) return '<p class="muted">No linked pull request.</p>';
  return view.pullRequests.map((pull) => {
    const details = [];
    details.push('Checks: ' + pull.checks.label);
    if (pull.reviewDecision) details.push('Review: ' + pull.reviewDecision.toLowerCase().replace(/_/g, ' '));
    if (pull.baseRefName) details.push('Base: ' + pull.baseRefName);
    if (pull.headRefName) details.push('Head: ' + pull.headRefName);
    if (pull.mergedAt) details.push('Merged: ' + when(pull.mergedAt));
    else if (pull.updatedAt) details.push('Updated: ' + when(pull.updatedAt));
    let checklist = '';
    if (!pull.followUps.present) {
      checklist = pull.state === 'OPEN'
        ? '<p class="warn">The PR body has no <code>## Follow-ups</code> section. The repository gate treats this as blocking.</p>'
        : '<p class="muted">No <code>## Follow-ups</code> section was recorded.</p>';
    } else if (!pull.followUps.items.length) {
      checklist = '<p class="muted">The PR body says <strong>None.</strong></p>';
    } else {
      checklist = '<div class="follow-list">' + pull.followUps.items.map((item) =>
        '<div class="follow-item ' + (item.checked ? 'done' : 'open') + '">'
        + '<span class="pill ' + (item.checked ? 'ok' : 'warn') + '">' + (item.checked ? 'done' : 'open') + '</span>'
        + '<p>' + esc(cleanFollowText(item.text)) + '</p></div>'
      ).join('') + '</div>'
        + (pull.followUps.truncated ? '<p class="muted">Showing the first 50 items.</p>' : '');
    }
    return '<div class="follow-pr"><div class="head"><strong>PR #' + pull.number + '</strong> '
      + '<span class="pill ' + pullTone(pull.readiness.tone) + '">' + esc(pull.readiness.label) + '</span>'
      + '<a class="pr-open-link" href="' + esc(pull.url) + '" target="_blank" rel="noreferrer">open in browser ↗</a></div>'
      + '<div class="kv">' + esc(details.join(' · ')) + '</div>' + checklist + '</div>';
  }).join('');
}

function renderWorkspacePulls(info) {
  const view = info ? pullViewFor(info.issue) : null;
  const pull = primaryPull(view);
  const badge = $('prBadge');
  const button = $('followUpsButton');
  const followText = pull ? followUpsText(pull) : '';
  badge.hidden = !pull;
  button.hidden = !pull || !followText;
  if (!pull) {
    badge.textContent = '';
    badge.className = 'pill';
    badge.removeAttribute('href');
    button.textContent = 'Follow-ups';
    button.classList.remove('bad');
    return;
  }
  badge.textContent = 'PR #' + pull.number + ' · ' + pull.readiness.label
    + (view.multiple ? ' +' + (view.pullRequests.length - 1) : '');
  badge.className = 'pill ' + pullTone(pull.readiness.tone);
  badge.title = 'Open PR #' + pull.number + ' on GitHub · ' + pull.readiness.detail;
  badge.href = pull.url;
  button.textContent = followUpsText(pull);
  button.title = pull.followUps.present ? 'Open the PR follow-ups checklist' : 'The PR body has no Follow-ups section';
  button.classList.toggle('bad', pull.followUps.unticked > 0 || !pull.followUps.present);
}

function openFollowUpsDialog() {
  const view = selectedIssue ? pullViewFor(selectedIssue) : null;
  if (!view) return;
  $('followUpsTitle').textContent = selectedIssue + (view.multiple ? ' · ' + view.pullRequests.length + ' PRs' : '');
  $('followUpsBody').innerHTML = followUpsHtml(view);
  $('followUpsDialog').showModal();
}

async function refreshPulls(force) {
  if (pullsInFlight) return;
  if (!force && Date.now() - pullsFetchedAt < PULLS_INTERVAL_MS) return;
  pullsInFlight = true;
  pullsFetchedAt = Date.now();
  try {
    const response = await api('/api/pulls');
    const data = await response.json();
    if (response.ok && data && data.issues) {
      snapshot.pulls = data.issues || {};
      snapshot.pullsAt = data.at || new Date().toISOString();
      snapshot.pullsErrors = (data.repos || []).filter((repo) => repo.error);
      renderHierarchy();
      renderWorkspace();
      renderDashboard();
    }
  } catch {
    // Keep the previous PR data; the next refresh retries.
  } finally {
    pullsInFlight = false;
  }
}

function issueInProject(key, project) {
  const parts = issueParts(key);
  if (!parts) return false;
  if (project.owner && parts.owner.toLowerCase() === project.owner.toLowerCase()) return true;
  return (project.repos || []).some((repo) => {
    const cut = repo.indexOf('/');
    const owner = cut >= 0 ? repo.slice(0, cut) : '';
    const name = cut >= 0 ? repo.slice(cut + 1) : repo;
    return name.toLowerCase() === parts.repo.toLowerCase() && (!owner || owner.toLowerCase() === parts.owner.toLowerCase());
  });
}

function issuesOf(project) {
  if (!project) return snapshot.issues;
  return snapshot.issues.filter((issue) => issueInProject(issue.issue, project));
}

function runsFor(key) {
  return snapshot.runs.filter((run) => run.issue === key);
}

function pmRunsFor(key) {
  const parts = issueParts(key);
  if (!parts) return [];
  const short = parts.repo + '#' + parts.number;
  return snapshot.runs.filter((run) => run.kind === 'generic' && pmIdentity(run).ref === short);
}

/** Stage words as people say them: "human-review" is the team's review. */
function plainStage(text) {
  return String(text).replace(/human-review/g, 'review');
}

function pmShortName(run) {
  return String(run.issue || '').replace(/^PM\\s*[·-]\\s*[^#\\s·]+#\\d+\\s*(·\\s*)?/, '') || 'session';
}

function liveRunsFor(key) {
  return runsFor(key).filter((run) => run.live);
}

function runById(runId) {
  return snapshot.runs.find((run) => run.runId === runId);
}

function pmSessionsFor(project) {
  if (!project) return snapshot.pmSessions || [];
  return (snapshot.pmSessions || []).filter((run) => !run.team && (run.project === project.id || run.issue.indexOf('PM ·') === 0));
}

function teamSessionsFor(project, teamId) {
  return (snapshot.pmSessions || []).filter((run) => run.team === teamId && (!project || run.project === project.id));
}

function pmGroupsFor(project) {
  const groups = new Map();
  for (const run of pmSessionsFor(project)) {
    const name = run.issue.replace(/ \\(resumed\\)$/, '');
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(run);
  }
  return [...groups.entries()].map(([name, runs]) => {
    const sorted = runs.slice().sort((a, b) => {
      if (a.live !== b.live) return a.live ? -1 : 1;
      return Date.parse(b.startedAt) - Date.parse(a.startedAt);
    });
    return { name, runs, latest: sorted[0] };
  }).sort((a, b) => {
    // A live session must never be pushed out of view by newer completed groups.
    const aLive = a.latest.live === true;
    const bLive = b.latest.live === true;
    if (aLive !== bLive) return aLive ? -1 : 1;
    return Date.parse(b.latest.startedAt) - Date.parse(a.latest.startedAt);
  });
}

function pipelineStageForLabels(info) {
  if (!pipeline || !pipeline.stages || !info || info.issue !== selectedIssue) return null;
  const labels = info.labels || [];
  return pipeline.stages.find((stage) => stage.label && labels.indexOf(stage.label) >= 0) || null;
}

const isWaitingLabel = (label) => label === 'waiting' || label.indexOf('waiting:') === 0 || label.indexOf('needs-human') >= 0;
const isDoneLabel = (label) => label === 'ready-for-review' || label === 'ready-for-human-review';
const isStageLabel = (label) => label.indexOf('stage:') === 0 || label.indexOf('agent:ready-to-') === 0;

/** The status GitHub's own state and labels imply; local runs are not authoritative for an untracked issue. */
function githubStatus(info) {
  if (!info || info.tracked !== false) return '';
  const labels = info.labels || [];
  if (info.state === 'CLOSED') return 'closed';
  if (labels.some(isDoneLabel)) return 'human-review';
  if (labels.some(isWaitingLabel)) return 'blocked';
  const stage = pipelineStageForLabels(info);
  if (stage) return stage.interactive ? 'awaiting-you' : 'ready';
  return 'elsewhere';
}

function handoffDetail(handoff) {
  if (!handoff || !handoff.at) return '';
  const since = Date.parse(handoff.at);
  if (!Number.isFinite(since)) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - since) / 60000));
  const elapsed = minutes < 1 ? 'under a minute' : minutes === 1 ? '1 min' : minutes + ' min';
  return 'handed off to ' + (handoff.to || 'the next stage') + ' · session finishing for ' + elapsed;
}

/** The worker an issue was handed to that has not picked it up yet. */
function pendingAssignment(key) {
  return (snapshot.workers || []).find((worker) => (worker.requested || []).some((ref) => ref.owner + '/' + ref.repo + '#' + ref.number === key)) || null;
}

function issueMeta(info) {
  const key = info ? info.issue : '';
  const runs = runsFor(key);
  const latest = runs[0];
  const effective = info && info.effective;
  const labels = (info && info.labels) || [];
  const untracked = Boolean(info && info.tracked === false);
  const status = untracked ? githubStatus(info) : effective ? effective.status : '';
  const live = runs.filter((run) => run.live).length;
  const closed = status === 'closed' || Boolean(info && info.state === 'CLOSED');
  const humanReview = status === 'human-review' || labels.some(isDoneLabel);
  const ready = status === 'ready' || labels.some(isStageLabel);
  const needsHuman = !humanReview && (labels.some(isWaitingLabel) || Boolean(effective && effective.waitingLabel));
  const working = live > 0;
  let state;
  let pending = false;
  let tone = 'muted';
  let detail = effective ? (effective.reason || effective.message || effective.warning || '') : '';
  if (closed) { state = 'closed'; tone = 'muted'; detail = ''; }
  else if (working) {
    if (effective && effective.handoff) {
      state = 'handed off';
      detail = handoffDetail(effective.handoff);
    } else {
      state = 'live';
    }
    tone = 'ok';
    if (effective && effective.paused) detail = detail || 'pausing after this step';
  }
  else if (pendingAssignment(key)) {
    const holder = pendingAssignment(key);
    state = 'assigned';
    tone = 'warn';
    pending = true;
    const holderState = holder.status === 'running' ? '' : ' (' + (holder.status === 'paused' ? 'paused: turn it on' : holder.status || 'stopped') + ')';
    detail = 'assigned to ' + (holder.displayName || holder.name) + '; waiting for the worker to pick it up' + holderState;
  }
  else if (status === 'continuing') {
    state = detail || 'continuing on fallback';
    tone = 'warn';
    detail = 'waiting for a free session';
  }
  else if (humanReview) { state = 'ready for review'; tone = 'review'; }
  else if (needsHuman || status === 'blocked' || status === 'interrupted' || status === 'invalid') {
    state = status === 'interrupted' ? 'interrupted' : status === 'invalid' ? 'invalid' : ((effective && effective.waitingLabel) || 'waiting');
    tone = 'bad';
    if (status === 'interrupted' && !labels.some(isStageLabel)) {
      detail = (detail ? detail + ' · ' : '') + 'no stage label: set the next stage label to choose the next step';
    }
  }
  else if (status === 'paused') {
    state = 'paused';
    tone = 'warn';
    if (!detail) {
      const deps = (effective && effective.dependencies) || [];
      const blockers = deps.filter((dep) => !dep.resolved).map((dep) => dep.ref);
      detail = 'paused by you' + (blockers.length ? ' · blocked by ' + blockers.join(', ') : deps.length ? ' · blockers resolved' : '');
    }
  }
  else if (status === 'dependency') {
    state = 'blocked by deps';
    tone = 'warn';
    detail = detail || ((effective && effective.blockers && effective.blockers.length) ? 'blocked by ' + effective.blockers.join(', ') : 'waiting for a native GitHub blocker');
  }
  else if (status === 'queued') {
    state = 'queued';
    tone = 'warn';
    detail = detail || 'waiting for a free worker session; it starts automatically when one ends';
  }
  else if (status === 'deferred') { state = 'deferred'; tone = 'warn'; detail = detail || 'waiting for a free WIP column'; }
  else if (status === 'awaiting-you') {
    state = untracked ? 'needs you · not tracked' : 'needs you';
    tone = 'review';
    const stageName = (effective && effective.stage) || (info && info.lastStage) || '';
    detail = detail || (stageName ? 'interactive stage; press Open ' + stageName : 'interactive stage; press Open stage');
  }
  else if (ready) {
    state = untracked ? 'ready · not tracked' : 'ready';
    tone = untracked ? 'warn' : 'ok';
    if (state === 'ready · not tracked') detail = detail || 'finished earlier; press Resume / Continue to re-track';
  }
  else if (untracked) {
    state = 'not tracked';
    tone = 'muted';
    detail = detail || 'state follows GitHub';
  }
  else if (latest && latest.kind === 'interactive' && latest.endedAt && !latest.outcome) {
    state = 'interrupted';
    tone = 'bad';
    detail = detail || 'the interactive session ended without a handoff; resume it';
  }
  else if (latest && latest.stale) {
    // A session ends a moment before the owner records the handoff and starts the next stage; only report a problem when it lasts.
    const seen = staleSeen.get(latest.runId) || Date.now();
    staleSeen.set(latest.runId, seen);
    if (Date.now() - seen < 45000) { state = 'moving to next step'; tone = 'muted'; }
    else { state = 'session ended · owner stopped'; tone = 'bad'; }
  }
  else if (!latest) { state = status || 'tracked'; tone = 'muted'; }
  else { state = latest.outcome === 'needs-human' ? 'waiting' : latest.outcome === 'handed-off' ? 'handed on' : (latest.outcome || status || (latest.endedAt ? 'ended' : 'unknown')); tone = latest.outcome === 'handed-off' ? 'ok' : latest.outcome === 'declined' ? 'warn' : 'muted'; }
  const labelStage = pipelineStageForLabels(info);
  return {
    key,
    state,
    tone,
    detail,
    stage: (effective && effective.stage) || (info && info.lastStage) || (labelStage && labelStage.stage) || (!untracked && latest && latest.stage) || '',
    latest,
    live,
    working,
    status,
    humanReview,
    needsHuman,
    closed,
    pending,
  };
}

function projectForIssue(key) {
  return projects().find((project) => issueInProject(key, project)) || activeProject();
}

function workerOfIssue(key) {
  return snapshot.workers.find((worker) => (worker.active || []).concat(worker.reviewing || []).some((issue) => issue.owner + '/' + issue.repo + '#' + issue.number === key));
}

function renderProjects() {
  const container = $('projects');
  const list = projects();
  if (!list.length) {
    container.innerHTML = '<div class="muted" style="padding:6px 8px;font-size:12px">No projects yet. Create one to group repositories, teams and workers.</div>';
    return;
  }
  container.innerHTML = list.map((project) => {
    const live = snapshot.runs.filter((run) => run.live && issueInProject(run.issue, project)).length;
    const workers = workersOf(project);
    const active = project.id === selectedProjectId && !document.body.classList.contains('global-view');
    const needs = issuesOf(project).filter((info) => info.state !== 'CLOSED' && issueGroup(info) === 'needs').length;
    const sub = workers.length + ' worker' + (workers.length === 1 ? '' : 's') + (live ? ' · ' + live + ' live' : '');
    return '<div class="project-row' + (active ? ' active' : '') + '"><button class="project-btn' + (active ? ' active' : '') + '" data-project-select="' + esc(project.id) + '">'
      + '<span class="dot' + (live ? ' live' : '') + '"></span>'
      + '<span class="name">' + esc(project.name) + '<small>' + esc(sub) + '</small></span>'
      + (needs ? '<span class="need-badge" title="' + needs + ' need you">' + needs + '</span>' : '')
      + '</button><details class="menu"><summary title="Project menu">⋮</summary><div class="menu-pop">'
      + '<button data-project-settings="' + esc(project.id) + '">Project settings</button>'
      + '<button data-project-delete="' + esc(project.id) + '" class="bad">Remove project</button>'
      + '</div></details></div>';
  }).join('');
}

function flowFor(key) {
  const runs = runsFor(key).slice().sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const stages = [];
  for (const run of runs) {
    if (run.stage && stages.indexOf(run.stage) < 0) stages.push(run.stage);
  }
  if (!stages.length) return '';
  return stages.map((stage) => {
    const stageRuns = runs.filter((run) => run.stage === stage);
    if (stageRuns.some((run) => run.live)) return stage + ' ●';
    if (stageRuns.some((run) => run.outcome === 'handed-off')) return stage + ' ✓';
    return stage + ' ·';
  }).join(' → ');
}

function issueOn(info) {
  const effective = info && info.effective;
  return Boolean(info && info.tracked !== false && !(effective && (effective.paused || effective.status === 'paused')));
}

/** The status pill; a waiting item says who it waits on ("waiting on you" stands out), from its latest comment. */
function waitingPill(info, meta) {
  const who = (snapshot.waitingOn || {})[info.issue];
  if (!meta.needsHuman) return '<span class="pill ' + meta.tone + '">' + esc(meta.state) + '</span>';
  // Whatever the waiting label is called, the card says "waiting".
  if (!who) return '<span class="pill ' + meta.tone + '" title="Its latest comment does not say who it waits on">waiting</span>';
  const you = who.indexOf('you') === 0;
  return '<span class="pill ' + (you ? 'bad' : 'warn') + '" title="Waiting on ' + esc(who) + ', as its latest comment says">' + (you ? 'waiting on you' : 'waiting on ' + esc(shortRole(who))) + '</span>';
}

function shortRole(role) {
  const lower = role.toLowerCase();
  if (lower.indexOf('team manager') >= 0) return 'TM';
  if (lower.indexOf('project manager') >= 0) return 'PM';
  return role.length > 18 ? role.slice(0, 17) + '…' : role;
}

function issueCard(info) {
  const meta = issueMeta(info);
  const parts = issueParts(info.issue);
  const selected = info.issue === selectedIssue ? ' selected' : '';
  const flow = '';
  const pullView = pullViewFor(info.issue);
  const pull = primaryPull(pullView);
  const followText = pull ? followUpsText(pull) : '';
  const pullLine = pull
    ? '<div class="pr-meta"><span class="pill ' + pullTone(pull.readiness.tone) + '" title="' + esc(pull.readiness.detail) + '">PR #' + pull.number + ' ' + esc(pull.readiness.shortLabel) + (pullView.multiple ? ' +' + (pullView.pullRequests.length - 1) : '') + '</span>'
      + (followText ? '<span class="' + (pull.followUps.tone === 'warn' ? 'warn' : pull.followUps.tone === 'ok' ? 'ok' : 'muted') + '">' + esc(followText) + '</span>' : '')
      + '<a class="pr-open-link" href="' + esc(pull.url) + '" target="_blank" rel="noreferrer" title="Open PR #' + pull.number + ' on GitHub">open ↗</a></div>'
    : '';
  return '<div class="issue-card' + selected + (meta.working ? ' live' : '') + '" data-issue-select="' + esc(info.issue) + '">'
    + '<div class="row"><span class="title">' + (parts ? '#' + parts.number + ' ' : '') + esc(info.title || info.issue) + '</span>'
    + '<span class="actions">' + (info.type ? '<span class="pill">' + esc(info.type) + '</span>' : '') + waitingPill(info, meta) + '<span class="toggle-caption" title="On: automatically continue/resume the current stage. Off: let the current step finish and start no next stage.">auto</span><label class="switch issue-switch" title="' + (meta.closed ? 'This issue is closed: nothing left to follow.' : meta.humanReview ? 'This issue is in human review: a person decides what happens next.' : 'On: automatically continue/resume this issue. Off: let the current step finish and start no next stage.') + '"><input type="checkbox" data-issue-toggle="' + esc(info.issue) + '" aria-label="Auto-follow ' + esc(info.issue) + '"' + (issueOn(info) ? ' checked' : '') + (meta.closed || meta.humanReview ? ' disabled' : '') + '><span></span></label></span></div>'
    + '<div class="meta">' + esc(parts ? parts.owner + '/' + parts.repo : info.issue) + (meta.stage ? ' · ' + esc(meta.stage) : '') + '</div>'
    + pullLine
    + (flow ? '<div class="flow">' + esc(flow) + '</div>' : '')
    + (meta.detail ? '<div class="meta" title="' + esc(meta.detail) + '">' + esc(meta.detail.length > 80 ? meta.detail.slice(0, 77) + '…' : meta.detail) + '</div>' : '')
    + '</div>';
}

function workerActiveEntries(worker) {
  return (worker.active || []).map((issue) => {
    const key = issue.owner + '/' + issue.repo + '#' + issue.number;
    const info = snapshot.issues.find((entry) => entry.issue === key);
    return { key, info, meta: info ? issueMeta(info) : null, ref: issue };
  });
}

function shortIssueKey(key) {
  const parts = issueParts(key);
  return parts ? parts.repo + '#' + parts.number : key;
}

function renderHierarchy() {
  const project = activeProject();
  if (!project) {
    $('projectTitle').textContent = 'Factory';
    $('projectOwner').textContent = 'No project yet — create one to begin.';
    $('pmSessions').innerHTML = '<div class="muted">No project selected.</div>';
    const all = snapshot.issues.filter((issue) => issue.state !== 'CLOSED');
    $('teams').innerHTML = all.length ? all.map(issueCard).join('') : '<div class="muted">Create a project first.</div>';
    $('issueCount').textContent = all.length ? all.length + ' active' : '';
    if ($('pmFilterCount')) $('pmFilterCount').textContent = '';
    return;
  }
  $('projectTitle').textContent = project.name;
  $('projectSwitch').innerHTML = projects().map((entry) => '<option value="' + esc(entry.id) + '"' + (entry.id === project.id ? ' selected' : '') + '>' + esc(entry.name) + '</option>').join('');
  $('projectSwitch').hidden = projects().length < 2;
  const pmWorker = workersOf(project).find((worker) => worker.role === 'pm');
  $('pmWorker').innerHTML = pmWorker ? '<div class="team-manager">' + workerHead(pmWorker, 'Project Manager') + '<div class="worker-status"><span class="wdot ' + (pmWorker.status === 'running' && pmWorker.driver !== 'person' ? 'on' : 'warn') + '"></span><span>' + esc(workerStateText(pmWorker)) + '</span></div></div>' : '';
  $('pmMode').hidden = Boolean(pmWorker);
  // An AI-driven Project Manager works on its own (write to it in Slack); a person holding the role starts sessions.
  $('newPm').hidden = Boolean(pmWorker) && pmWorker.driver !== 'person' && pmWorker.role !== 'pm';
  $('projectOwner').textContent = project.owner + ' · ' + (project.repos.length || 0) + ' repos · ' + workersOf(project).length + ' workers';
  const allPmGroups = pmGroupsFor(project);
  const pmRepoValues = new Set((project.repos || []).map(repoShortName));
  for (const group of allPmGroups) {
    for (const run of group.runs) {
      const identity = pmIdentity(run);
      if (identity.repo) pmRepoValues.add(identity.repo);
    }
  }
  const pmRepo = fillFilterSelect('pmFilterRepo', [...pmRepoValues].sort(), pmFilter.repo, 'all repos');
  if (pmRepo !== pmFilter.repo) { pmFilter.repo = pmRepo; saveFilter('softdev-pm-filter', pmFilter); }
  syncFilterInputs();
  const pmQuery = String(pmFilter.query || '').trim().toLowerCase();
  const pmGroups = allPmGroups.filter((group) => {
    const anyLive = group.runs.some((run) => run.live);
    if (pmFilter.live === 'live' && !anyLive) return false;
    if (pmFilter.live === 'ended' && anyLive) return false;
    if (pmFilter.repo && !group.runs.some((run) => pmIdentity(run).repo === pmFilter.repo)) return false;
    if (pmQuery && !group.runs.some((run) => {
      const identity = pmIdentity(run);
      return identity.name.toLowerCase().includes(pmQuery) || identity.ref.toLowerCase().includes(pmQuery);
    })) return false;
    return true;
  });
  if ($('pmFilterCount')) {
    $('pmFilterCount').textContent = allPmGroups.length
      ? (pmGroups.length === allPmGroups.length
        ? allPmGroups.length + ' session' + (allPmGroups.length === 1 ? '' : 's')
        : pmGroups.length + ' of ' + allPmGroups.length)
      : '';
  }
  const pmCard = (group) => {
    const run = group.latest;
    const ids = group.runs.map((entry) => entry.runId).join(',');
    const stateText = run.outcome === 'completed' ? 'Completed ' + when(run.endedAt) : run.live ? 'Live now' : 'Ended ' + when(run.endedAt);
    const completed = run.outcome === 'completed' ? ' completed' : '';
    return '<div class="pm-session' + (run.live ? ' live' : '') + completed + '" data-run-select="' + esc(run.runId) + '">'
      + '<div class="name" data-pm-rename="' + esc(ids) + '" title="Click to rename">' + esc(group.name) + '</div>'
      + '<div class="meta">' + esc(stateText) + ' · ' + esc(runModelLabel(run))
      + ' · ' + (run.permissionMode === 'bypassPermissions' ? 'Full auto' : 'Normal') + '</div>'
      + '<details class="menu"><summary>⋮</summary><div class="menu-pop">'
      + (run.live ? '<button data-pm-reconnect="' + esc(run.runId) + '">Reconnect MCPs</button>' : '')
      + (run.live || run.outcome === 'completed' ? '' : '<button data-pm-resume="' + esc(run.runId) + '">Resume session</button>')
      + (run.outcome === 'completed' ? '' : '<button data-pm-complete="' + esc(ids) + '">Mark completed</button>')
      + '<button data-pm-delete="' + esc(ids) + '" class="bad">Delete session</button>'
      + '</div></details></div>';
  };
  const pmLive = pmGroups.filter((group) => group.runs.some((run) => run.live));
  const pmPast = pmGroups.filter((group) => !group.runs.some((run) => run.live));
  const historyOpen = pmHistoryOpen || Boolean(pmQuery) || pmFilter.live === 'ended';
  $('pmSessions').innerHTML = pmGroups.length
    ? (pmLive.length ? '<details class="history" data-hist="active"' + (pmActiveOpen ? ' open' : '') + '><summary>Active · ' + pmLive.length + ' live</summary><div class="list">' + pmLive.map(pmCard).join('') + '</div></details>' : '')
      + (pmPast.length ? '<details class="history" data-hist="past"' + (historyOpen ? ' open' : '') + '><summary>History · ' + pmPast.length + ' ended</summary><div class="list">' + pmPast.map(pmCard).join('') + '</div></details>' : '')
    : '<div class="muted" style="font-size:12px">' + (allPmGroups.length ? 'No sessions match these filters.' : 'No Project Manager sessions yet.') + '</div>';

  const teams = project.teams && project.teams.length ? project.teams : [];
  const workers = workersOf(project);
  const allWork = issuesOf(project).filter((issue) => issue.state !== 'CLOSED');
  const onWorker = new Set();
  for (const worker of workers) {
    for (const ref of (worker.active || []).concat(worker.requested || [], worker.reviewing || [])) onWorker.add(ref.owner + '/' + ref.repo + '#' + ref.number);
  }
  const unassigned = allWork.filter((info) => !onWorker.has(info.issue));
  $('teams').innerHTML = (teams.length
    ? teams.map((team) => {
        const members = workers.filter((worker) => teamIdOf(worker) === team.id);
        const manager = members.find((worker) => worker.role === 'manager');
        const collaborators = members.filter((worker) => worker.role !== 'manager' && worker.role !== 'advisor');
        const closedTeam = collapsedTeams.has(project.id + '/' + team.id);
        const working = collaborators.filter((worker) => (worker.active || []).length > 0).length;
        return '<div class="team' + (closedTeam ? ' collapsed' : '') + '" style="' + teamTone(project, team.id) + '"><div class="team-head" data-team-head="' + esc(project.id + '/' + team.id) + '" title="Show or hide this team"><span class="team-toggle" aria-hidden="true">' + (closedTeam ? '▸' : '▾') + '</span><span class="name">' + esc(team.name) + '</span>'
          + '<div class="team-actions">' + (closedTeam ? '<span class="muted team-summary">' + (manager && manager.status === 'running' ? 'manager on' : 'manager off') + ' · ' + working + '/' + collaborators.length + ' working</span>' : '') + '<button class="small" data-team-new-worker="' + esc(team.id) + '">+ Contributor</button>'
          + '<button class="gear" data-team-settings="' + esc(team.id) + '" title="Team settings: Team Manager prompts, contributors, tools" aria-label="Team settings">⚙</button>'
          + '<details class="menu"><summary>⋮</summary><div class="menu-pop">'
          + '<button data-team-settings="' + esc(team.id) + '">Settings</button>'
          + '<button data-team-rename="' + esc(team.id) + '" data-team-project="' + esc(project.id) + '">Rename team</button>'
          + (manager ? '' : '<button data-team-new-manager="' + esc(team.id) + '">Add Team Manager</button>')
          + '<button data-team-delete="' + esc(team.id) + '" data-team-project="' + esc(project.id) + '" class="bad">Delete team and workers</button>'
          + '</div></details></div></div>'
          + '<div class="team-workers"' + (closedTeam ? ' hidden' : '') + '>'
          + (manager ? managerItem(manager, collaborators, team, project) : '<div class="muted" style="font-size:11px">No Team Manager: contributors pick their own issues.</div>')
          + (collaborators.length ? collaborators.map((worker) => collaboratorItem(worker, Boolean(manager))).join('') : '<div class="muted" style="font-size:11px">No contributors in this team.</div>')
          + '</div></div>';
      }).join('')
    : '<div class="muted">No teams yet. Create a team, then add a Team Manager and contributors.</div>')
    + (unassigned.length
      ? '<div class="unassigned-head" title="Tracked issues that no contributor holds">Not on a contributor · ' + unassigned.length + '</div>' + unassigned.map(issueCard).join('')
      : '');

  renderProjectHealth(project, allWork, issueGroup);
  $('issueCount').textContent = allWork.length ? allWork.length + ' active' : '';
  renderRoster(project, workers, teams);
}

/**
 * The side bar: who holds each role, nothing else. The Project Manager first (it manages the teams), then each team in
 * its colour, one row per worker with its state and the AI/Person switch. Sessions, issues and settings are in the
 * main panel (a worker's page) and in Configuration.
 */
function renderRoster(project, workers, teams) {
  const row = (worker, role) => {
    const live = worker.driver !== 'person' && worker.status === 'running';
    const holding = (worker.active || []).length + (worker.requested || []).length;
    const reviewing = (worker.reviewing || []).length;
    const state = workerStateText(worker) + (holding ? ' · ' + holding + ' issue' + (holding === 1 ? '' : 's') : '') + (reviewing ? ' · ' + reviewing + ' in review' : '');
    return '<div class="rrow' + (selectedWorker === worker.name ? ' selected' : '') + (worker.role === 'manager' || worker.role === 'pm' ? ' lead' : '') + '" data-worker-row="' + esc(worker.name) + '" title="Open ' + esc(worker.displayName || worker.name) + '">'
      + '<span class="wdot ' + (live ? 'on' : worker.driver === 'person' ? 'person' : 'warn') + '"></span>'
      + '<span class="rname">' + esc(worker.displayName || worker.name) + '</span>'
      + '<span class="rrole">' + esc(role) + '</span>'
      + '<span class="rstate">' + esc(state) + '</span>'
      + driverSwitch(worker) + '</div>';
  };
  const pm = workers.find((worker) => worker.role === 'pm');
  let html = '<div class="rhead">Project Manager</div>' + (pm ? row(pm, 'Project Manager') : '<div class="rempty">None yet</div>');
  html += '<div class="rhead">Teams</div>';
  for (const team of teams) {
    const members = workers.filter((worker) => teamIdOf(worker) === team.id);
    const manager = members.find((worker) => worker.role === 'manager');
    const contributors = members.filter((worker) => worker.role !== 'manager' && worker.role !== 'advisor' && worker.role !== 'pm');
    html += '<div class="rteam" style="' + teamTone(project, team.id) + '"><div class="rteam-name">' + esc(team.name) + '</div>'
      + (manager ? row(manager, 'Team Manager') : '')
      + contributors.map((worker) => row(worker, 'Contributor')).join('')
      + '</div>';
  }
  const advisors = workers.filter((worker) => worker.role === 'advisor');
  if (advisors.length) html += '<div class="rhead">Advisors</div>' + advisors.map((worker) => row(worker, 'Advisor')).join('');
  $('roster').innerHTML = html;
}

/** Who holds the role: AI (the app runs its sessions) or a person (it runs none). Pause is in the ⋮ menu. */
function driverSwitch(worker) {
  const person = worker.driver === 'person';
  return '<span class="driver" title="Who holds this role. AI: the app runs its sessions. Person: someone holds it; the app runs none and tells them what waits for them.">'
    + '<button data-worker-driver="' + esc(worker.name) + '" data-driver="ai" class="' + (person ? '' : 'on') + '">AI</button>'
    + '<button data-worker-driver="' + esc(worker.name) + '" data-driver="person" class="' + (person ? 'on' : '') + '">Person</button></span>';
}
function pauseButton(worker) {
  if (worker.driver === 'person') return '';
  return worker.status === 'running'
    ? '<button data-worker-pause="' + esc(worker.name) + '" data-enabled="false">Pause</button>'
    : '<button data-worker-pause="' + esc(worker.name) + '" data-enabled="true">' + (worker.status === 'paused' ? 'Resume' : 'Start') + '</button>';
}
function workerStateText(worker) {
  if (worker.driver === 'person') return 'held by a person';
  return worker.status === 'running' ? 'running' : worker.status === 'paused' ? 'paused' : (worker.status || 'stopped');
}
/** Each team has its own colour, the same wherever the team appears. */
function openWorkerConfig(name) {
  const worker = (snapshot.workers || []).find((entry) => entry.name === name);
  if (!worker) return;
  const team = teamIdOf(worker);
  configScope = worker.role === 'pm' ? 'pm' : worker.role === 'advisor' ? 'advisor:' + name : worker.role === 'manager' ? 'team:' + team + ':manager' : 'collab:' + team + ':' + name;
  if (narrowLayout()) configPhoneOpen = true;
  openConfigPage = true;
  setView('config');
}

function teamTone(project, teamId) {
  const index = Math.max(0, ((project && project.teams) || []).findIndex((team) => team.id === teamId));
  // Blue, orange, purple, pink, then again: never the green, yellow or red that mean running, waiting, failing.
  return '--team:var(--series-' + [1, 2, 7, 5][index % 4] + ')';
}

function workerHead(worker, role) {
  const on = worker.status === 'running' && worker.driver !== 'person';
  const name = worker.displayName || worker.name;
  return '<div class="worker' + (selectedWorker === worker.name ? ' selected' : '') + '" data-worker-row="' + esc(worker.name) + '" title="' + esc(worker.error || worker.waiting || 'Open the worker page; press the name to rename') + '">'
    + '<div class="worker-line">'
    + '<span class="worker-name" data-worker-rename="' + esc(worker.name) + '" title="Click to rename">' + esc(name) + '</span><span class="role-pill">' + esc(role) + '</span><span class="worker-spacer"></span>'
    + driverSwitch(worker)
    + '<details class="menu"><summary>⋮</summary><div class="menu-pop">'
    + pauseButton(worker)
    + '<button data-worker-configure="' + esc(worker.name) + '">Configure</button>'
    + '<button data-log="' + esc(worker.name) + '" data-file="actions">Log</button>'
    + '<button data-worker-delete="' + esc(worker.name) + '" class="bad">Delete</button>'
    + '</div></details></div>';
}

function managerItem(worker, collaborators, team, project) {
  const on = worker.status === 'running' && worker.driver !== 'person';
  const stateText = workerStateText(worker);
  const free = collaborators.filter((entry) => entry.status === 'running' && (entry.active || []).length + (entry.requested || []).length === 0).length;
  const doing = worker.error ? worker.error : worker.waiting ? worker.waiting : on ? 'selecting the next issue' : 'not selecting';
  const sessions = teamSessionsFor(project, team.id).slice().sort((a, b) => (a.live === b.live ? Date.parse(b.startedAt) - Date.parse(a.startedAt) : a.live ? -1 : 1));
  const sessionRow = (run) => '<div class="pm-session' + (run.live ? ' live' : '') + '" data-run-select="' + esc(run.runId) + '"><div class="name">' + esc(run.issue) + '</div><div class="meta">' + (run.live ? 'Live now' : 'Ended ' + esc(when(run.endedAt))) + '</div></div>';
  const live = sessions.filter((run) => run.live);
  const past = sessions.filter((run) => !run.live);
  return '<div class="team-manager">' + workerHead(worker, 'Team Manager')
    + '<div class="worker-status"><span class="wdot ' + (on ? 'on' : 'warn') + '"></span><span>' + esc(stateText) + '</span><span class="wnow" title="' + esc(doing) + '">· ' + esc(doing) + '</span><span>· ' + free + ' free</span><span class="worker-spacer"></span>' + (worker.driver === 'person' ? '<button class="small" data-team-manager-session="' + esc(team.id) + '" title="You hold this role: start a session to work in it">+ Session</button>' : '') + '</div></div>'
    + (live.length ? live.map(sessionRow).join('') : '')
    + (past.length ? '<details class="history" data-keep-open="team-ended"' + (keptOpen['team-ended'] ? ' open' : '') + '><summary>Sessions · ' + past.length + ' ended</summary><div class="list">' + past.slice(0, 8).map(sessionRow).join('') + '</div></details>' : '')
    + '</div>';
}

function collaboratorItem(worker, managed) {
  const entries = workerActiveEntries(worker).filter((entry) => !(entry.meta && entry.meta.closed));
  const handed = (worker.requested || []).map((ref) => ref.owner + '/' + ref.repo + '#' + ref.number);
  const on = worker.status === 'running' && worker.driver !== 'person';
  const stateText = workerStateText(worker);
  const holding = entries.length + handed.length;
  const cards = entries.map((entry) => entry.info ? issueCard(entry.info) : '<div class="slot-free">' + esc(shortIssueKey(entry.key)) + '</div>').join('')
    + handed.map((key) => '<div class="slot-free">Handed ' + esc(shortIssueKey(key)) + ' · waiting for the contributor to start it</div>').join('');
  return '<div class="slot">' + workerHead(worker, 'Contributor')
    + '<div class="worker-status"><span class="wdot ' + (on ? 'on' : 'warn') + '"></span><span>' + esc(stateText) + '</span><span>· ' + (holding ? holding + ' issue' + (holding === 1 ? '' : 's') : 'free') + '</span></div></div>'
    + (cards || '<div class="slot-free">' + (on ? (managed ? 'Free · the Team Manager hands it the next issue' : 'Free · picks its own issue') : 'Not running · turn it on to take an issue') + '</div>')
    + '</div>';
}

/** Whether a waiting item waits on the founders' roles, as its latest comment says (unknown: not counted as yours). */
function waitsOnYou(info) {
  const who = (snapshot.waitingOn || {})[info.issue];
  return Boolean(who && who.indexOf('you') === 0);
}

function issueGroup(info) {
  const meta = issueMeta(info);
  if (meta.working) return 'working';
  if (meta.pending) return 'waiting';
  // "Needs you" is what waits on the founders' roles; an item waiting on the team, or in the team's review, waits.
  if (meta.needsHuman) return waitsOnYou(info) ? 'needs' : 'waiting';
  if (meta.humanReview) return 'waiting';
  if (meta.status === 'awaiting-you' || meta.tone === 'bad' || meta.tone === 'review') return 'needs';
  if (meta.status === 'paused' || meta.status === 'deferred' || meta.status === 'dependency' || meta.status === 'queued') return 'waiting';
  return 'idle';
}

function renderProjectHealth(project, allWork, groupOf) {
  const box = $('projectHealth');
  if (!box) return;
  const counts = { needs: 0, working: 0, waiting: 0, idle: 0 };
  for (const info of allWork) counts[groupOf(info)]++;
  const workers = workersOf(project);
  const running = workers.filter((worker) => worker.status === 'running').length;
  const chip = (text, tone) => '<span class="chip ' + tone + '">' + esc(text) + '</span>';
  box.innerHTML = chip(counts.needs + ' need you', counts.needs ? 'bad' : '')
    + chip(counts.working + ' working', counts.working ? 'ok' : '')
    + chip(counts.waiting + ' waiting', counts.waiting ? 'warn' : '')
    + chip(running + '/' + workers.length + ' workers on', workers.length && !running ? 'warn' : '');
}

const AUDIT_ACTORS = { user: 'You', owner: 'App', worker: 'Worker', planner: 'Planner', system: 'System', slack: 'Slack', pm: 'PM' };
const AUDIT_PREFIX = { worker: 'Worker', session: 'Session', assignment: 'Assignment', planner: 'Planner', issue: 'Issue', owner: 'App', budget: 'Budget', slack: 'Slack', pm: 'Session', account: 'Account', meeting: 'Meeting', team: 'Team', project: 'Project', notification: 'Notification', line: 'Line', review: 'Review', decision: 'Decision' };
const AUDIT_VERBS = {
  'restart-requested': 'restart requested', 'resume-failed': 'resume failed', 'queue-released': 'left the queue',
  'downtime': 'downtime reported', 'switched': 'switched', 'renamed': 'renamed', 'deleted': 'deleted',
  'started': 'started', 'stopped': 'stopped', 'paused': 'paused', 'failed': 'failed', 'interrupted': 'interrupted',
  'selected': 'chosen', 'resumed': 'resumed', 'completed': 'completed', 'posted': 'posted', 'queued': 'queued',
  'created': 'created', 'updated': 'updated', 'closed': 'closed', 'opened': 'opened', 'recovered': 'recovered',
};
const actorLabel = (actor) => AUDIT_ACTORS[actor] || actor || '—';
function auditAction(type) {
  const [prefix, ...rest] = String(type).split('.');
  const verb = AUDIT_VERBS[rest.join('-')] || rest.join(' ').replace(/-/g, ' ');
  return (AUDIT_PREFIX[prefix] || prefix) + (verb ? ' ' + verb : '');
}
function auditTone(type) {
  if (/fail|interrupt|blocked|invalid|error/.test(type)) return 'bad';
  if (/pause|limit|budget|downtime|declined/.test(type)) return 'warn';
  if (/start|complete|selected|handed|resum|recover/.test(type)) return 'ok';
  return '';
}
function eventRow(event) {
  const where = [event.worker ? 'Worker ' + event.worker : '', event.issue || ''].filter(Boolean).join(' · ') || '—';
  return '<tr title="Recorded as ' + esc(event.type) + ' by ' + esc(event.actor || 'unknown') + '"><td class="nowrap">' + esc(compactWhen(event.at)) + '</td>'
    + '<td><span class="ev-actor">' + esc(actorLabel(event.actor)) + '</span></td>'
    + '<td class="ev-what"><span class="ev-dot ' + auditTone(event.type) + '"></span>' + esc(auditAction(event.type)) + '</td>'
    + '<td>' + esc(where) + '</td><td>' + esc(event.message || '') + '</td></tr>';
}

function renderSessions(info) {
  const list = $('sessionList');
  if (!info) { list.innerHTML = ''; return; }
  const runs = runsFor(info.issue).concat(pmRunsFor(info.issue)).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  if (!runs.length) {
    list.innerHTML = '<div class="session"><span class="state muted">No sessions yet. Open the stage when it is waiting.</span></div>';
    return;
  }
  list.innerHTML = runs.map((run) => {
    const outcomeWords = { 'needs-human': 'asked a question', 'handed-off': 'handed on', 'no-handoff': 'ended without a hand-off' };
    const state = run.live ? 'live' : run.stale ? 'dead / not reconciled' : (outcomeWords[run.outcome] || run.outcome || (run.endedAt ? 'ended' : 'unknown'));
    const isPm = run.kind === 'generic';
    const terminal = (run.live && run.kind === 'interactive') || isPm ? '<button data-run-select="' + esc(run.runId) + '">' + (isPm ? 'Open' : 'Terminal') + '</button>' : '';
    return '<div class="session"><span class="when">' + esc(when(run.startedAt)) + '</span><span class="stage">' + esc(isPm ? 'Manager · ' + plainStage(pmShortName(run)) : (run.stage || run.kind)) + '</span>'
      + '<span class="kind">' + esc(isPm ? 'manager' : run.kind === 'headless' ? 'stage' : run.kind) + '</span>' + runModelChip(run) + '<span class="state ' + (run.live ? 'ok' : run.stale ? 'bad' : 'muted') + '">' + esc(state) + '</span>'
      + '<span class="actions">' + terminal + '<button data-transcript="' + esc(run.issue) + '" data-run="' + esc(run.runId) + '">Log</button></span></div>';
  }).join('');
}

/** Project Manager sessions started for this issue, shown after its stages so a decision is visible in the pipeline. */
function appendPmChips(info) {
  const strip = $('pipelineStrip');
  if (!info || !strip) return;
  const pms = pmRunsFor(info.issue).slice().sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  if (!pms.length) return;
  // Sessions of the same kind in a row show as one chip with a count; it opens the latest of them.
  const groups = [];
  for (const run of pms) {
    const name = pmShortName(run);
    const last = groups[groups.length - 1];
    if (last && last.name === name) { last.count += 1; last.run = run; } else groups.push({ name, count: 1, run });
  }
  strip.innerHTML += '<span class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:.08em;margin-left:10px" title="Sessions of the Team Manager and the Project Manager about this issue">Managers</span>'
    + groups.map((group) => {
      const run = group.run;
      const state = run.live ? 'live' : run.outcome === 'completed' ? 'done' : '';
      const mark = run.live ? '● ' : run.outcome === 'completed' ? '✓ ' : '';
      return '<button type="button" class="stage-chip pm-chip ' + state + '" data-run-select="' + esc(run.runId) + '" title="Open the latest of these sessions">' + mark + esc(plainStage(group.name)) + (group.count > 1 ? ' ×' + group.count : '') + '</button>';
    }).join('');
}

function renderPipeline(info) {
  const strip = $('pipelineStrip');
  if (!info) { strip.innerHTML = '<span class="muted" style="font-size:11px">Select an issue to see its pipeline.</span>'; return; }
  const runs = runsFor(info.issue);
  const effective = info.effective || {};
  const timeline = (effective && effective.timeline) || [];
  const untracked = info.tracked === false;
  const labelStage = pipelineStageForLabels(info);
  const status = untracked ? githubStatus(info) : effective.status || info.status || '';
  const handoffStages = new Set();
  for (const entry of timeline) {
    if (!entry.stage) continue;
    if (entry.verdict === 'done' || entry.verdict === 'passed' || entry.outcome === 'handed-off') {
      handoffStages.add(entry.stage.toLowerCase());
    }
  }
  // The stage that needs a person: the GitHub label, the effective stage (which
  // includes the last stage the owner saw), the journal's last stage, or the
  // newest local run.
  const humanStage = (labelStage && labelStage.stage) || effective.stage || info.lastStage
    || (runs.find((run) => run.stage) || {}).stage || '';
  const humanStageMatches = (stageName) => humanStage && stageName && humanStage.toLowerCase() === stageName.toLowerCase();
  const configured = pipeline && pipeline.stages ? pipeline.stages : [];
  // A pipeline is not the same for every issue: stages can declare types. The
  // actual run sequence always preserves repeated stage visits (Test → Test
  // review → Test → Test review); the configured pipeline supplies future
  // stages for a declared type.
  const declaredTypes = configured.some((stage) => stage.types && stage.types.length);
  let applicable = configured;
  if (declaredTypes) {
    const type = (info.type || '').toLowerCase();
    applicable = configured.filter((stage) =>
      !stage.types || !stage.types.length || (type && stage.types.some((entry) => entry.toLowerCase() === type)));
  }
  const waiting = (effective && effective.waitingLabel) || 'waiting';
  const waitingMarker = ' · waiting';
  const stageChip = (name, state, prefix, marker) =>
    '<span class="stage-chip ' + state + '">' + prefix + esc(name) + marker + '</span>';
  const arrow = '<span class="stage-arrow">→</span>';
  const runSteps = runs
    .filter((run) => run.stage)
    .slice()
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) || String(a.runId).localeCompare(String(b.runId)));
  const timelineByRun = new Map();
  for (const entry of timeline) if (entry.runId) timelineByRun.set(entry.runId, entry);

  if (runSteps.length) {
    let lastHuman = -1;
    const steps = runSteps.map((run, index) => {
      const event = timelineByRun.get(run.runId);
      let state = '';
      let prefix = '';
      let marker = '';
      if (run.live) { state = 'live'; prefix = '● '; }
      else if (event && event.verdict === 'failed') { state = 'needs-human'; prefix = '✗ '; marker = ' · failed'; }
      else if (event && (event.verdict === 'done' || event.verdict === 'passed')) { state = 'done'; prefix = '✓ '; }
      else if (run.outcome === 'handed-off') { state = 'done'; prefix = '✓ '; }
      else if (run.outcome === 'failed') { state = 'needs-human'; marker = ' · failed'; }
      else if (run.outcome === 'interrupted') { state = 'needs-human'; marker = ' · interrupted'; }
      else if (run.outcome === 'stopped') { state = 'needs-human'; marker = ' · stopped'; }
      else if (run.outcome === 'declined') { state = 'needs-human'; marker = ' · declined'; }
      else if (run.outcome === 'no-handoff') { state = 'needs-human'; marker = ' · no handoff'; }
      if (humanStageMatches(run.stage)) lastHuman = index;
      return { name: run.stage, state, prefix, marker };
    });
    if (lastHuman >= 0 && !runSteps[lastHuman].live && (status === 'blocked' || status === 'awaiting-you')) {
      steps[lastHuman].state = status === 'blocked' ? 'needs-human' : 'active';
      steps[lastHuman].marker = status === 'blocked' ? waitingMarker : ' · needs you';
    }
    if (humanStage && !runSteps.some((run) => humanStageMatches(run.stage))
      && (status === 'blocked' || status === 'awaiting-you' || status === 'ready')) {
      steps.push({
        name: humanStage,
        state: status === 'blocked' ? 'needs-human' : status === 'awaiting-you' ? 'active' : 'pending',
        prefix: '',
        marker: status === 'blocked' ? waitingMarker : status === 'awaiting-you' ? ' · needs you' : '',
      });
    }
    if (declaredTypes) {
      const last = runSteps[runSteps.length - 1].stage.toLowerCase();
      const at = applicable.findIndex((stage) => stage.stage.toLowerCase() === last);
      if (at >= 0) {
        for (const stage of applicable.slice(at + 1)) {
          if (steps.some((step) => step.name.toLowerCase() === stage.stage.toLowerCase())) continue;
          steps.push({ name: stage.stage, state: 'pending', prefix: '', marker: '' });
        }
      }
    }
    // Repeated visits of one stage in a row show as one step with a count (the latest state): "Implementation review ×3".
    const merged = [];
    for (const step of steps) {
      const base = String(step.name).split(' · ')[0];
      const last = merged[merged.length - 1];
      if (last && last.base === base) {
        last.count += 1;
        Object.assign(last, { state: step.state, prefix: step.prefix, marker: step.marker });
      } else merged.push({ ...step, name: base, base, count: 1 });
    }
    strip.innerHTML = '<span class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:.08em">Pipeline</span>'
      + merged.map((step, index) => (index ? arrow : '') + stageChip(step.name + (step.count > 1 ? ' ×' + step.count : ''), step.state, step.prefix, step.marker)).join('');
    return;
  }

  let shown = applicable;
  if (!declaredTypes) {
    const touched = new Set();
    for (const run of runs) if (run.stage) touched.add(run.stage.toLowerCase());
    for (const entry of timeline) if (entry.stage) touched.add(entry.stage.toLowerCase());
    for (const name of [effective.stage, info.lastStage, labelStage && labelStage.stage]) {
      if (name) touched.add(name.toLowerCase());
    }
    shown = applicable.filter((stage) => touched.has(stage.stage.toLowerCase()));
  }
  if (shown.length) {
    const chips = shown.map((stage, index) => {
      const stageRuns = runs.filter((run) => run.stage === stage.stage);
      let state = 'pending';
      if (stageRuns.some((run) => run.live)) state = 'live';
      else if (stageRuns.some((run) => run.outcome === 'handed-off') || handoffStages.has(stage.stage.toLowerCase())) state = 'done';
      else if (humanStageMatches(stage.stage)) state = 'active';
      let marker = '';
      if (humanStageMatches(stage.stage) && status === 'blocked') { state = 'needs-human'; marker = waitingMarker; }
      else if (humanStageMatches(stage.stage) && status === 'awaiting-you') marker = ' · needs you';
      const mark = state === 'done' ? '✓ ' : state === 'live' ? '● ' : '';
      return (index ? arrow : '') + stageChip(stage.stage, state, mark, marker);
    });
    strip.innerHTML = '<span class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:.08em">Pipeline</span>' + chips.join('');
    return;
  }
  if (runs.length) {
    const stages = [];
    for (const run of runs) if (run.stage && stages.indexOf(run.stage) < 0) stages.push(run.stage);
    strip.innerHTML = '<span class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:.08em">Sessions</span>' + stages.map((stage, index) => {
      const stageRuns = runs.filter((run) => run.stage === stage);
      let state = stageRuns.some((run) => run.live) ? 'live' : stageRuns.some((run) => run.outcome === 'handed-off') ? 'done' : '';
      let marker = '';
      if (humanStageMatches(stage) && status === 'blocked') { state = 'needs-human'; marker = waitingMarker; }
      else if (humanStageMatches(stage) && status === 'awaiting-you') marker = ' · needs you';
      return (index ? arrow : '') + stageChip(stage, state, '', marker);
    }).join('');
    return;
  }
  strip.innerHTML = '<span class="muted" style="font-size:11px">No stages recorded for this issue yet.</span>';
}

function renderTerminal() {
  const title = $('terminalTitle');
  const state = $('terminalState');
  if (!selectedRun.runId) {
    title.textContent = 'No session selected';
    state.textContent = '';
    state.className = 'pill';
    terminalNote('Select a live session to open its terminal.');
    return;
  }
  if (currentView !== 'workspace') return;
  const run = runById(selectedRun.runId);
  title.textContent = selectedRun.title || selectedRun.runId;
  state.textContent = run ? (run.live ? liveLabel(run) : 'ended') : 'not found';
  state.className = 'pill ' + (run && run.live ? 'ok' : 'muted');
  if (!run) {
    terminalNote('This session is not in the journal.');
    return;
  }
  if (run.live && run.kind === 'headless') {
    startHeadlessView(run);
    return;
  }
  if (run.live) {
    startTerminal(run);
    if (fitAddon) requestAnimationFrame(() => { try { fitAddon.fit(); } catch { /* hidden */ } });
  } else {
    startEndedView(run);
  }
}

function workerEventKind(type) {
  const value = String(type);
  if (/failed|error|warning|ignored|unresolved/i.test(value)) return 'alert';
  if (['slack.request-started', 'slack.request-queued', 'pm.auto-started', 'issue.woken', 'review.woken', 'review.reply-delivered', 'team.next-work', 'assignment.started'].indexOf(value) >= 0) return 'session';
  if (value.startsWith('slack.')) return 'slack';
  if (value.startsWith('assignment.') || value.startsWith('planner.') || value.startsWith('pm.')) return 'work';
  return 'worker';
}

function groupWorkerTrail(events) {
  const out = [];
  for (const event of events) {
    const kind = workerEventKind(event.type);
    const key = kind === 'alert' ? event.type + '\u0000' + (event.message || '') : '';
    const last = out[out.length - 1];
    if (key && last && last.groupKey === key && String(last.at).slice(0, 10) === String(event.at).slice(0, 10)) {
      last.count += 1;
      last.firstAt = event.at;
      continue;
    }
    out.push(Object.assign({}, event, { groupKey: key, count: 1, firstAt: event.at, lastAt: event.at }));
  }
  return out;
}

function workerEventLabel(type) {
  const labels = {
    'slack.request-started': 'Session for a Slack message',
    'slack.request-queued': 'Slack message queued',
    'slack.delivered': 'Slack reply delivered',
    'slack.noted': 'Slack message left in the thread',
    'slack.assigned': 'Handed over in Slack',
    'slack.waiting-for-state': 'Waiting for the issue to catch up',
    'pm.auto-started': 'Session for an item',
    'pm.auto-completed': 'Session closed',
    'issue.woken': 'Woken by a comment',
    'review.woken': 'Review woken by its pull request',
    'review.reply-delivered': 'Reply sent to the review session',
    'team.next-work': 'Asked to choose next work',
    'planner.handed': 'Handed to a contributor',
    'planner.selected': 'Selected',
    'planner.rejected': 'Rejected',
    'planner.declined': 'Planner declined',
    'planner.failed': 'Planner failed',
    'planner.unblocked': 'Unblocked',
    'planner.dependency-unblocked': 'Dependency unblocked',
    'planner.dependency-blocked': 'Dependency blocked',
    'planner.github-blocked': 'Blocked by GitHub',
    'assignment.started': 'Started',
    'assignment.waiting': 'Waiting',
    'assignment.parked': 'Parked',
    'assignment.failed': 'Start failed',
    'assignment.completed': 'Completed',
    'worker.selecting': 'Planning',
    'worker.started': 'Worker started',
    'worker.paused': 'Worker paused',
    'worker.stopped': 'Worker stopped',
    'worker.warning': 'Warning',
    'worker.error': 'Error',
  };
  return labels[type] || String(type).replace(/[._]/g, ' ');
}

function plannerResolved(config) {
  const planner = (config && config.planner) || {};
  return {
    profile: planner.profile || (config && config.profile) || 'default',
    model: planner.model || (config && config.model) || 'default model',
    effort: planner.effort || (config && config.effort) || '',
    promptSource: config && config.prompts && config.prompts.planner && config.prompts.planner.trim() ? 'custom prompt' : 'default prompt'
  };
}

function exclusionLabel(reason) {
  const labels = {
    'parked': 'parked',
    'label': 'outside the scope',
    'github-blocked': 'blocked by a GitHub issue',
    'dependency-blocked': 'blocked by dependencies',
    'tracked': 'already tracked',
    'claimed': 'claimed by another worker',
    'waiting-label': 'waiting on a person',
    'done-label': 'done',
    'stage-missing': 'no stage label',
    'stage-ambiguous': 'multiple stage labels'
  };
  return labels[reason] || String(reason);
}

function selectionBreakdown(selection) {
  const counts = {};
  for (const entry of (selection && selection.excluded) || []) {
    counts[entry.reason] = (counts[entry.reason] || 0) + 1;
  }
  return Object.keys(counts).map((reason) => counts[reason] + ' ' + exclusionLabel(reason)).join(' · ');
}

function selectionCountLine(selection) {
  const parts = [String(selection.open) + ' open', String(selection.candidates.length) + ' eligible'];
  for (const reason of ['label', 'github-blocked', 'dependency-blocked', 'waiting-label', 'tracked', 'parked', 'claimed', 'done-label', 'stage-missing', 'stage-ambiguous']) {
    const count = (selection.excluded || []).filter((entry) => entry.reason === reason).length;
    if (count > 0) parts.push(String(count) + ' ' + exclusionLabel(reason));
  }
  parts.push('scanned ' + when(selection.at));
  return parts.join(' · ');
}

function workerIdle(w, config, selection, decision, active) {
  if (!w) return null;
  if (w.status === 'error') return { tone: 'bad', title: 'Worker error', message: w.error || 'The worker stopped selecting.' };
  if (w.status === 'stopped') return { tone: 'muted', title: 'Worker stopped', message: 'Start it to pick new issues; assigned issues keep their own state.' };
  if (w.status === 'paused') return { tone: 'warn', title: 'Picking is paused', message: 'Active issues keep running; turn the worker on to pick more.' };
  if (w.waiting) return { tone: 'muted', title: 'Outside working hours', message: w.waiting };
  const maxActive = config.maxActive || 1;
  const maxWorking = config.maxWorking || maxActive;
  const reasons = w.parkedReasons || {};
  const activeEntries = active || [];
  const activeKeys = new Set(activeEntries.map((entry) => entry.key));
  const waitingForPerson = Object.keys(reasons).filter((key) => activeKeys.has(key) && ['blocked', 'interrupted', 'paused', 'invalid'].indexOf(reasons[key]) >= 0).length;
  const pausedAssignments = activeEntries.filter((entry) => reasons[entry.key] === 'paused').length;
  const waitingOnly = waitingForPerson - pausedAssignments;
  // Passive assignments (waiting for you, interrupted, invalid, paused) do not
  // reserve a working slot; only issues that can make progress count.
  const assigned = activeEntries.length - waitingForPerson;
  const running = activeEntries.filter((entry) => entry.meta && entry.meta.working).length;
  if (running >= maxWorking) {
    return { tone: 'muted', title: 'All working slots are in use', message: running + ' of ' + maxWorking + ' sessions are running; an issue whose stage is ready waits as queued and starts automatically when one finishes.' };
  }
  if (assigned >= maxActive) {
    const waiting = waitingOnly + pausedAssignments;
    return {
      tone: waiting > 0 ? 'warn' : 'muted',
      title: 'All working slots are in use',
      message: assigned + ' working assignment' + (assigned === 1 ? '' : 's') + (waitingOnly ? ' + ' + waitingOnly + ' waiting for you' : '') + (pausedAssignments ? ' + ' + pausedAssignments + ' paused' : '') + ' (max ' + maxActive + ' working)' + (waiting ? '; those do not hold a slot' : '') + '. The worker picks again when a working assignment completes or is released.'
    };
  }
  if (!selection) return { tone: 'muted', title: 'No selection scan yet', message: 'The worker writes one on its first selection round.' };
  if (selection.open === 0) return { tone: 'muted', title: 'No open issues', message: 'Every configured repository has no open issues.' };
  if (!selection.candidates || selection.candidates.length === 0) {
    return { tone: 'warn', title: 'No issue is eligible', message: 'Nothing to pick: ' + selectionBreakdown(selection) + '.' };
  }
  if (decision) {
    if (decision.status === 'running') {
      const started = Date.parse(decision.startedAt || '');
      const stale = !Number.isFinite(started) || Date.now() - started > (decision.timeoutMs || 180000) + 30000;
      if (stale) {
        return { tone: 'bad', title: 'The last planner round did not finish', message: 'It started ' + when(decision.startedAt) + ' and no result was recorded. The worker is not running or the round was interrupted.' };
      }
      return { tone: 'muted', title: 'Planner is choosing', message: 'The round started ' + when(decision.startedAt) + '.' };
    }
    if (decision.status === 'failed') {
      return { tone: 'bad', title: 'The last planner round failed', message: (decision.error || 'No result.') + ' The worker retries on its next poll.' };
    }
    if (decision.status === 'declined') {
      const until = w.plannerCooldownUntil ? Date.parse(w.plannerCooldownUntil) : NaN;
      const next = Number.isFinite(until) && until > Date.now() ? ' Next planner look ' + when(w.plannerCooldownUntil) + '.' : '';
      return { tone: 'warn', title: 'The planner declined to pick', message: (decision.reason || 'No eligible work.') + next };
    }
    if (decision.status === 'blocked') {
      return { tone: 'warn', title: 'The last choice is blocked by dependencies', message: 'The worker recorded the block' + (decision.dependencies && decision.dependencies.length ? ' (' + decision.dependencies.join(', ') + ')' : '') + ' and looks again on its next poll.' };
    }
    if (decision.status === 'rejected') {
      return { tone: 'bad', title: 'The last planner choice was rejected', message: 'It was not in the eligible list; the worker retries on its next poll.' };
    }
  }
  return { tone: 'ok', title: 'Ready to pick', message: selection.candidates.length + ' eligible issue' + (selection.candidates.length === 1 ? '' : 's') + '.' };
}

function workerDetailAttr(name, key) {
  const id = name + ':' + key;
  return ' data-worker-details="' + esc(id) + '"' + (workerDetailsOpen.has(id) ? ' open' : '');
}

function workerSelectionHtml(w, config, selection, decision, active, part) {
  const planner = plannerResolved(config);
  const idle = workerIdle(w, config, selection, decision, active);
  const parts = [];
  parts.push('<div class="worker-panel selection-panel" id="selectionPanel">');
  const showSel = part !== 'planner';
  const showPlan = part !== 'selection';
  parts.push('<div class="section-head"><h3 style="margin:0">' + (showSel ? 'Selection' : 'Planner') + '</h3><div class="actions">'
    + (showPlan ? '<button data-log="' + esc(w.name) + '" data-file="planner-last.jsonl">Planner log</button>' : '') + '</div></div>');
  if (idle && showSel) {
    parts.push('<div class="selection-idle ' + idle.tone + '"><b>' + esc(idle.title) + '</b> — ' + esc(idle.message) + '</div>');
  }
  if (showPlan) parts.push('<div class="selection-counts"><span>Planner: ' + esc(planner.profile + ' · ' + planner.model + (planner.effort ? ' · ' + planner.effort : '') + ' · ' + planner.promptSource) + '</span></div>');
  if (showPlan) parts.push('<div class="selection-counts"><span>Filter: deterministic code · Choice: Claude planner session (read-only plan mode)</span></div>');
  if (!showSel) {
    // the Planner tab shows the planner's own settings and last decision only
  } else if (!selection) {
    parts.push('<p class="muted" style="font-size:11px">No eligibility scan yet. The worker records one on its first selection round.</p>');
  } else {
    parts.push('<div class="selection-counts">' + esc(selectionCountLine(selection)) + '</div>');
    const blockedIssues = Object.keys(w.blocked || {});
    if (blockedIssues.length > 0) {
      parts.push('<h4 style="margin:8px 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted)">Blocked by dependencies</h4>');
      for (const issue of blockedIssues) {
        const dependencies = w.blocked[issue] || [];
        const checks = (w.blockedChecks && w.blockedChecks[issue] && w.blockedChecks[issue].dependencies) || [];
        const badges = dependencies.map((dep) => {
          const check = checks.find((entry) => entry.issue === dep);
          const merged = Boolean(check && check.merged);
          const label = merged ? 'merged' : check && check.error ? 'check failed' : 'not merged';
          return '<span class="pill ' + (merged ? 'ok' : 'warn') + '" title="' + esc(check && check.error ? check.error : label) + '">' + esc(dep + ' · ' + label) + '</span>';
        }).join(' ');
        parts.push('<div class="blocked-row"><div class="selection-row"><span class="issue">' + esc(issue) + '</span><span class="detail">' + esc(badges ? '' : 'no dependencies recorded') + '</span><span class="spacer"></span>'
          + '<button data-worker-unblock="' + esc(issue) + '" data-worker-name="' + esc(w.name) + '">Unblock</button></div>'
          + '<div class="deps">' + badges + '</div></div>');
      }
      parts.push('<p class="muted" style="font-size:10px;margin:4px 0 0">Auto-unblocks when every dependency has a merged pull request. The planner may block the issue again if it still sees an unmerged prerequisite.</p>');
    }
    parts.push('<h4 style="margin:8px 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.07em;color:var(--muted)">Eligible</h4>');
    parts.push(selection.candidates.length
      ? selection.candidates.map((candidate) => '<div class="selection-row" data-issue-select="' + esc(candidate.issue) + '"><span class="issue">' + esc(candidate.issue) + '</span><span class="detail">' + esc(candidate.stage) + ' · ' + esc(candidate.title) + '</span><span class="spacer"></span><a class="issue-link" href="' + esc(issueUrl(candidate.issue)) + '" target="_blank" rel="noreferrer" title="Open on GitHub">↗</a></div>').join('')
      : '<p class="muted" style="font-size:11px">No eligible candidates in this scan.</p>');
    const groups = {};
    for (const entry of selection.excluded || []) {
      if (!groups[entry.reason]) groups[entry.reason] = [];
      groups[entry.reason].push(entry);
    }
    const reasons = Object.keys(groups).sort();
    if (reasons.length > 0) {
      parts.push('<details class="selection-group"' + workerDetailAttr(w.name, 'excluded') + '><summary>Excluded · ' + (selection.excluded || []).length + '</summary>');
      for (const reason of reasons) {
        parts.push('<div class="muted" style="font-size:10px;margin:6px 0 2px">' + esc(exclusionLabel(reason)) + ' · ' + groups[reason].length + '</div>');
        for (const entry of groups[reason]) {
          const detail =
            reason === 'github-blocked' && entry.blockers && entry.blockers.length
              ? 'blocked by ' + entry.blockers.join(', ')
              : entry.detail;
          parts.push('<div class="selection-row" data-issue-select="' + esc(entry.issue) + '"><span class="issue">' + esc(entry.issue) + '</span><span class="detail">'
            + esc(detail ? detail + ' · ' : '') + esc(entry.title) + '</span><span class="spacer"></span><a class="issue-link" href="' + esc(issueUrl(entry.issue)) + '" target="_blank" rel="noreferrer" title="Open on GitHub">↗</a></div>');
        }
      }
      parts.push('</details>');
    }
  }
  if (decision && showPlan) {
    const labels = { running: 'Planner running', selected: 'Selected', declined: 'Declined', blocked: 'Blocked by dependencies', rejected: 'Rejected', failed: 'Failed' };
    const tones = { running: 'muted', selected: 'ok', declined: 'warn', blocked: 'warn', rejected: 'bad', failed: 'bad' };
    const meta = [decision.profile, decision.model, decision.effort].filter(Boolean).join(' · ');
    const timing = (decision.durationMs !== undefined ? (decision.durationMs / 1000).toFixed(1) + 's' : '')
      + (decision.usage && decision.usage.costUsd !== undefined ? ' · $' + decision.usage.costUsd.toFixed(4) : '');
    parts.push('<div class="selection-decision"><span class="pill ' + (tones[decision.status] || 'muted') + '">' + esc(labels[decision.status] || decision.status) + '</span> '
      + (decision.issue ? '<code>' + esc(decision.issue) + '</code> ' : '')
      + esc(decision.reason || decision.error || '')
      + '<div class="muted" style="margin-top:4px">' + esc(meta + (timing ? ' · ' + timing : '') + ' · ' + when(decision.finishedAt || decision.startedAt)) + '</div>'
      + (decision.dependencies && decision.dependencies.length ? '<div class="muted" style="margin-top:4px">Depends on ' + esc(decision.dependencies.join(', ')) + '</div>' : '')
      + (w.plannerCooldownUntil && Date.parse(w.plannerCooldownUntil) > Date.now() ? '<div class="muted" style="margin-top:4px">Next planner look ' + esc(when(w.plannerCooldownUntil)) + '</div>' : '')
      + '</div>');
    if (decision.prompt) {
      parts.push('<details class="selection-group"' + workerDetailAttr(w.name, 'prompt') + '><summary>Planner prompt</summary><pre class="selection-prompt">' + esc(decision.prompt) + '</pre></details>');
    }
    if (decision.raw) {
      parts.push('<details class="selection-group"' + workerDetailAttr(w.name, 'raw') + '><summary>Planner result</summary><pre class="selection-prompt">' + esc(decision.raw) + '</pre></details>');
    }
  }
  parts.push('</div>');
  return parts.join('');
}


/**
 * The small model a Project Manager or Team Manager runs its looks on (the daily look, the daily note, attention): a
 * look only decides, and real work starts on the normal model. Off: looks run on the normal model.
 */
function lightRow(prefix, light, profiles, efforts) {
  const value = light || {};
  const known = value.profile && profiles.indexOf(value.profile) < 0 ? profiles.concat(value.profile) : profiles;
  return '<p class="cfg-sub" title="Looks: the daily look, the daily note, attention. A look only decides; when it finds work, a session on the model above does it.">Small model for looks <span class="muted" style="font-weight:normal">· decides only; real work runs on the model above · off: looks use the model above</span></p>'
    + '<div class="form-row"><label>Provider<select id="' + prefix + 'LightProfile"><option value="">off</option>' + known.map((profile) => '<option' + (profile === value.profile ? ' selected' : '') + '>' + esc(profile) + '</option>').join('') + '</select></label>'
    + '<label>Model<input id="' + prefix + 'LightModel" value="' + esc(value.model || '') + '"></label>'
    + '<label>Effort<select id="' + prefix + 'LightEffort"><option value="">default</option>' + efforts.map((effort) => '<option' + (effort === value.effort ? ' selected' : '') + '>' + esc(effort) + '</option>').join('') + '</select></label></div>';
}

/** The small model as saved: null when off; a provider without a model is an error. */
function readLight(prefix) {
  const profile = $(prefix + 'LightProfile').value;
  const model = $(prefix + 'LightModel').value.trim();
  if (!profile && !model) return null;
  if (!profile || !model) throw new Error('the small model needs both a provider and a model (or neither, to turn it off)');
  const effort = $(prefix + 'LightEffort').value;
  return Object.assign({ profile: profile, model: model }, effort ? { effort: effort } : {});
}

/** A Project Manager's strong model: only for planning work the app recognises, never for routine requests. */
function strongRow(prefix, strong, profiles, efforts) {
  const value = strong || {};
  const known = value.profile && profiles.indexOf(value.profile) < 0 ? profiles.concat(value.profile) : profiles;
  return '<p class="cfg-sub" title="Planning work (a sprint, a roadmap, architecture, a strategy) uses this model; routine questions and status stay on the model above.">Strong model for planning <span class="muted" style="font-weight:normal">· chosen by the app for planning work · off: planning uses the model above</span></p>'
    + '<div class="form-row"><label>Provider<select id="' + prefix + 'StrongProfile"><option value="">off</option>' + known.map((profile) => '<option' + (profile === value.profile ? ' selected' : '') + '>' + esc(profile) + '</option>').join('') + '</select></label>'
    + '<label>Model<input id="' + prefix + 'StrongModel" value="' + esc(value.model || '') + '"></label>'
    + '<label>Effort<select id="' + prefix + 'StrongEffort"><option value="">default</option>' + efforts.map((effort) => '<option' + (effort === value.effort ? ' selected' : '') + '>' + esc(effort) + '</option>').join('') + '</select></label></div>';
}

function readStrong(prefix) {
  const profile = $(prefix + 'StrongProfile').value;
  const model = $(prefix + 'StrongModel').value.trim();
  if (!profile && !model) return null;
  if (!profile || !model) throw new Error('the strong model needs both a provider and a model (or neither, to turn it off)');
  const effort = $(prefix + 'StrongEffort').value;
  return Object.assign({ profile: profile, model: model }, effort ? { effort: effort } : {});
}

/** The provider and model a session ran on, as one short label (a look on the small model says so). */
function runModelLabel(run) {
  return [run.profile || 'default provider', run.model || 'default model'].join(' · ') + (run.look ? ' · look' : '');
}

function runModelChip(run) {
  return '<span class="smodel' + (run.look ? ' look' : '') + '" title="Provider and model' + (run.look ? ' (a look: it only decides; real work runs on the normal model)' : '') + '">' + esc(runModelLabel(run)) + '</span>';
}

/** A worker's sessions on its page: live first, then the latest ended ones (the side bar only shows who holds a role). */
function workerSessionsPanel(w, project, team) {
  const runs = (w.role === 'pm' ? pmSessionsFor(project).concat(teamSessionsFor(project, 'management')) : w.role === 'manager' && team ? teamSessionsFor(project, team.id) : [])
    .slice().sort((a, b) => (a.live === b.live ? Date.parse(b.startedAt) - Date.parse(a.startedAt) : a.live ? -1 : 1));
  if (!runs.length) return '';
  const row = (run) => '<div class="srow' + (run.live ? ' live' : '') + '" data-run-select="' + esc(run.runId) + '"><span class="wdot ' + liveDot(run) + '"></span><span class="sname">' + esc(run.issue) + '</span><span class="smeta"' + liveTitle(run) + '>' + (run.live ? esc(liveLabel(run)) : esc(when(run.endedAt))) + '</span><span></span>' + runModelChip(run) + '</div>';
  const live = runs.filter((run) => run.live);
  const past = runs.filter((run) => !run.live);
  return '<div class="worker-panel"><h3>Sessions</h3>' + live.map(row).join('')
    + (past.length ? '<details class="history" data-keep-open="worker-ended"' + ((keptOpen['worker-ended'] ?? !live.length) ? ' open' : '') + '><summary>' + past.length + ' ended</summary>' + past.slice(0, 30).map(row).join('') + '</details>' : '')
    + '</div>';
}

function renderWorkerPage() {
  const view = $('workerView');
  const data = workerPageData;
  if (!selectedWorker) {
    view.innerHTML = '';
    return;
  }
  if (!data) {
    view.innerHTML = '<p class="empty">Loading worker…</p>';
    return;
  }
  if (data.error) {
    view.innerHTML = '<p class="bad">' + esc(data.error) + '</p>';
    return;
  }
  const w = data.worker || { name: selectedWorker, active: [], parked: [], blocked: {} };
  const config = data.config || {};
  const selection = data.selection;
  const decision = data.plannerDecision;
  const planner = plannerResolved(config);
  const displayName = w.displayName || w.name || selectedWorker;
  const project = workerProject(w);
  const team = project ? (project.teams || []).find((candidate) => candidate.id === (w.teamId || 'development')) : null;
  const events = data.events || [];
  const active = workerActiveEntries(w);
  const openActive = active.filter((entry) => !(entry.meta && entry.meta.closed));
  const closedActive = active.filter((entry) => entry.meta && entry.meta.closed);
  const counts = data.counts || {};
  const completed = counts.completed === undefined ? events.filter((event) => event.type === 'assignment.completed').length : counts.completed;
  const selected = counts.selections === undefined ? events.filter((event) => event.type === 'planner.selected').length : counts.selections;
  const alerts = counts.alerts === undefined ? events.filter((event) => workerEventKind(event.type) === 'alert').length : counts.alerts;
  const tone = w.status === 'running' ? 'ok' : w.status === 'error' ? 'bad' : w.status === 'paused' ? 'warn' : 'muted';
  const hours = config.activeHours ? config.activeHours.from + '–' + config.activeHours.to + ' ' + config.activeHours.timezone : 'always';
  const filter = workerTrailFilter;
  const trail = groupWorkerTrail(
    events
      .filter((event) => filter === 'all' || workerEventKind(event.type) === filter)
      .slice()
      .reverse(),
  );
  const filters = [['all', 'All'], ['session', 'Sessions'], ['slack', 'Slack'], ['work', 'Work'], ['alert', 'Problems'], ['worker', 'Worker']];
  let trailHtml = '';
  let lastDay = '';
  for (const event of trail.slice(0, 400)) {
    const day = String(event.at || '').slice(0, 10);
    if (day !== lastDay) {
      lastDay = day;
      trailHtml += '<div class="trail-day">' + esc(day) + '</div>';
    }
    const message = event.message || '';
    const shown = message.length > 180 ? message.slice(0, 177) + '…' : message;
    const time = event.count > 1 ? shortWhen(event.firstAt) + '–' + shortWhen(event.lastAt) : shortWhen(event.at);
    const kind = workerEventLabel(event.type) + (event.count > 1 ? ' ×' + event.count : '');
    const title = event.count > 1 ? message + ' (' + event.count + ' identical events)' : message;
    trailHtml += '<div class="trail-item ' + workerEventKind(event.type) + (event.count > 1 ? ' grouped' : '') + '">'
      + '<span class="time">' + esc(time) + '</span>'
      + '<span class="kind">' + esc(kind) + '</span>'
      + '<span class="msg" title="' + esc(title) + '">' + (event.issue ? '<code>' + esc(event.issue) + '</code> ' : '') + esc(shown) + '</span>'
      + '</div>';
  }
  const activeRow = (entry) => '<div class="worker-issue-row" data-issue-select="' + esc(entry.key) + '">'
    + '<div><div class="key">' + esc(entry.key) + '</div><div class="meta">' + esc(entry.info ? entry.info.title : '') + (entry.meta && entry.meta.stage ? ' · ' + esc(entry.meta.stage) : '') + '</div></div>'
    + '<span class="pill ' + (entry.meta ? entry.meta.tone : 'muted') + '">' + esc(entry.meta ? entry.meta.state : 'assigned') + '</span>'
    + '<a class="issue-link" href="' + esc(issueUrl(entry.key)) + '" target="_blank" rel="noreferrer" title="Open in the default browser">↗</a>'
    + '</div>';
  const activeHtml = openActive.length
    ? openActive.map(activeRow).join('')
    : '<p class="muted">No open assignments.</p>';
  const closedHtml = closedActive.length
    ? '<details class="selection-group"' + workerDetailAttr(w.name, 'closed-active') + '><summary>Closed assignments · ' + closedActive.length + ' (cleared on the next worker tick)</summary>'
      + closedActive.map(activeRow).join('') + '</details>'
    : '';
  const stat = (value, label) => '<div class="wstat"><span class="v">' + value + '</span><span class="l">' + label + '</span></div>';
  view.innerHTML = '<div class="worker-hero">'
    + '<div class="top"><div><h2>' + esc(displayName) + '</h2>'
    + '<div class="sub">' + esc(roleTitle(w.role)) + (team ? ' · ' + esc(team.name) : '') + (project ? ' · ' + esc(project.name) : '') + ' · ' + esc(config.profile || 'default') + ' · ' + esc(config.model || 'default model') + '</div></div>'
    + '<div class="actions"><span class="pill ' + tone + '">' + esc(workerStateText(w)) + '</span>'
    + driverSwitch(Object.assign({}, w, { name: w.name || selectedWorker })) + pauseButton(Object.assign({}, w, { name: w.name || selectedWorker }))
    + '<button data-worker-configure="' + esc(w.name || selectedWorker) + '">Configure</button>'
    + '</div></div>'
    + '<div class="wstats">' + stat(openActive.length, 'active') + stat(completed, 'completed') + stat(alerts, 'alerts') + '</div>'
    + (w.waiting ? '<p class="warn">' + esc(w.waiting) + '</p>' : '')
    + (w.error ? '<p class="bad">' + esc(w.error) + '</p>' : '')
    + (data.configError ? '<p class="bad">Configuration: ' + esc(data.configError) + '</p>' : '')
    + '</div>'
    + '<div class="sx-tabs worker-tabs">' + [['overview', 'Overview'], ['activity', 'Activity']].map((tab) => '<button data-worker-tab="' + tab[0] + '" class="' + (workerTab === tab[0] ? 'on' : '') + '">' + tab[1] + '</button>').join('') + '</div>'
    + '<div data-wk-pane="overview"' + (workerTab !== 'activity' ? '' : ' hidden') + '>'
    + '<div class="worker-grid">'
    + '<div class="worker-panel"><h3>Assignments</h3>' + activeHtml + closedHtml + '</div>'
    + (workerSessionsPanel(w, project, team) || '<div class="worker-panel"><h3>Sessions</h3><p class="muted">No sessions yet.</p></div>')
    + '</div></div>'
    + '<div data-wk-pane="activity"' + (workerTab === 'activity' ? '' : ' hidden') + '>'
    + '<div class="worker-panel"><div class="section-head"><h3 style="margin:0">What happened</h3><div class="trail-filter">'
    + filters.map(([key, label]) => '<button data-worker-trail="' + key + '" class="' + (filter === key ? 'active' : '') + '">' + label + '</button>').join('')
    + '</div></div>'
    + '<p class="muted" style="font-size:12px;margin:0 0 8px">Sessions started and why, Slack messages carried, issues taken and handed off, and the worker starting or pausing: what the app did, not what the sessions wrote.</p>'
    + (trailHtml || '<p class="empty">Nothing for this filter.</p>')
    + '</div></div>';
}

function roleTitle(role) {
  return role === 'pm' ? 'Project Manager' : role === 'manager' ? 'Team Manager' : role === 'advisor' ? 'Advisor' : 'Contributor';
}

let settingsMounted = false;
/** A session stopped on a usage limit or a rejected key: say what the app does and offer a manual resume. */
function renderSessionAlert(run) {
  const box = $('sessionAlert');
  // A Project Manager session cut off mid-turn and not resumed yet: its own resume, right here.
  const resumed = run && snapshot.runs.some((other) => other.resumeOf === run.runId);
  if (run && run.kind === 'generic' && !run.live && run.outcome === 'interrupted' && !resumed) {
    box.hidden = false;
    box.innerHTML = '<div><strong>This conversation was cut off mid-turn.</strong> SoftDevry resumes interrupted sessions on its own when auto-resume is on (Settings → General); resume it now to continue exactly where it stopped. <span id="sessionAlertNote" class="muted"></span></div>'
      + '<button class="small" data-pm-resume="' + esc(run.runId) + '">Resume conversation</button>';
    return;
  }
  const error = run && run.apiError;
  const show = Boolean(error && (run.live || run.outcome === 'failed' || run.outcome === 'interrupted'));
  box.hidden = !show;
  if (!show) { box.innerHTML = ''; return; }
  const what = error.kind === 'auth' ? 'The provider rejected this session’s key (401).' : 'This session reached its provider limit.';
  const next = error.kind === 'limit' && run.live ? ' SoftDevry tries another account when one is available, or waits to retry.' : '';
  box.innerHTML = '<div><strong>' + esc(what) + '</strong>' + next
    + ' <span class="muted">' + esc(error.text.slice(0, 140)) + '</span><span id="sessionAlertNote" class="muted"></span></div>'
    + '<button class="small" data-recover-run="' + esc(run.runId) + '" data-recover-issue="' + esc(run.kind === 'generic' ? '' : run.issue) + '">Resume now on another account</button>';
}

function renderWorkspace() {
  const views = ['dashboardView', 'notificationsView', 'configView', 'settingsView', 'archiveView', 'meetingsView', 'weekView', 'subscriptionsView'];
  const hasSelection = currentView === 'workspace' && Boolean(selectedIssue || selectedRun.runId);
  const workerView = currentView === 'worker';
  for (const id of views) $(id).hidden = currentView !== id.replace('View', '');
  if (currentView === 'settings') {
    if (!settingsMounted && window.SettingsApp) {
      settingsMounted = true;
      window.SettingsApp.mount({ root: $('settingsApp'), api });
    }
  }
  $('workerView').hidden = !workerView;
  $('emptyView').hidden = !(currentView === 'workspace' && !hasSelection);
  $('workspaceHead').hidden = !hasSelection;
  const back = $('backToWorker');
  const backTo = backToWorker && (snapshot.workers || []).find((entry) => entry.name === backToWorker);
  // Always a way back: to the worker it was opened from, else to the project's overview.
  back.hidden = !hasSelection;
  if (backTo) { back.textContent = '← ' + (backTo.displayName || backTo.name); back.title = 'Back to ' + (backTo.displayName || backTo.name); }
  else { back.textContent = '← Overview'; back.title = 'Back to the project overview'; }
  $('terminalPanel').hidden = !hasSelection;
  $('pipelineStrip').hidden = !hasSelection || !selectedIssue;
  $('sessionList').hidden = !hasSelection;

  if (workerView && !(document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('inline-name') && $('workerView').contains(document.activeElement))) renderWorkerPage();
  if (currentView === 'workspace' && !hasSelection) {
    const project = activeProject();
    const work = project ? issuesOf(project).filter((issue) => issue.state !== 'CLOSED') : [];
    const liveRuns = project ? (snapshot.pmSessions || []).filter((run) => run.live && run.project === project.id) : [];
    $('emptyView').innerHTML = '<div class="overview"><h2>' + esc(project ? project.name : 'SoftDevry') + '</h2>'
      + '<p class="muted">' + (project ? esc(project.owner) + ' · ' : '') + 'Pick a worker on the left to see its work and sessions.</p>'
      + '<h3>Work in progress · ' + work.length + '</h3>' + (work.length ? '<div class="overview-cards">' + work.map(issueCard).join('') + '</div>' : '<p class="muted">No issue is being worked on.</p>')
      + (liveRuns.length ? '<h3>Live sessions · ' + liveRuns.length + '</h3>' + liveRuns.map((run) => '<div class="srow live" data-run-select="' + esc(run.runId) + '"><span class="wdot ' + liveDot(run) + '"></span><span class="sname">' + esc(run.issue) + '</span><span class="smeta"' + liveTitle(run) + '>' + esc(liveLabel(run)) + '</span><span></span>' + runModelChip(run) + '</div>').join('') : '')
      + '</div>';
  }

  const info = selectedIssue ? (snapshot.issues.find((issue) => issue.issue === selectedIssue) || { issue: selectedIssue, title: '', labels: [], tracked: true }) : null;
  const project = info ? projectForIssue(info.issue) : activeProject();
  const meta = info ? issueMeta(info) : null;
  const pmRun = selectedRun.runId && !info ? runById(selectedRun.runId) : null;

  if (meta) {
    const parts = issueParts(info.issue);
    $('workspaceTitle').textContent = (parts ? '#' + parts.number + ' ' : '') + (info.title || info.issue);
    const worker = workerOfIssue(info.issue);
    $('workspaceSubtitle').textContent = (info.type ? info.type + ' · ' : '') + (parts ? parts.owner + '/' + parts.repo : '') + (meta.stage ? ' · ' + meta.stage : '')
      + (worker ? ' · ' + (worker.displayName || worker.name) : ' · manual') + (meta.detail ? ' · ' + meta.detail : '');
    const latestOfIssue = runsFor(info.issue).slice().sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
    if (latestOfIssue) $('workspaceSubtitle').textContent += ' · ' + runModelLabel(latestOfIssue);
    $('liveBadge').textContent = meta.state;
    $('liveBadge').className = 'pill ' + meta.tone;
  } else if (pmRun) {
    $('workspaceTitle').textContent = pmRun.issue;
    $('workspaceSubtitle').textContent = (/^Try · /.test(pmRun.issue) ? 'Try-out session' : /^Meeting · /.test(pmRun.issue) ? 'Meeting session' : 'Project manager session') + (pmRun.project ? ' · ' + ((projectById(pmRun.project) || {}).name || pmRun.project) : '') + ' · ' + runModelLabel(pmRun) + ' · ' + (pmRun.live ? liveLabel(pmRun) : 'ended');
    $('liveBadge').textContent = pmRun.live ? liveLabel(pmRun) : 'ended';
    $('liveBadge').className = 'pill ' + (pmRun.live ? 'ok' : 'muted');
  } else {
    $('workspaceTitle').textContent = project ? project.name : 'Workspace';
    $('workspaceSubtitle').textContent = project ? project.owner + ' · select an issue or session.' : 'Select an issue or session.';
    $('liveBadge').textContent = '—';
    $('liveBadge').className = 'pill';
  }

  $('issueToggleWrap').hidden = !info;
  $('issueLink').hidden = !meta;
  if (meta) $('issueLink').href = issueUrl(info.issue);
  renderWorkspacePulls(info);
  $('issueToggle').checked = info ? issueOn(info) : false;
  $('issueToggle').disabled = !info || Boolean(meta && (meta.closed || meta.humanReview));
  $('issueToggleWrap').title = $('issueToggle').disabled && meta ? (meta.closed ? 'This issue is closed: nothing left to follow.' : 'This issue is in human review: a person decides what happens next.') : "On: automatically continue/resume this issue's current stage. Off: let the current step finish and start no next stage.";
  $('forceStop').hidden = !info;
  $('forceStop').disabled = !info || !meta || !meta.working;
  $('forceStop').title = $('forceStop').disabled ? 'No session is running for this issue' : 'Stop the running session now';
  $('trackIssue').hidden = !info;
  $('trackIssue').textContent = info && info.tracked === false ? 'Track' : 'Untrack';
  $('sessionSettings').hidden = !info;
  const interrupted = Boolean(meta && meta.status === 'interrupted');
  const issueRuns = info
    ? runsFor(info.issue).filter((run) => run.kind !== 'generic').sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    : [];
  const latestRun = issueRuns[0];
  renderSessionAlert(info ? latestRun : pmRun);
  const resumable = Boolean(
    latestRun && !latestRun.live && ['failed', 'stopped', 'interrupted'].includes(latestRun.outcome),
  );
  const canResume = interrupted || Boolean(meta && meta.status === 'paused' && resumable);
  $('resumeRun').hidden = !canResume;
  $('restartStage').hidden = !canResume;
  $('continueIssue').hidden = !(meta && meta.status === 'paused');
  $('openStage').hidden = !(meta && meta.status === 'awaiting-you');
  $('openStage').textContent = meta && meta.stage ? 'Open ' + meta.stage : 'Open stage';

  renderTermTabs();
  renderPipeline(info);
  appendPmChips(info);
  renderSessions(info);
  renderTerminal();
}

function renderDashboard() {
  const key = JSON.stringify({
    usage: snapshot.usage ? Object.assign({}, snapshot.usage, { charts: undefined }) : null,
    live: snapshot.runs.filter((run) => run.live).map((run) => run.runId),
    issues: snapshot.issues.length,
    pulls: snapshot.pullsAt,
    minute: Math.floor(Date.now() / 60000),
    dash: dashboardDays + '|' + dashboardRepo + '|' + dashboardTab + '|' + dashboardActor + '|' + dashboardMetric,
    metrics: metricsData ? metricsData.at : null,
  });
  if (key === dashboardKey && dashboardHtml && $('dashboardView')) return;
  const live = snapshot.runs.filter((run) => run.live).length;
  const workersRunning = snapshot.workers.filter((worker) => worker.status === 'running').length;
  const openIssues = snapshot.issues.filter((issue) => !issueMeta(issue).closed);
  const humanReview = openIssues.filter((issue) => issueMeta(issue).humanReview).length;
  const needs = openIssues.filter((issue) => issueMeta(issue).needsHuman && waitsOnYou(issue)).length;
  const openPulls = new Map();
  for (const view of Object.values(snapshot.pulls || {})) {
    for (const pull of (view && view.pullRequests) || []) {
      if (pull.state === 'OPEN') openPulls.set(pull.url || String(pull.number), pull);
    }
  }
  const prsReady = [...openPulls.values()].filter((pull) => pull.readiness && pull.readiness.ready).length;
  const followUpsOpen = [...openPulls.values()].reduce((sum, pull) => sum + ((pull.followUps && pull.followUps.unticked) || 0), 0);
  const closed = snapshot.issues.filter((issue) => issue.state === 'CLOSED').length;
  const usage = snapshot.usage || {};
  const zero = {
    runs: 0, totalTokens: 0, costUsd: 0, reportedCostUsd: 0,
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
  };
  const today = usage.today || zero;
  const month = usage.month || zero;
  const totals = usage.totals || zero;
  const budget = usage.budget || { settings: {}, exceeded: false };
  const limits = [];
  if (budget.settings && budget.settings.dailyUsd) limits.push('daily ' + usdText(budget.settings.dailyUsd));
  if (budget.settings && budget.settings.dailyTokens) limits.push('daily ' + tokenText(budget.settings.dailyTokens) + ' tokens');
  if (budget.settings && budget.settings.monthlyUsd) limits.push('monthly ' + usdText(budget.settings.monthlyUsd));
  if (budget.settings && budget.settings.monthlyTokens) limits.push('monthly ' + tokenText(budget.settings.monthlyTokens) + ' tokens');
  const budgetText = budget.exceeded ? budget.reason : limits.length ? 'Within ' + limits.join(' · ') : 'No limits configured.';
  const costBasis = usage.costBasis || 'reported';
  const costNote = costBasis === 'priced'
    ? 'Computed from the model prices in Settings.'
    : costBasis === 'mixed'
      ? 'Some models use prices from Settings; the rest use the cost reported by Claude Code.'
      : 'Claude Code reported this estimate. Add model prices in Settings to compute it from tokens.';
  const costHelp = 'Computed from pricing.json when a model has rates; otherwise from the cost the provider reported.';
  const m = metricsData;
  const mins = (value) => value >= 60 ? (value / 60).toFixed(1) + ' h' : Math.round(value) + ' min';
  const hours = (value) => value >= 24 ? (value / 24).toFixed(1) + ' d' : value.toFixed(1) + ' h';
  const pct = (value) => Math.round(value * 100) + '%';
  const metricStats = m ? [
    { label: 'Sessions · ' + dashboardDays + 'd', value: m.sessions.total },
    { label: 'Completed · ' + dashboardDays + 'd', value: m.completions.total },
    { label: 'Median cycle', value: m.cycle.count ? hours(m.cycle.medianHours) : '—' },
    { label: 'Median stage', value: m.stage.count ? mins(m.stage.medianMinutes) : '—' },
    { label: 'Failure rate', value: m.quality.total ? pct(m.quality.failureRate) : '—' },
    { label: 'Handed off', value: m.quality.total ? pct(m.quality.handedOff / m.quality.total) : '—' },
    { label: 'Queue wait', value: m.queue.count ? mins(m.queue.medianMinutes) : '—' },
    { label: 'Handoff lag', value: m.handoff.count ? Math.round(m.handoff.medianSeconds) + ' s' : '—' },
  ] : [];
  const usageDetails = (title, content) => '<details class="usage-details"><summary>' + esc(title) + '</summary>' + content + '</details>';
  const charts = usage.charts || {};
  const chartCard = (title, svg) => svg ? '<div class="chart-card"><h4>' + esc(title) + '</h4>' + svg + '</div>' : '';
  // One KPI over the selected days: a proper chart with an axis and a tooltip per day, chosen from a list.
  const METRIC_CHOICES = [
    ['completed', 'Issues completed'],
    ['sessions', 'Sessions started'],
    ['cycle', 'Median cycle time'],
    ['stage', 'Median stage time'],
    ['failure', 'Failure rate'],
    ['handed', 'Handed off'],
    ['queue', 'Queue wait'],
    ['handoff', 'Handoff lag'],
  ];
  const metricSeries = (() => {
    const history = (m && m.history) || [];
    const formats = { completed: (value) => String(Math.round(value)), sessions: (value) => String(Math.round(value)), cycle: hours, stage: mins, failure: pct, handed: pct, queue: mins, handoff: (value) => Math.round(value) + ' s' };
    const pick = {
      completed: (row) => row.completed,
      sessions: (row) => row.sessions,
      cycle: (row) => row.medianCycleHours || null,
      stage: (row) => row.medianStageMinutes || null,
      failure: (row) => (row.ended ? row.failureRate : null),
      handed: (row) => (row.ended ? row.handedOff / row.ended : null),
      queue: (row) => row.medianQueueMinutes || null,
      handoff: (row) => row.medianHandoffSeconds || null,
    };
    const key = pick[dashboardMetric] ? dashboardMetric : 'completed';
    return {
      key,
      label: (METRIC_CHOICES.find(([id]) => id === key) || METRIC_CHOICES[0])[1],
      format: formats[key] || String,
      days: history.map((row) => row.day),
      values: history.map(pick[key]),
    };
  })();
  const metricHistorySvg = (() => {
    const values = metricSeries.values;
    const finite = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
    if (!finite.length) return '<div class="chart-empty">No days recorded in this range.</div>';
    const width = 1000, height = 280, left = 66, right = 16, top = 18, bottom = 36;
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;
    const base = top + plotHeight;
    const max = Math.max(...finite) || 1;
    const x = (index) => left + (values.length <= 1 ? plotWidth / 2 : (plotWidth * index) / (values.length - 1));
    const y = (value) => base - (Math.max(0, value) / max) * plotHeight;
    const ticks = [0, 0.5, 1].map((fraction) => {
      const at = base - plotHeight * fraction;
      return '<line x1="' + left + '" y1="' + at.toFixed(1) + '" x2="' + (width - right) + '" y2="' + at.toFixed(1) + '" class="chart-grid"></line>'
        + '<text x="' + (left - 8) + '" y="' + at.toFixed(1) + '" text-anchor="end" dominant-baseline="middle" class="chart-axis">' + esc(metricSeries.format(max * fraction)) + '</text>';
    }).join('');
    let line = '';
    let area = '';
    let segment = [];
    const closeSegment = () => {
      if (!segment.length) return;
      const first = segment[0];
      const last = segment[segment.length - 1];
      area += 'M' + first[0].toFixed(1) + ',' + base + ' L' + segment.map((point) => point[0].toFixed(1) + ',' + point[1].toFixed(1)).join(' L') + ' L' + last[0].toFixed(1) + ',' + base + ' Z';
      segment = [];
    };
    let open = false;
    values.forEach((value, index) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) { closeSegment(); open = false; return; }
      const point = [x(index), y(value)];
      line += (open ? ' L' : ' M') + point[0].toFixed(1) + ',' + point[1].toFixed(1);
      open = true;
      segment.push(point);
    });
    closeSegment();
    const step = Math.max(1, Math.ceil(values.length / 8));
    const shownLabels = new Set();
    for (let index = 0; index < values.length; index += step) shownLabels.add(index);
    shownLabels.add(values.length - 1);
    // A label just before the last one would collide with it; the last one anchors at the right edge so it is not cut.
    for (const index of [...shownLabels]) {
      if (index !== values.length - 1 && values.length - 1 - index < Math.max(1, Math.round(values.length / 16))) shownLabels.delete(index);
    }
    const xLabels = values.map((_, index) => (shownLabels.has(index)
      ? '<text x="' + x(index).toFixed(1) + '" y="' + (height - 8) + '" text-anchor="' + (index === 0 ? 'start' : index === values.length - 1 ? 'end' : 'middle') + '" class="chart-axis">' + esc(metricSeries.days[index].slice(5)) + '</text>'
      : '')).join('');
    const slot = values.length <= 1 ? plotWidth : plotWidth / (values.length - 1);
    const hits = values.map((value, index) => (typeof value === 'number' && Number.isFinite(value)
      ? '<rect class="metric-hit" x="' + (x(index) - slot / 2).toFixed(1) + '" y="' + top + '" width="' + slot.toFixed(1) + '" height="' + plotHeight + '" data-tip="'
        + esc(metricSeries.days[index] + ' · ' + metricSeries.label + ': ' + metricSeries.format(value)) + '"></rect>'
      : '')).join('');
    return '<svg viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="' + esc(metricSeries.label) + ' over time" class="chart chart-line-svg">'
      + ticks + '<path class="metric-area" d="' + area + '"></path><path class="metric-line" d="' + line + '"></path>' + hits + xLabels + '</svg>';
  })();
  const metricCard = '<div class="chart-card chart-wide"><div class="chart-head"><h4>Metric over time</h4>'
    + '<select id="dashMetric">' + METRIC_CHOICES.map(([id, label]) => '<option value="' + id + '"' + (id === metricSeries.key ? ' selected' : '') + '>' + esc(label) + '</option>').join('') + '</select></div>'
    + metricHistorySvg + '</div>';
  const scorecard = (m && m.scorecard) || [];
  const scorecardCard = scorecard.length
    ? '<div class="chart-card"><h4>Model scorecard · stage × model</h4>'
      + '<p class="muted" style="font-size:11px;margin:0 0 8px">How the sessions that ran a stage on each provider and model ended. “Handed off” means the stage finished its handoff, not that a review passed; compare rows within the same stage, and read small samples with care.</p>'
      + '<div class="table-wrap"><table><thead><tr><th>Stage</th><th>Provider · model</th><th>Runs</th><th>Handed off</th><th>Needs you</th><th>Failed</th><th>Median time</th></tr></thead><tbody>'
      + scorecard.map((row) => '<tr><td><strong>' + esc(row.stage) + '</strong></td><td>' + esc((row.profile || '—') + (row.model ? ' · ' + row.model : ' · model not recorded')) + '</td>'
        + '<td>' + row.runs + '</td><td>' + pct(row.handedOff / row.runs) + '</td><td>' + pct(row.needsHuman / row.runs) + '</td><td>' + pct(row.failed / row.runs) + '</td><td>' + mins(row.medianMinutes) + '</td></tr>').join('')
      + '</tbody></table></div></div>'
    : '';
  const usageTable = (rows, key, title, limit) => {
    const shown = (rows || []).slice(0, limit);
    const labelOf = (row) => key === 'model' && row.provider ? row.provider + ' · ' + row.model : row[key];
    return '<div class="table-wrap"><table><thead><tr><th>' + esc(title) + '</th><th>Records</th><th>Input</th><th>Output</th><th>Cache</th><th>Total</th><th>Cost <span class="help" title="' + esc(costHelp) + '">?</span></th></tr></thead><tbody>'
      + (shown.length
        ? shown.map((row) => '<tr><td>' + esc(labelOf(row)) + '</td><td>' + esc(row.runs) + '</td><td>' + esc(tokenText(row.inputTokens)) + '</td><td>' + esc(tokenText(row.outputTokens)) + '</td><td>' + esc(tokenText((row.cacheReadTokens || 0) + (row.cacheCreationTokens || 0))) + '</td><td>' + esc(tokenText(row.totalTokens)) + '</td><td>' + esc(usdText(row.costUsd)) + '</td></tr>').join('')
        : '<tr><td colspan="7" class="empty">No recorded usage yet.</td></tr>')
      + '</tbody></table></div>';
  };
  const reposForFilter = [...new Set(projects().flatMap((project) => project.repos || []).map((repo) => repoShortName(repo)))].sort();
  const filters = '<div class="dash-filters"><label>Range <select id="dashDays">'
    + [7, 14, 30, 90].map((value) => '<option value="' + value + '"' + (value === dashboardDays ? ' selected' : '') + '>' + value + ' days</option>').join('')
    + '</select></label><label>Repository <select id="dashRepo"><option value="">all repositories</option>'
    + reposForFilter.map((repo) => '<option' + (repo === dashboardRepo ? ' selected' : '') + '>' + esc(repo) + '</option>').join('')
    + '</select></label>' + (metricsError ? '<span class="bad">' + esc(metricsError) + '</span>' : '') + '</div>';
  const mcharts = (m && m.charts) || {};
  const tile = (stat) => '<div class="stat' + (stat.tone ? ' ' + stat.tone : '') + '"><div class="label">' + esc(stat.label) + '</div><div class="value">' + esc(stat.value) + '</div>'
    + (stat.sub ? '<div class="stat-sub"' + (stat.subTitle ? ' title="' + esc(stat.subTitle) + '"' : '') + '>' + esc(stat.sub) + (stat.subTitle ? ' <span class="help">?</span>' : '') + '</div>' : '') + '</div>';
  const tiles = (list) => '<div class="dash">' + list.map(tile).join('') + '</div>';
  const section = (title, hint, body) => '<section class="dash-section"><header><h3>' + esc(title) + '</h3>' + (hint ? '<span class="muted">' + esc(hint) + '</span>' : '') + '</header>' + body + '</section>';
  const liveRuns = snapshot.runs.filter((run) => run.live);
  const liveTable = '<div class="table-wrap"><table><thead><tr><th>Issue / session</th><th>Project</th><th>Stage</th><th>Kind</th><th>Started</th><th>State</th></tr></thead><tbody>'
    + (liveRuns.length
      ? liveRuns.map((run) => '<tr><td>' + esc(run.issue) + '</td><td>' + esc(run.project || '') + '</td><td>' + esc(run.stage || '—') + '</td><td>' + esc(run.kind) + '</td><td>' + esc(when(run.startedAt)) + '</td><td class="ok">live</td></tr>').join('')
      : '<tr><td colspan="6" class="empty">No live sessions.</td></tr>')
    + '</tbody></table></div>';
  const meter = (label, used, limit, text) => {
    const fraction = limit > 0 ? Math.min(1, used / limit) : 0;
    const tone = fraction >= 1 ? 'bad' : fraction >= 0.8 ? 'warn' : '';
    return '<div class="sx-meter"><div class="sx-meterhead"><span>' + esc(label) + '</span><span>' + esc(text) + '</span></div><div class="sx-track"><div class="sx-fill ' + tone + '" style="width:' + Math.round(fraction * 100) + '%"></div></div></div>';
  };
  const bs = budget.settings || {};
  const meters = [
    bs.dailyUsd ? meter('Daily cost', today.costUsd, bs.dailyUsd, usdText(today.costUsd) + ' of ' + usdText(bs.dailyUsd)) : '',
    bs.dailyTokens ? meter('Daily tokens', today.totalTokens, bs.dailyTokens, tokenText(today.totalTokens) + ' of ' + tokenText(bs.dailyTokens)) : '',
    bs.monthlyUsd ? meter('Monthly cost', month.costUsd, bs.monthlyUsd, usdText(month.costUsd) + ' of ' + usdText(bs.monthlyUsd)) : '',
    bs.monthlyTokens ? meter('Monthly tokens', month.totalTokens, bs.monthlyTokens, tokenText(month.totalTokens) + ' of ' + tokenText(bs.monthlyTokens)) : '',
  ].join('');
  const budgetCard = '<div class="config-card"><h3>Usage budget</h3>'
    + (meters ? '<div class="sx-balance">' + meters + '</div>' : '')
    + '<p class="' + (budget.exceeded ? 'bad' : limits.length ? 'ok' : 'muted') + '">' + esc(budgetText) + '</p>'
    + (budget.exceeded ? '<p class="muted">New stages are deferred while the limit is reached; sessions already running finish.</p>' : '')
    + '<p class="muted">All time: ' + esc(usageText(totals)) + '</p>'
    + '<div class="actions"><button data-view="subscriptions">Subscriptions and budget</button></div></div>';
  const attention = [
    needs ? needs + ' waiting on you' : '',
    budget.exceeded ? 'budget reached' : '',
  ].filter(Boolean);
  const attentionBar = attention.length
    ? '<div class="dash-attn warn">Needs you: ' + attention.map((text) => '<strong>' + esc(text) + '</strong>').join(' · ') + '</div>'
    : '<div class="dash-attn ok">Nothing is waiting for you.</div>';
  const pick = (labels) => metricStats.filter((stat) => labels.some((label) => stat.label.startsWith(label)));
  const factoryTiles = [
    { label: 'Projects', value: projects().length },
    { label: 'Workers running', value: workersRunning + ' / ' + snapshot.workers.length, tone: workersRunning ? 'ok' : '' },
    { label: 'Live sessions', value: live, tone: live ? 'ok' : '' },
    { label: 'Needs attention', value: needs, tone: needs ? 'bad' : '' },
    { label: 'Ready for review', value: humanReview, tone: humanReview ? 'warn' : '' },
    { label: 'PRs ready', value: snapshot.pullsAt ? prsReady : '—' },
    { label: 'Follow-ups open', value: snapshot.pullsAt ? followUpsOpen : '—' },
  ];
  const spendTiles = [
    { label: 'Today tokens', value: tokenText(today.totalTokens) },
    { label: 'Today cost', value: usdText(today.costUsd) },
    { label: 'Month cost', value: usdText(month.costUsd) },
  ];
  const overview = attentionBar
    + section('Factory now', 'live from the owner and workers', tiles(factoryTiles))
    + section('Spend', 'today and this month', tiles(spendTiles) + (meters || budget.exceeded ? budgetCard : ''))
    + (m ? section('Delivery snapshot', 'last ' + dashboardDays + ' days', tiles(pick(['Completed', 'Median cycle', 'Failure rate']))) : '')
    + section('Live sessions', liveRuns.length + ' running', liveTable);
  const delivery = filters
    + (m
      ? tiles(metricStats)
        + '<div class="chart-grid">'
        + metricCard
        + chartCard('Sessions started & issues completed', mcharts.throughput)
        + chartCard('Median stage duration', mcharts.stageDurations)
        + chartCard('Issues completed by repository', mcharts.repoThroughput)
        + chartCard('Session outcomes', mcharts.quality)
        + '</div>'
        + scorecardCard
      : '<p class="muted">Loading delivery metrics…</p>');
  const spend = tiles(spendTiles.concat([{ label: 'All-time cost', value: usdText(totals.costUsd) }]))
    + '<div class="chart-grid">'
    + chartCard('Daily estimated cost', charts.dailyCost)
    + chartCard('Daily tokens', charts.dailyTokens)
    + chartCard('Cost by model', charts.byModel)
    + chartCard('Cost by stage', charts.byStage)
    + '</div>'
    + budgetCard
    + '<p class="muted" style="font-size:11px">Stage runs report a result line; planner rounds use the price book; ended PM/interactive sessions are read from their Claude transcript cost-state. Live sessions show usage when they end. Days are UTC. ' + esc(costNote) + ' <code>softdev usage --backfill</code> fills tokens for older headless runs. Every record, for an audit: <code>softdev usage --ledger --csv</code>.</p>'
    + usageDetails('Usage by day', usageTable(usage.byDay, 'day', 'Day (UTC)', 14))
    + usageDetails('Usage by model', usageTable(usage.byModel, 'model', 'Model'))
    + usageDetails('Usage by stage', usageTable(usage.byStage, 'stage', 'Stage'))
    + usageDetails('Usage by subscription', usageTable(usage.bySubscription || [], 'subscription', 'Provider · account'))
    + usageDetails('Usage by worker', usageTable((usage.byWorker || []).map((row) => { const worker = (snapshot.workers || []).find((entry) => entry.name === row.worker); return Object.assign({}, row, { worker: worker ? (worker.displayName || worker.name) : row.worker }); }), 'worker', 'Worker'))
    + usageDetails('Usage by issue', usageTable(usage.byIssue, 'issue', 'Issue', 10));
  const actors = [...new Set(snapshot.events.map((event) => event.actor).filter(Boolean))].sort();
  const shownEvents = snapshot.events.filter((event) => !dashboardActor || event.actor === dashboardActor);
  const activity = section('Live sessions', liveRuns.length + ' running', liveTable)
    + section('Audit events', 'newest first',
      '<div class="dash-filters"><label>Who <select id="dashActor"><option value="">everyone</option>'
      + actors.map((actor) => '<option value="' + esc(actor) + '"' + (actor === dashboardActor ? ' selected' : '') + '>' + esc(actorLabel(actor)) + '</option>').join('')
      + '</select></label><span class="muted">' + shownEvents.length + ' events</span></div>'
      + '<p class="muted ev-legend">You: a press in this console · App: the app itself · Worker: a worker process · Planner: choosing the next issue. Hover a line for the name it was recorded under.</p>'
      + '<div class="table-wrap"><table><thead><tr><th>Time</th><th>Who</th><th>What happened</th><th>Where</th><th>Detail</th></tr></thead><tbody id="events">'
      + (shownEvents.length ? shownEvents.slice().reverse().slice(0, 60).map(eventRow).join('') : '<tr><td colspan="5" class="empty">No audit events.</td></tr>')
      + '</tbody></table></div>');
  const dashTabs = [['overview', 'Overview'], ['delivery', 'Delivery'], ['spend', 'Spend'], ['activity', 'Activity']];
  const tabBar = '<div class="sx-tabs">' + dashTabs.map(([id, label]) => '<button data-dash-tab="' + id + '" class="' + (dashboardTab === id ? 'on' : '') + '">' + label + (id === 'activity' && live ? ' <span class="pill ok">' + live + ' live</span>' : '') + '</button>').join('') + '</div>';
  const body = dashboardTab === 'delivery' ? delivery : dashboardTab === 'spend' ? spend : dashboardTab === 'activity' ? activity : overview;
  const html = '<h2 style="margin-top:0">Factory dashboard</h2><p class="muted">Live state from the owner, workers and journal.</p>' + tabBar + '<div class="dash-body">' + body + '</div>';
  $('dashboardView').innerHTML = html;
  dashboardKey = key;
  dashboardHtml = html;
}

function notifSymbol(kind) {
  if (kind === 'blocked' || kind === 'interrupted' || kind === 'invalid') return 'i-alert';
  if (kind === 'test') return 'i-inbox';
  return 'i-bell';
}

function notifDay(iso) {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
}

function notifKindLabel(kind) {
  if (kind === 'human-review') return 'Ready for review';
  if (kind === 'blocked') return 'Waiting';
  return String(kind).replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

let notifOpenGroups = new Set();

/** One notification row; a group head carries the count and acts on the whole group (mark read, delete). */
function notifRow(item, options) {
  const opts = options || {};
  const kind = String(item.kind || 'test');
  const tone = kind === 'human-review' ? 'review' : kind === 'blocked' || kind === 'interrupted' || kind === 'invalid' ? 'bad' : kind === 'budget' ? 'warn' : 'muted';
  const unread = opts.unread !== undefined ? opts.unread : item.read !== true;
  const ids = opts.ids || item.id;
  const shortTime = new Date(item.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return '<div class="nrow kind-' + esc(kind.replace(/[^a-z-]/g, '')) + (unread ? ' unread' : '') + (opts.nested ? ' nested' : '') + '" title="' + esc((item.title ? item.title + ' — ' : '') + item.message) + '">'
    + '<span class="nicon ' + tone + '"><svg class="ico"><use href="#' + notifSymbol(kind) + '"></use></svg></span>'
    + '<span class="ntext"><span class="ntitle">' + esc(item.title || item.issue || notifKindLabel(kind)) + '</span><span class="nmsg">' + slackHtml(plainStage(item.message).replace(/needs-human/g, 'waiting')) + '</span></span>'
    + (opts.count ? '<button class="ncount" data-notif-group="' + esc(item.issue || item.id) + '" title="' + (opts.open ? 'Hide' : 'Show') + ' the ' + opts.count + ' earlier ones">+' + opts.count + '</button>' : '<span></span>')
    + (item.issue ? '<code class="nsrc">' + esc(item.issue) + '</code>' : '<span class="nsrc"></span>')
    + '<span class="ntime">' + esc(shortTime) + '</span>'
    + '<span class="nact">'
    + (item.issue ? '<button class="icon-btn" data-notification-issue="' + esc(item.issue) + '" title="Open in SoftDevry"><svg class="ico"><use href="#i-eye"></use></svg></button>' : '')
    + (item.url ? '<a class="icon-btn" href="' + esc(item.url) + '" target="_blank" rel="noreferrer" title="Open on GitHub"><svg class="ico"><use href="#i-external"></use></svg></a>' : '')
    + (unread
      ? '<button class="icon-btn" data-notification-read="' + esc(ids) + '" title="Mark read"><svg class="ico"><use href="#i-check"></use></svg></button>'
      : '<button class="icon-btn" data-notification-unread="' + esc(item.id) + '" title="Mark unread"><svg class="ico"><use href="#i-bell"></use></svg></button>')
    + '<button class="icon-btn" data-notification-delete="' + esc(ids) + '" title="Delete"><svg class="ico"><use href="#i-trash"></use></svg></button>'
    + '</span></div>';
}

function renderNotifications() {
  const data = snapshot.notifications || { items: [], unread: 0 };
  const items = data.items || [];
  const badge = $('notifBadge');
  if (badge) {
    badge.hidden = data.unread === 0;
    badge.textContent = data.unread > 99 ? '99+' : String(data.unread);
  }
  const focused = document.activeElement;
  if (focused && focused.tagName && ['INPUT', 'TEXTAREA', 'SELECT'].includes(focused.tagName) && $('notificationsView').contains(focused)) return;
  const tone = (kind) => kind === 'human-review' ? 'review' : kind === 'blocked' || kind === 'interrupted' || kind === 'invalid' ? 'bad' : kind === 'budget' ? 'warn' : 'muted';
  const webhookSet = Boolean(notificationSettings.slackWebhook);
  const slackOn = notificationSettings.enabled !== false && webhookSet;
  const eventRows = [
    ['notifHuman', 'onHumanReview', 'Ready for review', 'An item is ready for review.'],
    ['notifBlocked', 'onBlocked', 'Waiting for a person', 'A session needs an answer or a decision from you.'],
    ['notifInterrupted', 'onInterrupted', 'Interrupted', 'A session stopped unexpectedly and could not resume itself.'],
    ['notifPaused', 'onPaused', 'Paused', 'An issue or worker was paused.'],
    ['notifInvalid', 'onInvalid', 'Invalid labels', 'An issue has conflicting or missing stage labels.'],
    ['notifBudget', 'onBudget', 'Budget reached', 'A usage limit deferred new stages.'],
  ];
  const rules = '<div class="notif-rules">'
    + '<div class="config-card"><h3>Slack delivery <span class="pill ' + (slackOn ? 'ok' : 'warn') + '">' + (slackOn ? 'active' : webhookSet ? 'switched off' : 'no webhook') + '</span></h3>'
    + '<p class="muted">The inbox always records events. A webhook also sends them to Slack. Use a private channel: messages include issue titles and links.</p>'
    + '<label class="check"><input id="notifEnabled" type="checkbox"' + (notificationSettings.enabled === false ? '' : ' checked') + '> Send to Slack when a webhook is configured</label>'
    + '<label>Slack webhook URL<input id="notifWebhook" type="url" placeholder="https://hooks.slack.com/services/…" value="' + esc(notificationSettings.slackWebhook || '') + '"></label>'
    + '<div class="actions"><button id="testNotifications">Send a test</button></div></div>'
    + '<div class="config-card"><h3>Events that notify you</h3><div class="notif-events">'
    + eventRows.map((row) => '<label class="notif-event"><input id="' + row[0] + '" type="checkbox"' + notifChecked(row[1]) + '><span><strong>' + esc(row[2]) + '</strong><span class="muted">' + esc(row[3]) + '</span></span></label>').join('')
    + '</div></div>'
    + '<div class="actions"><button id="saveNotifications" class="primary">Save notifications</button><span id="notifProblem" class="muted"></span></div>'
    + '<div class="config-card"><h3>Founders and escalations</h3>'
    + '<p class="muted">Who the Project Manager asks in the escalations channel (the company’s rule). It mentions them by name, so Slack notifies them; an answer in the question’s thread goes back to it. Who they are is the company’s record (Notion, People); here only how to reach them in Slack.</p>'
    + '<label>Escalations channel (Slack id)<input id="peopleChannel" placeholder="C0123456789" value="' + esc(peopleSettings.escalationsChannel || '') + '"></label>'
    + '<div class="people-rows">' + (peopleSettings.people || []).concat([{ name: '', slackUserId: '', role: '' }]).map((person, index) => '<div class="form-row" data-person-row="' + index + '"><label>Name<input data-person="name" value="' + esc(person.name || '') + '" placeholder="Alex"></label><label>Role<input data-person="role" value="' + esc(person.role || '') + '" placeholder="Founder"></label><label>Slack member id<input data-person="slackUserId" value="' + esc(person.slackUserId || '') + '" placeholder="U0123456789"></label></div>').join('') + '</div>'
    + '<p class="muted" style="font-size:11px">A member id is on their Slack profile: ⋮ → Copy member ID. Leave a row empty to remove it. The app must be in the escalations channel (/invite).</p>'
    + '<label>Files only the founders decide on <span class="muted">(one pattern a line; a pull request that changes one waits for a founder before the Team Manager reviews it)</span><textarea id="peopleGate" rows="7">' + esc((peopleSettings.gate || peopleSettings.defaultGate || []).join('\\n')) + '</textarea></label>'
    + '<div class="actions"><button id="savePeople" class="primary">Save</button><span id="peopleProblem" class="muted"></span></div></div>'
    + '</div>';
  const kinds = [...new Set(items.map((item) => String(item.kind || 'test')))];
  const count = (kind) => items.filter((item) => kind === 'all' || String(item.kind || 'test') === kind).length;
  const activeFilter = notifFilter === 'all' || kinds.includes(notifFilter) ? notifFilter : 'all';
  const visible = items.filter((item) => (activeFilter === 'all' || String(item.kind || 'test') === activeFilter) && (!notifUnreadOnly || item.read !== true));
  // One row per issue (its latest notification) with a count; the others open under it.
  const groups = [];
  const byKey = new Map();
  for (const item of visible) {
    const key = item.issue || ('id:' + item.id);
    if (byKey.has(key)) byKey.get(key).more.push(item);
    else { const group = { item, more: [] }; byKey.set(key, group); groups.push(group); }
  }
  let list = '';
  let lastDay = '';
  for (const group of groups) {
    const item = group.item;
    const ids = [item].concat(group.more).map((entry) => entry.id).join(',');
    const anyUnread = [item].concat(group.more).some((entry) => entry.read !== true);
    const open = notifOpenGroups.has(item.issue || item.id);
    const day = notifDay(item.at);
    if (day !== lastDay) {
      lastDay = day;
      list += '<div class="nday">' + esc(day) + '</div>';
    }
    list += notifRow(item, { count: group.more.length, ids, unread: anyUnread, open });
    if (open) list += group.more.map((entry) => notifRow(entry, { nested: true })).join('');
  }
  const chips = ['all'].concat(kinds).map((kind) => '<button data-notif-filter="' + esc(kind) + '" class="chip' + (kind === activeFilter ? ' on' : '') + '">' + esc(kind === 'all' ? 'All' : notifKindLabel(kind)) + ' <span class="count">' + count(kind) + '</span></button>').join('');
  const toolbar = '<div class="ntool">' + (items.length ? chips : '')
    + '<span class="spacer"></span>'
    + '<label class="check"><input id="notifUnreadOnly" type="checkbox"' + (notifUnreadOnly ? ' checked' : '') + '> Unread only</label>'
    + '<button id="markNotificationsRead" class="icon-btn" title="Mark all read"' + (data.unread ? '' : ' disabled') + '><svg class="ico"><use href="#i-check"></use></svg></button>'
    + '<button id="clearReadNotifications" class="icon-btn" title="Delete the read ones"' + (items.some((item) => item.read) ? '' : ' disabled') + '><svg class="ico"><use href="#i-trash"></use></svg></button></div>';
  const waitingCard = escalationsWaiting.length
    ? '<div class="config-card waiting-you"><h3>Waiting for you · ' + escalationsWaiting.length + '</h3>'
      + escalationsWaiting.map((entry) => '<div class="waiting-row"><div><strong>' + esc(entry.who) + '</strong>' + (entry.issue ? ' <code>' + esc(entry.issue) + '</code>' : '') + ' <span class="muted">' + esc(when(entry.at)) + '</span><div>' + slackHtml(entry.text) + '</div></div><a class="slack-answer" href="' + esc(entry.link) + '" target="_blank" rel="noopener" title="' + (entry.ts ? 'Opens the message in Slack: answer in its thread, or react ✅ / ❌' : 'Opens the issue: its latest comment has the steps') + '">' + (entry.ts ? 'Answer in Slack' : 'Open the issue') + ' <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M14 3h7v7h-2V6.4l-8.3 8.3-1.4-1.4L17.6 5H14V3zM5 5h6v2H5v12h12v-6h2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/></svg></a></div>').join('')
      + '<p class="muted" style="font-size:11px">Answer in the question’s thread: the answer goes back to whoever asked.</p></div>'
    : '';
  const inbox = waitingCard + toolbar
    + (visible.length ? '<div class="nlist">' + list + '</div>' : '<div class="empty-card"><p class="muted">' + (items.length ? 'Nothing matches the filter.' : 'No notifications.') + '</p></div>');
  const tabBar = '<div class="panel-tabs"><button data-notif-tab="inbox" class="' + (notifTab === 'inbox' ? 'on' : '') + '">Inbox' + (data.unread ? ' <span class="badge">' + data.unread + '</span>' : '') + '</button>'
    + '<button data-notif-tab="rules" class="' + (notifTab === 'rules' ? 'on' : '') + '">Slack &amp; events</button></div>';
  $('notificationsView').innerHTML = '<div class="panel-head"><h2>Notifications</h2><span class="muted">What needs you, and budget events</span></div>'
    + tabBar + (notifTab === 'rules' ? rules : inbox);
}

function loadsPicker(prefix, saved) {
  const mcpSaved = saved.mcp;
  const only = mcpSaved !== undefined;
  const serverNames = ['softdev-slack'].concat(launchChoices.mcp.filter((name) => name !== 'softdev-slack'), (mcpSaved || []).filter((name) => name !== 'softdev-slack' && launchChoices.mcp.indexOf(name) < 0));
  const off = saved.disablePlugins || [];
  const isOff = (id) => off.indexOf(id) >= 0 || off.indexOf(id.split('@')[0]) >= 0;
  const pluginIds = launchChoices.plugins.concat(off.filter((name) => launchChoices.plugins.indexOf(name) < 0 && !launchChoices.plugins.some((id) => id.split('@')[0] === name)));
  return '<div class="loads-picker"><div class="loads-col"><strong>MCP servers</strong>'
    + '<label><input type="radio" name="' + prefix + 'McpMode" value="all"' + (only ? '' : ' checked') + '> Everything configured (default)</label>'
    + '<label><input type="radio" name="' + prefix + 'McpMode" value="only"' + (only ? ' checked' : '') + '> Only the ones ticked (none ticked = no MCP)</label>'
    + '<div class="loads-list' + (only ? '' : ' off') + '" id="' + prefix + 'McpList">' + (serverNames.length ? serverNames.map((name) => '<label><input type="checkbox" data-' + prefix + '-mcp="' + esc(name) + '"' + (mcpSaved && mcpSaved.indexOf(name) >= 0 ? ' checked' : '') + (only ? '' : ' disabled') + '> ' + esc(name) + '</label>').join('') : '<span class="muted">No MCP servers found in your Claude configuration.</span>') + '</div>'
    + '<p class="muted" style="font-size:11px"><code>softdev-slack</code> is softdev’s own Slack tool (posts as the worker’s persona); it is added automatically once the Slack bot token is saved, and loads in "Only the ones ticked" when ticked. claude.ai connectors (Gmail, Google Drive…) are not listed: they load only when "Everything" is selected.</p></div>'
    + '<div class="loads-col"><strong>Plugins to switch off</strong><div class="loads-list">'
    + (pluginIds.length ? pluginIds.map((id) => '<label><input type="checkbox" data-' + prefix + '-plugin="' + esc(id) + '"' + (isOff(id) ? ' checked' : '') + '> ' + esc(id) + '</label>').join('') : '<span class="muted">No plugins enabled in your Claude settings.</span>') + '</div></div></div>';
}

function readLoads(prefix) {
  const ticked = (attr) => [...document.querySelectorAll('[' + attr + ']')].filter((box) => box.checked).map((box) => box.getAttribute(attr));
  const only = document.querySelector('input[name="' + prefix + 'McpMode"][value="only"]').checked;
  return { mcp: only ? ticked('data-' + prefix + '-mcp') : null, disablePlugins: ticked('data-' + prefix + '-plugin') };
}

let teamSettingsCache = {};

async function loadTeamSettings(teamId) {
  const project = activeProject();
  if (!project) return;
  const key = project.id + '/' + teamId;
  try {
    const data = await (await api('/api/factory/team-settings?projectId=' + encodeURIComponent(project.id) + '&teamId=' + encodeURIComponent(teamId))).json();
    teamSettingsCache[key] = data.error ? { error: data.error } : data;
  } catch (err) {
    teamSettingsCache[key] = { error: err.message };
  }
  if (currentView === 'config') renderConfig();
}

/** The name a Slack channel gets for a project name: the server builds it the same way. */
function slackSlug(text) { return String(text).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-_]+|[-_]+$/g, '') || 'softdev'; }

let slackInfo;

async function loadSlack() {
  try {
    slackInfo = await (await api('/api/slack')).json();
  } catch (err) {
    slackInfo = { error: err.message };
  }
  if (currentView === 'config') renderConfig();
}

function slackBadge(info) {
  const status = info.status || {};
  if (!info.tokenSet) return { cls: 'warn', text: 'No token yet: Slack is not connected' };
  if (status.state === 'connected') return { cls: 'ok', text: 'Connected' + (status.lastEventAt ? ' · last message ' + new Date(status.lastEventAt).toLocaleString() : ' · no message received yet') };
  if (status.state === 'error') return { cls: 'bad', text: 'Not connected: ' + (status.error || 'unknown error') };
  if (status.state === 'connecting') return { cls: 'warn', text: 'Connecting…' };
  return { cls: 'warn', text: 'Token saved; the owner connects within a minute' };
}

function slackBadgeHtml(info) {
  const badge = slackBadge(info);
  return '<span class="pill ' + badge.cls + '">' + (badge.cls === 'ok' ? '● ' : badge.cls === 'bad' ? '✕ ' : '… ') + esc(badge.text) + '</span>';
}

/** Updates only the status badge, so a token being typed is not lost. */
async function refreshSlackStatus() {
  const box = document.getElementById('slackStatus');
  if (!box) return;
  try {
    const info = await (await api('/api/slack')).json();
    if (info.error) return;
    slackInfo = info;
    box.innerHTML = slackBadgeHtml(info);
  } catch (err) {
    // The next refresh tries again.
  }
}

function slackCard(project) {
  if (!slackInfo) { void loadSlack(); return cfgCard('Slack', '', '<p class="muted">Loading…</p>'); }
  if (slackInfo.error) return cfgCard('Slack', '', '<p class="bad">' + esc(slackInfo.error) + '</p>');
  return cfgCard('Slack', 'Workers talk in Slack; the app only listens (Socket Mode, no public address) and the sessions post through a Slack MCP. The token is stored privately and is never shown again.',
    '<div class="no-dirty"><p id="slackStatus" style="margin:0 0 10px">' + slackBadgeHtml(slackInfo) + '</p>'
    + '<div class="form-row"><label>App-level token<input id="slackToken" type="password" autocomplete="off" placeholder="xapp-…"></label></div>'
    + '<div class="actions"><button id="saveSlackToken">Save token</button>' + (slackInfo.tokenSet ? ' <button id="removeSlackToken">Remove token</button>' : '') + '</div>'
    + '<p class="muted" style="margin:12px 0 4px;font-size:12px">Bot token ' + (slackInfo.botTokenSet ? '<span class="ok">saved</span>' : '<span class="warn">not saved</span>') + ': lets the app create a Slack channel for each new team and project, and archive it when the team or project is removed (Slack cannot delete channels). Needs the bot scope <code>channels:manage</code>.</p>'
    + '<div class="form-row"><label>Bot token<input id="slackBotToken" type="password" autocomplete="off" placeholder="xoxb-…"></label></div>'
    + '<div class="actions"><button id="saveSlackBot">Save bot token</button>' + (slackInfo.botTokenSet ? ' <button id="removeSlackBot">Remove bot token</button>' : '') + '</div>'
    + '<div class="form-row"><label>Your Slack member id (invited to every channel the app creates)<input id="slackInvite" placeholder="U0123ABCDEF" value="' + esc(slackInfo.inviteUserId || '') + '"></label></div>'
    + '<div class="actions"><button id="saveSlackInvite">Save member id</button></div>'
    + '<div class="form-row"><label>Project channel id<input id="slackProjectChannel" placeholder="C0123456789" value="' + esc(project.slackChannel || '') + '"></label></div>'
    + '<p class="muted" style="font-size:11px">Channel details → About → Channel ID. Each team has its own channel in its Team Manager settings.</p>'
    + '<div class="actions"><button id="saveSlackChannel" class="primary">Save channel</button>' + (!project.slackChannel && slackInfo.botTokenSet ? ' <button data-slack-create="' + esc(project.id) + '">Create #' + esc(slackSlug(project.name)) + '-project</button>' : '') + '</div></div>');
}

/**
 * The scope and schedule editors are one set of controls shared by the worker dialog and the collaborator page:
 * they are moved into the page while it shows a collaborator, and back into the dialog before the page is redrawn
 * or the dialog opens, so their state and listeners survive and no id exists twice.
 */
let collaboratorOnPage = '';
let workerPanesFor = '';

function unmountWorkerPanes() {
  const body = document.querySelector('#workerSettingsDialog .dialog-body');
  const actions = body.querySelector('.actions');
  for (const id of ['scope', 'schedule']) {
    const pane = document.querySelector('[data-wpane="' + id + '"]');
    if (pane && !body.contains(pane)) { pane.hidden = true; body.insertBefore(pane, actions); }
  }
}

function fillWorkerSchedule(config) {
  $('workerPoll').value = config.pollSeconds || 30;
  $('workerMaxActive').value = config.maxActive || 1;
  $('workerMaxWorking').value = config.maxWorking || 1;
  const hours = config.activeHours;
  $('workerHoursEnabled').checked = Boolean(hours);
  $('workerFrom').value = hours ? hours.from : '09:00';
  $('workerTo').value = hours ? hours.to : '19:00';
  $('workerTimezone').value = hours ? hours.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  renderWorkerDays(hours ? hours.days : [1, 2, 3, 4, 5]);
}

function readWorkerSchedule() {
  const out = { pollSeconds: Number($('workerPoll').value), maxActive: Number($('workerMaxActive').value) || 1, maxWorking: Number($('workerMaxWorking').value) || 1 };
  if ($('workerHoursEnabled').checked) {
    out.activeHours = { from: $('workerFrom').value, to: $('workerTo').value, timezone: $('workerTimezone').value.trim(), days: [...document.querySelectorAll('#workerDays input:checked')].map((input) => Number(input.value)) };
  }
  return out;
}

function mountWorkerPanes() {
  const scopeHost = document.getElementById('cwScopeHost');
  const scheduleHost = document.getElementById('cwScheduleHost');
  const cached = workerConfigCache[collaboratorOnPage];
  if (!scopeHost || !scheduleHost || !cached || !cached.config) return;
  for (const [id, host] of [['scope', scopeHost], ['schedule', scheduleHost]]) {
    const pane = document.querySelector('[data-wpane="' + id + '"]');
    if (pane) { host.appendChild(pane); pane.hidden = false; }
  }
  // Fill once per loaded config: a redraw must not throw away what is being edited.
  if (workerPanesFor === collaboratorOnPage) return;
  workerPanesFor = collaboratorOnPage;
  const config = cached.config;
  workerSettingsProject = config.projectId || '';
  renderWorkerScope(projectById(config.projectId) || activeProject(), config);
  fillWorkerSchedule(config);
  // A contributor whose team has a Team Manager works on what it is handed: no pick rules, poll or working hours.
  const managed = workersOf(activeProject()).some((worker) => worker.role === 'manager' && teamIdOf(worker) === (config.teamId || 'development'));
  for (const id of ['workerRulesBlock', 'workerHoursBlock']) { const block = document.getElementById(id); if (block) block.hidden = managed; }
  const poll = document.getElementById('workerPoll');
  if (poll && poll.closest('label')) poll.closest('label').hidden = managed;
}

let workerConfigCache = {};
/** An advisor's reference files (its "project files"), listed on its settings page. */
let advisorContextCache = {};
let advisorSharedInstructions = {};

async function loadAdvisorContext(name) {
  try {
    const data = await (await api('/api/advisor-context?name=' + encodeURIComponent(name))).json();
    advisorContextCache[name] = data.error ? { error: data.error } : (data.files || []);
  } catch (err) {
    advisorContextCache[name] = { error: err.message };
  }
  if (currentView === 'config') renderConfig();
}

async function loadAdvisorShared(projectId) {
  try {
    const data = await (await api('/api/advisor-context?scope=shared&projectId=' + encodeURIComponent(projectId))).json();
    advisorContextCache['shared:' + projectId] = data.error ? { error: data.error } : (data.files || []);
    advisorSharedInstructions[projectId] = data.error ? '' : (data.instructions || '');
  } catch (err) {
    advisorContextCache['shared:' + projectId] = { error: err.message };
  }
  if (currentView === 'config') renderConfig();
}

function advisorFileList(key, files, removeAttr) {
  return files.map((file) => '<div class="advisor-file"><span><strong>' + esc(file.name) + '</strong> <span class="muted">' + Math.max(1, Math.round(file.size / 1024)) + ' KB</span></span>'
    + '<button class="icon-btn bad" ' + removeAttr + '="' + esc(file.name) + '" data-advisor-cache="' + esc(key) + '" title="Remove this file">×</button></div>').join('');
}

function advisorFilesCard(name) {
  const files = advisorContextCache[name];
  if (!files) { void loadAdvisorContext(name); return cfgCard('Reference files', '', '<p class="muted">Loading…</p>'); }
  if (files.error) return cfgCard('Reference files', '', '<p class="bad">' + esc(files.error) + '</p>');
  return cfgCard('Reference files (personal)', 'Only this advisor gets these files, with its instructions. Text files only; they go with every turn.',
    '<div class="advisor-files">' + (advisorFileList(name, files, 'data-advisor-file-remove') || '<p class="muted">No files yet.</p>') + '</div>'
    + '<div class="actions"><label class="button-like">Add files<input type="file" id="advisorFiles" multiple hidden data-advisor-name="' + esc(name) + '"></label><span class="muted" style="font-size:11px">Markdown, text, notes: up to 512 KB each.</span></div>');
}

function advisorSharedCard(projectId) {
  const key = 'shared:' + projectId;
  const files = advisorContextCache[key];
  const instructions = advisorSharedInstructions[projectId];
  if (!files || instructions === undefined) { void loadAdvisorShared(projectId); return cfgCard('Common to all advisors', '', '<p class="muted">Loading…</p>'); }
  if (files.error) return cfgCard('Common to all advisors', '', '<p class="bad">' + esc(files.error) + '</p>');
  return cfgCard('Common to all advisors', 'The instructions and files every advisor of this project gets (its AGENTS.md and docs, in the advisors folder of the app). Per-advisor instructions and files go on the advisor’s own page.',
    '<textarea id="advisorSharedInstructions" class="no-dirty" rows="7" placeholder="What every advisor of this project should know and how to answer…">' + esc(instructions) + '</textarea>'
    + '<div class="actions"><button class="primary" data-advisor-shared-save="' + esc(projectId) + '">Save common instructions</button></div>'
    + '<div class="advisor-files" style="margin-top:10px">' + (advisorFileList(key, files, 'data-advisor-shared-remove') || '<p class="muted">No shared files yet.</p>') + '</div>'
    + '<div class="actions"><label class="button-like">Add shared files<input type="file" id="advisorSharedFiles" multiple hidden data-advisor-shared-project="' + esc(projectId) + '"></label><span class="muted" style="font-size:11px">Markdown, text, notes: up to 512 KB each.</span></div>');
}

async function loadWorkerConfigPage(name) {
  workerConfigCache[name] = { loading: true };
  try {
    const data = await (await api('/api/worker-config?name=' + encodeURIComponent(name))).json();
    workerConfigCache[name] = data.error ? { error: data.error } : data;
  } catch (err) {
    workerConfigCache[name] = { error: err.message };
  }
  if (currentView === 'config') renderConfig();
}

/** The Project Manager's page: who holds the role (its name in Slack and meetings), provider and model, sessions. */
/** A worker's brief: the lines every one of its sessions starts with (Name, Role, Team, Project, the rules). */
function briefCard(name, help) {
  const data = workerConfigCache[name];
  if (!data || data.loading) { if (!data) void loadWorkerConfigPage(name); return cfgCard('Brief', '', '<p class="muted">Loading…</p>'); }
  if (data.error) return cfgCard('Brief', '', '<p class="bad">' + esc(data.error) + '</p>');
  const value = (data.config && data.config.brief) || data.briefDefault || '';
  return cfgCard('Brief', help || 'What every session of this worker starts with, before its task. <code>{name}</code> <code>{role}</code> <code>{team}</code> <code>{project}</code> are filled in; a line whose value is empty is left out.',
    '<textarea id="brief-' + esc(name) + '" rows="9" data-brief-default="' + esc(data.briefDefault || '') + '">' + esc(value) + '</textarea>'
    + '<div class="actions"><button class="link" data-brief-reset="' + esc(name) + '">Reset to default</button><button class="primary" data-brief-save="' + esc(name) + '">Save brief</button></div>');
}

function projectManagerPane(worker, profiles, efforts) {
  const name = worker.name;
  collaboratorOnPage = name;
  const data = workerConfigCache[name];
  if (!data || data.loading) { if (!data) void loadWorkerConfigPage(name); return '<p class="muted">Loading…</p>'; }
  if (data.error) return '<p class="bad">' + esc(data.error) + '</p>';
  const config = data.config || {};
  const persona = config.persona || {};
  const known = profiles.indexOf(config.profile) < 0 && config.profile ? profiles.concat(config.profile) : profiles;
  const profileOpts = known.map((profile) => '<option' + (profile === config.profile ? ' selected' : '') + '>' + esc(profile) + '</option>').join('');
  const effortOpts = '<option value="">default</option>' + efforts.map((effort) => '<option' + (effort === config.effort ? ' selected' : '') + '>' + esc(effort) + '</option>').join('');
  return cfgCard('Project Manager', 'Decides the sprint plan and its scope (the company’s roles). Team Managers ask it in the project channel; it asks the Engineering lead or the Founders in the escalations channel. It schedules and chairs meetings.',
      '<div class="form-row"><label>Name<input id="cwName" value="' + esc(persona.name || worker.displayName || name) + '"></label><label>Handle<input id="cwPersonaHandle" placeholder="elon" value="' + esc(persona.handle || '') + '"></label><label>Also answers to<input id="cwPersonaAliases" value="' + esc((persona.aliases || []).join(', ')) + '"></label><label>Icon<input id="cwPersonaIcon" placeholder=":briefcase:" value="' + esc(persona.icon || '') + '"></label></div>'
      + '<div class="form-row"><label>Provider<select id="cwProfile">' + profileOpts + '</select></label><label>Model<input id="cwModel" value="' + esc(config.model || '') + '"></label><label>Effort<select id="cwEffort">' + effortOpts + '</select></label></div>'
      + (worker.driver === 'person' ? '' : lightRow('cw', config.light, known, efforts) + strongRow('cw', config.strong, known, efforts))
      + (worker.driver === 'person'
        ? '<div class="actions"><button data-pm-worker-session="' + esc(name) + '">+ Session as ' + esc(persona.name || worker.displayName || name) + '</button></div>'
        : '<p class="muted">AI-driven: it works on its own. Write to @' + esc(persona.handle || name) + ' in the project channel. Set it to Person to hold the role yourself.</p>'))
    + '<div class="cfg-savebar"><span id="cfgDirty" class="muted"></span><button id="saveCollaborator" class="primary" data-collab-save="' + esc(name) + '">Save</button></div>'
    + briefCard(name);
}

/** Advisors: people outside the company the founders consult, in meetings. */
function advisorsPane(advisors) {
  const project = activeProject();
  const rows = advisors.map((worker) => '<tr><td><strong>' + esc(worker.displayName || worker.name) + '</strong></td><td>' + (worker.driver === 'person' ? 'Person (you relay them)' : 'AI') + '</td><td>' + esc(worker.driver === 'person' ? '' : (worker.profile || '') + (worker.model ? ' · ' + worker.model : '')) + '</td>'
    + '<td class="nowrap"><button data-config-scope="advisor:' + esc(worker.name) + '">Open settings</button></td></tr>').join('');
  return (project ? advisorSharedCard(project.id) + '<div style="height:12px"></div>' : '')
    + cfgCard('Advisors', 'People outside the company you consult about the market and the business. Each has a folder in the app’s advisors folder (shared AGENTS.md and docs, then its own instructions and files), away from the project code; in a meeting it has the web and Notion, no Slack and no project files. For a Person Advisor (someone you ask in a chat app), the meeting lets you copy what they need and paste their answer.',
      '<div class="table-wrap"><table class="cfg-table"><thead><tr><th>Advisor</th><th>Held by</th><th>Provider · model</th><th></th></tr></thead><tbody>' + (rows || '<tr><td colspan="4" class="empty">No Advisors yet.</td></tr>') + '</tbody></table></div>'
      + '<div class="form-row"><label>Name<input id="newAdvisorName" placeholder="For example: Alice, product strategy"></label><label>Held by<select id="newAdvisorDriver"><option value="ai">AI</option><option value="person">Person (you relay them)</option></select></label></div>'
      + '<div class="actions"><button class="primary" data-new-advisor="1">+ Advisor</button></div>');
}

function advisorPane(worker, profiles, efforts) {
  const name = worker.name;
  collaboratorOnPage = name;
  const data = workerConfigCache[name];
  if (!data || data.loading) { if (!data) void loadWorkerConfigPage(name); return '<p class="muted">Loading…</p>'; }
  if (data.error) return '<p class="bad">' + esc(data.error) + '</p>';
  const config = data.config || {};
  const persona = config.persona || {};
  const known = profiles.indexOf(config.profile) < 0 && config.profile ? profiles.concat(config.profile) : profiles;
  const profileOpts = known.map((profile) => '<option' + (profile === config.profile ? ' selected' : '') + '>' + esc(profile) + '</option>').join('');
  const effortOpts = '<option value="">default</option>' + efforts.map((effort) => '<option' + (effort === config.effort ? ' selected' : '') + '>' + esc(effort) + '</option>').join('');
  return cfgCard('Advisor', 'Outside the company: invite them to a meeting to hear them. Write their instructions in the brief below (their market, experience, the questions they are good at) and add the files they work from.',
      '<div class="form-row"><label>Name<input id="cwName" value="' + esc(persona.name || worker.displayName || name) + '"></label><label>Provider<select id="cwProfile">' + profileOpts + '</select></label><label>Model<input id="cwModel" value="' + esc(config.model || '') + '"></label><label>Effort<select id="cwEffort">' + effortOpts + '</select></label></div>'
      + (worker.driver === 'person' ? '' : '<label class="check"><input type="checkbox" id="cwWeb"' + (config.web === false ? '' : ' checked') + '> Can search and read the web</label>'
        + '<label class="check"><input type="checkbox" id="cwNotion"' + (config.notion === false ? '' : ' checked') + '> Can read and write Notion (needs the Notion MCP server configured)</label>')
      + '<p class="muted">' + (worker.driver === 'person' ? 'Held by a person: in a meeting, copy what they need, ask them in your chat app, and paste their answer as them.' : 'AI: in a meeting it works in the advisors folder (away from the project code), with ' + (config.web === false ? 'no web' : 'the web') + (config.notion === false ? ' and no Notion.' : ' and Notion, as ticked above.') + ' It has no Slack and no project files.') + '</p>'
      + '<input type="hidden" id="cwPersonaHandle" value=""><input type="hidden" id="cwPersonaAliases" value=""><input type="hidden" id="cwPersonaIcon" value="">')
    + '<div class="cfg-savebar"><span id="cfgDirty" class="muted"></span><button class="bad" data-worker-delete="' + esc(name) + '">Delete</button><button id="saveCollaborator" class="primary" data-collab-save="' + esc(name) + '">Save</button></div>'
    + briefCard(name, 'The advisor’s instructions: who it is, what it knows, how it should answer. It starts every turn with them, then its reference files below.')
    + advisorFilesCard(name);
}

/** One collaborator's own settings page: model, Slack persona, scope and schedule, pipelines. */
function collaboratorPane(team, worker, profiles, efforts) {
  const name = worker.name;
  collaboratorOnPage = name;
  const data = workerConfigCache[name];
  if (!data || data.loading) { if (!data) void loadWorkerConfigPage(name); return '<p class="muted">Loading…</p>'; }
  if (data.error) return '<p class="bad">' + esc(data.error) + '</p>';
  const config = data.config || {};
  const persona = config.persona || {};
  // The current provider is always an option, even before the provider list has loaded, so a save never blanks it.
  const known = profiles.indexOf(config.profile) < 0 && config.profile ? profiles.concat(config.profile) : profiles;
  const profileOpts = (selected, blank) => (blank ? '<option value="">default</option>' : '') + known.map((profile) => '<option' + (profile === selected ? ' selected' : '') + '>' + esc(profile) + '</option>').join('');
  const effortOpts = (selected) => '<option value="">default</option>' + efforts.map((effort) => '<option' + (effort === selected ? ' selected' : '') + '>' + esc(effort) + '</option>').join('');
  const mine = configRepos.filter((repo) => (config.repos || []).some((entry) => entry === repo.name || entry === repo.nameWithOwner));
  const rules = (config.scope || []).map((rule) => esc(rule.kind) + ': ' + esc((rule.values || []).join(', '))).join(' · ') || 'any issue of its repositories';
  const hours = config.activeHours ? esc(config.activeHours.from + '–' + config.activeHours.to + ' ' + config.activeHours.timezone) : 'always';
  return cfgCard('Name, provider and model', 'The default for every stage this contributor runs; a step of its pipelines can override provider, model and effort. Applies on its next poll.',
      '<div class="form-row"><label>Name (also its name in Slack)<input id="cwName" value="' + esc(persona.name || worker.displayName || name) + '"></label><label>Provider<select id="cwProfile">' + profileOpts(config.profile, false) + '</select></label><label>Model<input id="cwModel" value="' + esc(config.model || '') + '"></label><label>Effort<select id="cwEffort">' + effortOpts(config.effort) + '</select></label></div>'
      + '<p class="muted" style="font-size:11px">Worker id: ' + esc(name) + ' · it does not change when the display name does.</p>')
    + cfgCard('Names people can use in Slack', 'Its name above is what Slack shows on its messages. People address it with @handle; add other words that reach it too (for example the short form of a name). Two workers of a project cannot share one.',
      '<div class="form-row"><label>Handle<input id="cwPersonaHandle" placeholder="david" value="' + esc(persona.handle || '') + '"></label><label>Also answers to<input id="cwPersonaAliases" placeholder="dan, dani" value="' + esc((persona.aliases || []).join(', ')) + '"></label><label>Icon<input id="cwPersonaIcon" placeholder=":technologist:" value="' + esc(persona.icon || '') + '"></label></div>')
    + briefCard(name)
    + cfgCard('Repositories', 'The repositories it works in. It works on what its Team Manager hands it, or on what is asked of it in Slack.', '<div id="cwScopeHost"></div>')
    + cfgCard('Issues at once', 'How many issues it holds and how many sessions it runs at the same time.', '<div id="cwScheduleHost"></div>')
    + pipelinesCard([name])
    + cfgCard('This contributor', 'A copy keeps the team, settings and pipelines, without issues. Deleting archives its state and logs.',
      '<div class="actions"><button data-worker-duplicate="' + esc(name) + '">Duplicate</button> <button class="bad" data-collab-delete="' + esc(name) + '" data-collab-team="' + esc(team.id) + '">Delete contributor</button></div>')
    + '<div class="cfg-savebar"><span id="cfgDirty" class="muted"></span><button id="saveCollaborator" class="primary" data-collab-save="' + esc(name) + '">Save contributor</button></div>';
}

let workerPipelinesCache = {};

async function loadWorkerPipelines(name) {
  workerPipelinesCache[name] = { loading: true };
  try {
    const data = await (await api('/api/worker-pipelines?name=' + encodeURIComponent(name))).json();
    workerPipelinesCache[name] = data.error ? { error: data.error } : data;
  } catch (err) {
    workerPipelinesCache[name] = { error: err.message };
  }
  if (currentView === 'config') renderConfig();
}

let pipeDlg = null;
/** The four trigger elements; where they come from is chosen inside each. */
const PIPE_ELEMENTS = [
  { el: 'start', label: 'Start', hint: 'What begins an instance: an issue, a Slack message, the team running low on work, something needing attention, the daily note...' },
  { el: 'resume', label: 'Resume', hint: 'What continues an instance that is paused or running, with a message for the session' },
  { el: 'pause', label: 'Pause', hint: 'The instance waits here until a Resume trigger fires' },
  { el: 'end', label: 'End', hint: 'The instance is finished' },
  { el: 'step', label: 'Step', hint: 'A Claude session; its type picks the default prompt and settings' },
];
const PIPE_SOURCES = {
  start: ['github.issue', 'github.label', 'github.status', 'slack.message', 'team.next-work-low', 'team.attention', 'team.daily-note'],
  resume: ['slack.thread-reply', 'github.label', 'github.status', 'github.issue'],
  pause: [],
  end: ['github.issue', 'github.label'],
};
const PIPE_FILTERS = {
  'github.issue': [['state', 'State (open / closed)'], ['column', 'Column of the project board (comma list)'], ['type', 'Issue types (comma list)'], ['scope', 'Scope field (comma list)'], ['priority', 'Priority field (comma list)'], ['assignee', 'Assignee (none = nobody)'], ['label', 'Label']],
  'github.label': [['label', 'Label'], ['column', 'Column of the project board (comma list)'], ['type', 'Issue types (comma list)'], ['scope', 'Scope field (comma list)'], ['priority', 'Priority field (comma list)'], ['assignee', 'Assignee (none = nobody)']],
  'github.status': [['status', 'Status'], ['waiting', 'Waiting label (pm-waiting = any the team handles)']],
  'slack.message': [['channel', 'Channel (team / project / id)']],
  'slack.thread-reply': [],
  schedule: [['everySeconds', 'Every (seconds)']],
};
const PIPE_LISTS = ['type', 'scope', 'column', 'priority'];
const PIPE_PLACEHOLDERS = '{issue} {title} {url} {message} {sender} {channel}';
const pipeCopy = (value) => JSON.parse(JSON.stringify(value));
const pipeDirty = () => Boolean(pipeDlg && pipeDlg.dirty);
const pipeCut = (text, max) => { const value = String(text == null ? '' : text); return value.length > max ? value.slice(0, max - 1) + '…' : value; };
const pipeFilterText = (filter) => filter ? Object.keys(filter).map((key) => key + '=' + filter[key]).join(', ') : '';

function pipeLayout(pipeline) {
  const layer = {};
  pipeline.nodes.forEach((node) => { layer[node.id] = 0; });
  for (let pass = 0; pass < pipeline.nodes.length; pass++) {
    let changed = false;
    pipeline.edges.forEach((edge) => {
      if (layer[edge.to] <= layer[edge.from] && layer[edge.from] + 1 < pipeline.nodes.length) { layer[edge.to] = layer[edge.from] + 1; changed = true; }
    });
    if (!changed) break;
  }
  const rows = {};
  const place = {};
  pipeline.nodes.forEach((node) => {
    const column = layer[node.id];
    rows[column] = (rows[column] || 0);
    place[node.id] = { cx: 20 + column * 210 + 80, cy: 50 + rows[column] * 104 };
    rows[column] += 1;
  });
  return place;
}

function pipeSvg(pipeline, state) {
  const place = pipeLayout(pipeline);
  const nodeById = {};
  pipeline.nodes.forEach((node) => { nodeById[node.id] = node; });
  const width = Math.max.apply(null, [260].concat(Object.keys(place).map((id) => place[id].cx + 100)));
  const height = Math.max.apply(null, [140].concat(Object.keys(place).map((id) => place[id].cy + 70)));
  const half = (node) => node.type === 'step' ? 80 : 30;
  const edges = pipeline.edges.map((edge, index) => {
    const from = place[edge.from], to = place[edge.to];
    if (!from || !to) return '';
    const back = to.cx <= from.cx;
    const x1 = from.cx + (back ? 0 : half(nodeById[edge.from])), y1 = from.cy + (back ? 34 : 0);
    const x2 = to.cx - (back ? 0 : half(nodeById[edge.to])), y2 = to.cy + (back ? 34 : 0);
    const path = back
      ? 'M' + x1 + ' ' + y1 + ' C' + x1 + ' ' + (y1 + 46) + ' ' + x2 + ' ' + (y2 + 46) + ' ' + x2 + ' ' + y2
      : 'M' + x1 + ' ' + y1 + ' C' + (x1 + 55) + ' ' + y1 + ' ' + (x2 - 55) + ' ' + y2 + ' ' + x2 + ' ' + y2;
    return '<path d="' + path + '" class="pe" marker-end="url(#pipeArrow)"/>';
  }).join('');
  const nodes = pipeline.nodes.map((node) => {
    const spot = place[node.id];
    const cls = 'pn' + (state.selected === node.id ? ' sel' : '') + (state.connect === node.id ? ' conn' : '') + ' pn-' + (node.type === 'step' ? 'step' : 'event-' + node.kind);
    if (node.type === 'step') {
      const sub = [node.provider, node.model].filter(Boolean).join(' / ') || node.kind;
      return '<g class="' + cls + '" data-pipe-node="' + esc(node.id) + '"><rect x="' + (spot.cx - 80) + '" y="' + (spot.cy - 26) + '" width="160" height="52" rx="8"/><text x="' + spot.cx + '" y="' + (spot.cy - 3) + '" text-anchor="middle">' + esc(pipeCut(node.name, 22)) + '</text><text class="sub" x="' + spot.cx + '" y="' + (spot.cy + 14) + '" text-anchor="middle">' + esc(pipeCut((node.resume ? 'resumes · ' : '') + sub, 26)) + '</text></g>';
    }
    const inner = node.kind === 'resume' ? '<circle cx="' + spot.cx + '" cy="' + spot.cy + '" r="23" class="inner"/>' : '';
    return '<g class="' + cls + '" data-pipe-node="' + esc(node.id) + '"><circle cx="' + spot.cx + '" cy="' + spot.cy + '" r="30"/>' + inner + '<text x="' + spot.cx + '" y="' + (spot.cy + 4) + '" text-anchor="middle">' + esc(node.kind) + '</text><text class="sub" x="' + spot.cx + '" y="' + (spot.cy + 46) + '" text-anchor="middle">' + esc(pipeCut((node.source || '') + (node.filter ? ' ' + pipeFilterText(node.filter) : ''), 30)) + '</text></g>';
  }).join('');
  return '<svg class="pipe-svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '"><defs><marker id="pipeArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="pa"/></marker></defs>' + edges + nodes + '</svg>';
}

function pipeInspector(pipeline, state) {
  const attr = (field) => ' data-pipe-field="' + field + '"';
  const node = pipeline.nodes.find((candidate) => candidate.id === state.selected);
  const label = (text, body) => '<label class="pipe-f"><span>' + text + '</span>' + body + '</label>';
  const input = (field, value, extra) => '<input' + attr(field) + ' value="' + esc(value == null ? '' : value) + '"' + (extra || '') + '>';
  let html = '<p class="cfg-sub">Pipeline</p>'
    + label('Name', input('p.name', pipeline.name))
    + label('Runs at once', input('p.maxInstances', pipeline.maxInstances, ' type="number" min="1" style="width:80px"'))
    + '<label class="pipe-f inline"><input type="checkbox"' + attr('p.enabled') + (pipeline.enabled ? ' checked' : '') + '> Enabled</label>'
    + label('Stays open while (source)', input('p.keepSource', pipeline.keepOpenWhile ? pipeline.keepOpenWhile.source : '', ' list="pipeSources" placeholder="none"'))
    + label('…and filter (JSON)', input('p.keepFilter', pipeline.keepOpenWhile && pipeline.keepOpenWhile.filter ? JSON.stringify(pipeline.keepOpenWhile.filter) : '', ' placeholder="{}"'));
  if (!node) return html + '<p class="muted">Click a circle or box to edit it.</p>';
  const outgoing = pipeline.edges.map((edge, index) => ({ edge, index })).filter((entry) => entry.edge.from === node.id);
  const nameOf = (id) => { const other = pipeline.nodes.find((candidate) => candidate.id === id); return other ? (other.type === 'step' ? other.name : other.kind + ' ' + (other.source || '')) : id; };
  html += '<p class="cfg-sub">' + (node.type === 'step' ? 'Step' : 'Event') + '</p>';
  if (node.type === 'event') {
    const sources = PIPE_SOURCES[node.kind] || [];
    const fields = (PIPE_FILTERS[node.source] || []).map((pair) => {
      const raw = node.filter ? node.filter[pair[0]] : '';
      const shown = Array.isArray(raw) ? raw.join(', ') : (raw == null ? '' : raw);
      return label(pair[1], '<input data-pipe-field="f.' + pair[0] + '" value="' + esc(shown) + '">');
    }).join('');
    html += '<p class="muted" style="margin:0 0 6px">' + esc((PIPE_ELEMENTS.find((entry) => entry.el === node.kind) || {}).hint || '') + '</p>'
      + (sources.length ? label('Comes from', '<select' + attr('n.source') + '>' + (sources.indexOf(node.source) < 0 ? '<option value="' + esc(node.source || '') + '" selected>' + esc(node.source || '(choose)') + '</option>' : '') + sources.map((source) => '<option' + (source === node.source ? ' selected' : '') + '>' + source + '</option>').join('') + '</select>') + fields : '')
      + (node.kind === 'resume' ? label('Message the session receives', '<textarea' + attr('n.message') + ' rows="4" placeholder="Resume: {message}">' + esc(node.message || '') + '</textarea>') + '<p class="muted" style="font-size:11px">Placeholders: ' + PIPE_PLACEHOLDERS + '</p>' : '');
  } else {
    const modes = ['', 'default', 'acceptEdits', 'plan', 'bypassPermissions'];
    const types = (pipeDlg.catalogue || []).map((entry) => '<option value="' + esc(entry.kind) + '"' + (entry.kind === node.kind ? ' selected' : '') + '>' + esc(entry.name) + '</option>').join('');
    const known = (pipeDlg.catalogue || []).some((entry) => entry.kind === node.kind);
    html += label('Type of step', '<select' + attr('n.type') + '>' + (known ? '' : '<option value="' + esc(node.kind) + '" selected>' + esc(node.kind) + '</option>') + types + '</select>')
      + label('Name', input('n.name', node.name))
      + label('Prompt', '<textarea' + attr('n.prompt') + ' rows="8">' + esc(node.prompt) + '</textarea>')
      + '<p class="muted" style="font-size:11px">Placeholders: ' + PIPE_PLACEHOLDERS + '</p>'
      + label('Starts in', input('n.workIn', node.workIn, ' placeholder="the issue’s repository (or: project, or a repository name)"'))
      + '<label class="pipe-f inline"><input type="checkbox"' + attr('n.resume') + (node.resume ? ' checked' : '') + '> Continue the previous session of this instance</label>'
      + '<label class="pipe-f inline"><input type="checkbox"' + attr('n.interactive') + (node.interactive ? ' checked' : '') + '> Interactive (a terminal you can type in)</label>'
      + label('Provider', input('n.provider', node.provider, ' placeholder="worker default"'))
      + label('Model', input('n.model', node.model, ' placeholder="worker default"'))
      + label('Effort', input('n.effort', node.effort, ' placeholder="worker default"'))
      + label('Permission mode', '<select' + attr('n.permissionMode') + '>' + modes.map((mode) => '<option value="' + mode + '"' + ((node.permissionMode || '') === mode ? ' selected' : '') + '>' + (mode || 'worker default') + '</option>').join('') + '</select>')
      + label('MCP servers (comma list, empty = all)', input('n.mcp', node.mcp ? node.mcp.join(', ') : '', ' placeholder="all configured"'))
      + label('Plugins to switch off', input('n.disablePlugins', node.disablePlugins ? node.disablePlugins.join(', ') : ''));
  }
  html += '<p class="cfg-sub">Arrows out of this node</p><ul class="pipe-edges">'
    + (outgoing.length ? outgoing.map((entry) => '<li>→ ' + esc(nameOf(entry.edge.to)) + ' <button class="link" type="button" data-pipe-act="drop-edge" data-pipe-index="' + entry.index + '">remove</button></li>').join('') : '<li class="muted">none</li>') + '</ul>'
    + '<div class="row-actions"><button type="button" data-pipe-act="connect">' + (state.connect === node.id ? 'Cancel connecting' : 'Draw an arrow to…') + '</button><button type="button" data-pipe-act="drop-node">Delete this ' + node.type + '</button></div>';
  return html;
}

function pipeDialogHtml() {
  const state = pipeDlg;
  const pipeline = state.pipeline;
  const toolbar = '<div class="pipe-toolbar" title="Drag an element onto the graph (drop it on a node to join it), or click it to add it after the selected node">'
    + PIPE_ELEMENTS.map((entry) => '<button type="button" class="pipe-el pipe-el-' + entry.el + '" draggable="true" data-pipe-el="' + entry.el + '" title="' + esc(entry.hint) + '"><span class="pipe-glyph"></span>' + entry.label + '</button>').join('')
    + '<span class="muted" style="margin-left:8px;font-size:11px">Drag onto the graph · drop on a node to join it</span></div>';
  return '<div class="pipe-dlg-head"><h3>' + (state.isNew ? 'New pipeline' : 'Edit pipeline') + ' · <span class="muted">' + esc(state.worker) + '</span></h3></div>' + toolbar
    + '<div class="pipe-grid"><div class="pipe-canvas" id="pipeCanvas">' + pipeSvg(pipeline, state) + (state.connect ? '<p class="warn">Click the node the arrow should go to.</p>' : '') + (pipeline.nodes.length ? '' : '<p class="muted" style="padding:20px">Drag a Start trigger and a Step here.</p>') + '</div>'
    + '<div class="pipe-inspect">' + pipeInspector(pipeline, state) + '</div></div>'
    + (state.problem ? '<p class="bad">' + esc(state.problem) + '</p>' : '')
    + (state.catalogueError ? '<p class="bad">' + esc(state.catalogueError) + '</p>' : '')
    + '<div class="pipe-dlg-foot"><span class="muted">' + (state.dirty ? 'Unsaved changes' : '') + '</span><button type="button" data-pipe-act="cancel">Cancel</button><button type="button" class="primary" data-pipe-act="save">Save pipeline</button></div>';
}

function pipeDialog() {
  let dialog = document.getElementById('pipeDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'pipeDialog';
    dialog.className = 'pipe-dialog';
    document.body.appendChild(dialog);
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); void pipeClose(); });
    dialog.addEventListener('change', pipeOnChange);
    dialog.addEventListener('dragstart', (event) => {
      const element = event.target && event.target.closest ? event.target.closest('[data-pipe-el]') : null;
      if (element && event.dataTransfer) { event.dataTransfer.setData('text/plain', 'pipe-el:' + element.getAttribute('data-pipe-el')); event.dataTransfer.effectAllowed = 'copy'; }
    });
    dialog.addEventListener('dragover', (event) => { if (event.target && event.target.closest && event.target.closest('#pipeCanvas')) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; } });
    dialog.addEventListener('drop', (event) => {
      const canvas = event.target && event.target.closest ? event.target.closest('#pipeCanvas') : null;
      const data = event.dataTransfer ? event.dataTransfer.getData('text/plain') : '';
      if (!canvas || data.indexOf('pipe-el:') !== 0 || !pipeDlg) return;
      event.preventDefault();
      const over = event.target.closest('[data-pipe-node]');
      pipeAddElement(data.slice(8), over ? over.getAttribute('data-pipe-node') : null);
    });
    dialog.addEventListener('click', (event) => { void pipeOnClick(event); });
  }
  return dialog;
}

function pipeRedraw() {
  const dialog = pipeDialog();
  const body = pipeDlg ? pipeDialogHtml() : '';
  dialog.innerHTML = body;
}

async function pipeClose() {
  if (pipeDlg && pipeDlg.dirty && !(await askConfirm('This pipeline has changes you have not saved. Close without saving?', 'Unsaved changes'))) return;
  pipeDlg = null;
  pipeDialog().close();
}

function pipeOpen(name, id) {
  const data = workerPipelinesCache[name];
  if (!data || !data.pipelines) return;
  const found = id ? data.pipelines.find((candidate) => candidate.id === id) : null;
  let pipeline = found ? pipeCopy(found) : null;
  if (!pipeline) {
    let index = 1;
    while (data.pipelines.some((candidate) => candidate.id === 'pipeline-' + index)) index += 1;
    pipeline = { id: 'pipeline-' + index, name: 'New pipeline ' + index, enabled: true, maxInstances: 1, nodes: [], edges: [] };
  }
  pipeDlg = { worker: name, pipeline, isNew: !found, selected: null, connect: null, dirty: false, problem: '', catalogue: data.catalogue || [], catalogueError: data.catalogueError || '' };
  pipeRedraw();
  const dialog = pipeDialog();
  if (!dialog.open) dialog.showModal();
}

function pipeParseJson(text, what) {
  const value = String(text).trim();
  if (!value) return undefined;
  let parsed;
  try { parsed = JSON.parse(value); } catch (err) { throw new Error(what + ' is not valid JSON: ' + err.message); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(what + ' must be a JSON object like {"label":"x"}');
  return parsed;
}

function pipeList(text) { const items = String(text).split(',').map((item) => item.trim()).filter(Boolean); return items.length ? items : undefined; }

function pipeUniqueId(pipeline, base) {
  let index = 1;
  while (pipeline.nodes.some((node) => node.id === base + '-' + index)) index += 1;
  return base + '-' + index;
}

function pipeApplyField(field, element) {
  const state = pipeDlg;
  const pipeline = state.pipeline;
  const value = element.type === 'checkbox' ? element.checked : element.value;
  const node = pipeline.nodes.find((candidate) => candidate.id === state.selected);
  const setOptional = (target, key, text) => { const trimmed = String(text).trim(); if (trimmed) target[key] = trimmed; else delete target[key]; };
  if (field === 'p.name') pipeline.name = String(value).trim() || pipeline.name;
  else if (field === 'p.maxInstances') pipeline.maxInstances = Math.max(1, Math.floor(Number(value)) || 1);
  else if (field === 'p.enabled') pipeline.enabled = Boolean(value);
  else if (field === 'p.keepSource') {
    const source = String(value).trim();
    if (!source) delete pipeline.keepOpenWhile; else pipeline.keepOpenWhile = Object.assign({}, pipeline.keepOpenWhile, { source });
  } else if (field === 'p.keepFilter') {
    const filter = pipeParseJson(value, 'The keep-open filter');
    if (filter && !pipeline.keepOpenWhile) throw new Error('Give the keep-open source first.');
    if (pipeline.keepOpenWhile) { if (filter) pipeline.keepOpenWhile.filter = filter; else delete pipeline.keepOpenWhile.filter; }
  } else if (node && field === 'n.source') { setOptional(node, 'source', value); node.filter = {}; }
  else if (node && field.indexOf('f.') === 0) {
    const key = field.slice(2);
    const text = String(value).trim();
    node.filter = node.filter || {};
    if (!text) delete node.filter[key];
    else if (PIPE_LISTS.indexOf(key) >= 0) node.filter[key] = pipeList(text);
    else if (key === 'everySeconds') { const seconds = Math.floor(Number(text)); if (!(seconds > 0)) throw new Error('Every must be a number of seconds'); node.filter[key] = seconds; }
    else node.filter[key] = text;
  }
  else if (node && field === 'n.message') setOptional(node, 'message', value);
  else if (node && field === 'n.workIn') setOptional(node, 'workIn', value);
  else if (node && field === 'n.type') {
    const entry = (state.catalogue || []).find((candidate) => candidate.kind === value);
    const old = (state.catalogue || []).find((candidate) => candidate.kind === node.kind);
    if (entry) {
      // A step still carrying its old type's default name and prompt takes the new type's; edited ones are kept.
      if (!old || node.name === old.name) node.name = entry.name;
      if (!old || node.prompt === old.prompt) node.prompt = entry.prompt;
      node.kind = entry.kind;
    }
  }
  else if (node && field === 'n.name') node.name = String(value).trim() || node.name;
  else if (node && field === 'n.prompt') node.prompt = String(value).trim() ? String(value) : node.prompt;
  else if (node && field === 'n.resume') node.resume = Boolean(value);
  else if (node && field === 'n.interactive') node.interactive = Boolean(value);
  else if (node && ['n.provider', 'n.model', 'n.effort', 'n.permissionMode'].indexOf(field) >= 0) setOptional(node, field.slice(2), value === 'default' ? '' : value);
  else if (node && ['n.mcp', 'n.disablePlugins'].indexOf(field) >= 0) { const list = pipeList(value); if (list) node[field.slice(2)] = list; else delete node[field.slice(2)]; }
}

function pipeOnChange(event) {
  const element = event.target;
  const field = element && element.getAttribute ? element.getAttribute('data-pipe-field') : null;
  if (!field || !pipeDlg) return;
  try {
    pipeApplyField(field, element);
    pipeDlg.problem = '';
    pipeDlg.dirty = true;
  } catch (err) {
    pipeDlg.problem = err.message;
  }
  pipeRedraw();
}

/** Writes the worker's pipelines (with this one added, replaced or removed) and reloads the page's view of them. */
async function pipePersist(name, pipelines, done) {
  const result = await (await api('/api/worker-pipelines', { method: 'POST', body: JSON.stringify({ name, pipelines }) })).json();
  if (!result.ok) throw new Error(result.error || 'could not save the pipelines');
  delete workerPipelinesCache[name];
  toast(done);
  if (currentView === 'config') renderConfig();
}

/**
 * Adds a trigger or a step. Joined to anchor (the selected node, or the node it was dropped on): a Start or Resume
 * feeds a step, a Pause or End and a new step follow it. Without an anchor it stands alone.
 */
function pipeAddElement(el, anchor) {
  const state = pipeDlg;
  if (!state) return;
  const pipeline = state.pipeline;
  const picked = pipeline.nodes.find((other) => other.id === anchor);
  const isEnd = (node) => node && node.type === 'event' && node.kind === 'end';
  let node;
  if (el === 'step') {
    const entry = (state.catalogue || []).find((candidate) => candidate.kind === 'custom') || { kind: 'custom', name: 'Step', prompt: 'Describe what this session should do for {issue} ({title}).' };
    node = { id: pipeUniqueId(pipeline, 's-step'), type: 'step', kind: entry.kind, name: entry.name, prompt: entry.prompt, resume: false };
  } else {
    const source = (PIPE_SOURCES[el] || [])[0];
    node = { id: pipeUniqueId(pipeline, 'e-' + el), type: 'event', kind: el };
    if (source) { node.source = source; node.filter = {}; }
    if (el === 'resume') node.message = 'Resume: {message}';
  }
  pipeline.nodes.push(node);
  if (picked) {
    if (el === 'start' || el === 'resume') { if (picked.type === 'step') pipeline.edges.push({ from: node.id, to: picked.id }); }
    else if (!isEnd(picked)) pipeline.edges.push({ from: picked.id, to: node.id });
  }
  state.selected = node.id;
  state.dirty = true;
  state.problem = '';
  pipeRedraw();
}

async function pipeOnClick(event) {
  const target = event.target && event.target.closest ? event.target.closest('[data-pipe-act], [data-pipe-node], [data-pipe-el]') : null;
  if (!target || !pipeDlg) return;
  const state = pipeDlg;
  const pipeline = state.pipeline;
  const act = target.getAttribute('data-pipe-act');
  const touch = () => { state.dirty = true; state.problem = ''; pipeRedraw(); };
  if (target.hasAttribute('data-pipe-el')) { pipeAddElement(target.getAttribute('data-pipe-el'), state.selected); return; }
  const nodeId = target.getAttribute('data-pipe-node');
  if (nodeId) {
    if (state.connect && state.connect !== nodeId) {
      if (pipeline.edges.some((edge) => edge.from === state.connect && edge.to === nodeId)) { state.problem = 'There is already an arrow between those two.'; state.connect = null; pipeRedraw(); return; }
      pipeline.edges.push({ from: state.connect, to: nodeId });
      state.connect = null;
      state.selected = nodeId;
      touch();
      return;
    }
    state.connect = null;
    state.selected = nodeId;
    pipeRedraw();
    return;
  }
  if (act === 'cancel') { await pipeClose(); return; }
  if (act === 'connect') { state.connect = state.connect ? null : state.selected; pipeRedraw(); return; }
  if (act === 'drop-edge') { pipeline.edges.splice(Number(target.getAttribute('data-pipe-index')), 1); touch(); return; }
  if (act === 'drop-node') {
    pipeline.nodes = pipeline.nodes.filter((node) => node.id !== state.selected);
    pipeline.edges = pipeline.edges.filter((edge) => edge.from !== state.selected && edge.to !== state.selected);
    state.selected = null; state.connect = null;
    touch();
    return;
  }
  if (act === 'save') {
    const data = workerPipelinesCache[state.worker];
    if (!data || !data.pipelines) { state.problem = 'The pipelines are still loading; try again in a moment.'; pipeRedraw(); return; }
    const list = data.pipelines.filter((candidate) => candidate.id !== pipeline.id);
    const at = data.pipelines.findIndex((candidate) => candidate.id === pipeline.id);
    list.splice(at < 0 ? list.length : at, 0, pipeline);
    try {
      await pipePersist(state.worker, list, 'Pipeline saved');
      state.dirty = false;
      pipeDlg = null;
      pipeDialog().close();
    } catch (err) {
      state.problem = err.message;
      pipeRedraw();
    }
  }
}

$('configView').addEventListener('click', async (event) => {
  const target = event.target && event.target.closest ? event.target.closest('[data-pipe-list]') : null;
  if (!target) return;
  const name = target.getAttribute('data-pipe-worker');
  const act = target.getAttribute('data-pipe-list');
  const id = target.getAttribute('data-pipe-id');
  const data = workerPipelinesCache[name];
  if (!data || !data.pipelines) return;
  if (act === 'add') { pipeOpen(name, null); return; }
  if (act === 'edit') { pipeOpen(name, id); return; }
  try {
    if (act === 'remove') {
      const found = data.pipelines.find((candidate) => candidate.id === id);
      if (!found || !(await askConfirm('Remove the pipeline “' + found.name + '” from this worker? Its instances stay in the list; nothing new starts from it.', 'Remove pipeline'))) return;
      await pipePersist(name, data.pipelines.filter((candidate) => candidate.id !== id), 'Pipeline removed');
    } else if (act === 'reset') {
      if (!(await askConfirm('Throw away this worker’s own pipelines and use the generated defaults again?', 'Reset pipelines'))) return;
      const result = await (await api('/api/worker-pipelines', { method: 'POST', body: JSON.stringify({ name, reset: true }) })).json();
      if (!result.ok) throw new Error(result.error || 'could not reset the pipelines');
      delete workerPipelinesCache[name];
      toast('Pipelines are back to the defaults');
      if (currentView === 'config') renderConfig();
    }
  } catch (err) {
    problem.textContent = err.message;
  }
});

function pipelinesCard(names) {
  const body = names.map((name) => {
    const data = workerPipelinesCache[name];
    if (!data) { void loadWorkerPipelines(name); return '<p class="muted">Loading…</p>'; }
    if (data.loading) return '<p class="muted">Loading…</p>';
    if (data.error) return '<p class="bad">' + esc(data.error) + '</p>';
    const head = names.length > 1 ? '<p class="cfg-sub">' + esc(name) + '</p>' : '';
    const nameOf = {};
    data.pipelines.forEach((pipeline) => { nameOf[pipeline.id] = pipeline.name; });
    const workerInfo = (snapshot.workers || []).find((entry) => entry.name === name) || {};
    const modelOf = (node) => [node.provider || workerInfo.profile || '', node.model || workerInfo.model || '', node.effort || ''].filter(Boolean).join(' · ') || 'worker default';
    const worker = ' data-pipe-worker="' + esc(name) + '"';
    const items = data.pipelines.map((pipeline) => {
      const control = pipelineSwitch(name, pipeline);
      const steps = pipeline.nodes.filter((node) => node.type === 'step');
      const models = steps.length
        ? '<div class="pipe-models">' + steps.map((node) => '<span class="pipe-model"><b>' + esc(node.name) + '</b>' + esc(modelOf(node)) + '</span>').join('') + '</div>'
        : '';
      return '<div class="pipe-item' + (control.on ? '' : ' off') + '"><div class="pipe-item-head">'
        + '<div class="pipe-item-text"><strong>' + esc(pipeline.name) + '</strong><span class="muted">' + esc(pipelineWhen(name, pipeline)) + '</span></div>'
        + control.html
        + '<details class="menu"><summary title="More">⋮</summary><div class="menu-pop"><button type="button" data-pipe-list="edit" data-pipe-id="' + esc(pipeline.id) + '"' + worker + '>Edit triggers and steps</button><button type="button" class="bad" data-pipe-list="remove" data-pipe-id="' + esc(pipeline.id) + '"' + worker + '>Remove</button></div></details></div>'
        + models
        + '<details class="pipe-thumb"><summary><span class="when-closed">Show diagram</span><span class="when-open">Hide diagram</span></summary>' + (pipeline.nodes.length ? pipeSvg(pipeline, {}) : '<span class="muted">Empty: edit it to add triggers and steps.</span>') + '</details></div>';
    }).join('');
    const bar = '<div class="row-actions" style="margin:8px 0"><button type="button" class="primary" data-pipe-list="add"' + worker + '>Add pipeline</button>'
      + (data.source === 'custom' ? '<button type="button" data-pipe-list="reset"' + worker + '>Reset to defaults</button>' : '')
      + '<span class="muted">' + (data.source === 'custom' ? 'Customised: this worker has its own pipelines.' : 'Defaults, generated from the repository stages and team settings; the first change makes a customised copy.') + '</span></div>';
    const rows = (data.instances || []).map((instance) => '<tr><td>' + esc(nameOf[instance.pipeline] || instance.pipeline) + '</td><td><code>' + esc(instance.key) + '</code></td><td>' + esc(instance.state) + (instance.waitingFor ? ' <span class="muted">· ' + esc(instance.waitingFor) + '</span>' : '') + '</td><td class="muted">' + esc(new Date(instance.updatedAt).toLocaleString()) + '</td></tr>').join('');
    const instances = '<p class="cfg-sub">Instances</p>' + (rows ? '<div class="table-wrap"><table class="cfg-table"><thead><tr><th>Pipeline</th><th>Issue</th><th>State</th><th>Updated</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<p class="muted">None running or recent.</p>');
    return head + bar + (items || '<p class="muted">No pipelines yet.</p>');
  }).join('');
  return cfgCard('Pipelines', 'What this worker does and what starts it: events (circles) start, wait for or end an instance, steps (boxes) are sessions. The provider, model, prompt and tools of each stage are set on its step. Edit opens the editor; changes apply when you save the pipeline.', body || '<p class="muted">No workers.</p>');
}

let readinessCache = {};

/** The team's switch for waking its Team Manager when next work runs low, for the manager named. */
/** The team a Team Manager's pipelines belong to, and its settings (for the switches the app's own events use). */
function managerTeam(managerName) {
  const project = activeProject();
  const manager = workersOf(project).find((worker) => worker.name === managerName && worker.role === 'manager');
  if (!manager) return null;
  const team = teamIdOf(manager);
  const data = teamSettingsCache[project.id + '/' + team];
  return { team, settings: (data && data.settings) || {} };
}

/** When a pipeline starts, in words: its start triggers. */
function pipelineWhen(workerName, pipeline) {
  const team = managerTeam(workerName);
  const at = team && team.settings.dailyNoteAt ? team.settings.dailyNoteAt : '09:00';
  const said = pipeline.nodes.filter((node) => node.type === 'event' && node.kind === 'start').map((node) => {
    const filter = node.filter || {};
    const words = Array.isArray(filter.contains) ? filter.contains : [];
    switch (node.source) {
      case 'github.label': return 'when an issue gets ' + (filter.label ? 'the label ' + filter.label : 'a label');
      case 'github.status': return filter.status === 'human-review' ? 'when an item is ready for review' : filter.status === 'blocked' || filter.waiting ? 'when an item waits for an answer' : 'when an issue is ' + (filter.status || 'in a state');
      case 'github.issue': return 'when an issue ' + (filter.state === 'closed' ? 'is closed' : 'is open') + (filter.label ? ' with ' + filter.label : '');
      case 'slack.message': return filter.issue === 'any' ? 'any other message in Slack' : 'when asked in Slack' + (words.length ? ' (' + words.slice(0, 3).join(', ') + (words.length > 3 ? '…' : '') + ')' : '');
      case 'team.next-work-low': return 'when the team runs low on next work';
      case 'team.attention': return 'when an issue is opened, stuck 3 days or waiting a day';
      case 'team.daily-note': return 'every day at ' + at;
      default: return node.source || 'by hand';
    }
  });
  const text = said.length ? said.join('; or ') : 'never: it has no start trigger';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The On/Off switch of a pipeline. The app's own team events (low on work, attention, daily note) follow the team's
 * setting; any other pipeline is switched on or off itself (which gives the worker its own copy of the pipelines).
 */
function pipelineSwitch(workerName, pipeline) {
  const sw = (attrs, on, title) => '<label class="switch" title="' + esc(title) + '"><input type="checkbox" ' + attrs + (on ? ' checked' : '') + '><span></span></label>';
  const source = (wanted) => pipeline.nodes.some((node) => node.type === 'event' && node.source === wanted);
  const team = managerTeam(workerName);
  if (team) {
    const ids = 'data-team-id="' + esc(team.team) + '"';
    if (source('team.daily-note')) {
      const on = pipeline.enabled && team.settings.dailyNoteAt !== false;
      const at = team.settings.dailyNoteAt || '09:00';
      return { on, html: '<span class="pipe-switch"><input type="time" class="pipe-time" data-team-setting="dailyNoteAt" ' + ids + ' value="' + esc(at) + '"' + (on ? '' : ' disabled') + '>' + sw('data-team-setting="dailyNoteOn" ' + ids, on, on ? 'On: turn off the daily note' : 'Off: turn on the daily note') + '</span>' };
    }
    if (source('team.attention')) {
      const on = pipeline.enabled && team.settings.signals !== false;
      return { on, html: '<span class="pipe-switch">' + sw('data-team-setting="signals" ' + ids, on, 'Checked by the app, without a model; each thing is shown once') + '</span>' };
    }
  }
  const on = pipeline.enabled;
  const low = team && source('team.next-work-low')
    ? '<label class="check pipe-also" title="Also start it when fewer items are marked as next work than the team has Contributors on"><input type="checkbox" data-team-setting="nextWork" data-team-id="' + esc(team.team) + '"' + (team.settings.nextWork !== false ? ' checked' : '') + (on ? '' : ' disabled') + '> also when the team runs low</label>'
    : '';
  return { on, html: '<span class="pipe-switch">' + low + sw('data-pipe-enable="' + esc(pipeline.id) + '" data-pipe-worker="' + esc(workerName) + '"', on, on ? 'On: turn this pipeline off' : 'Off: turn this pipeline on') + '</span>' };
}

function readinessCard(project) {
  const data = readinessCache[project.id];
  let body;
  if (!data) body = '<p class="muted">Checks Slack, the channels, the Team Managers, the contributors and the project board, and tells you what to fix before a sprint. It only reads.</p><div class="actions"><button class="primary" data-readiness-run="' + esc(project.id) + '">Check now</button></div>';
  else if (data.loading) body = '<p class="muted">Checking…</p>';
  else if (data.error) body = '<p class="bad">' + esc(data.error) + '</p><div class="actions"><button data-readiness-run="' + esc(project.id) + '">Check again</button></div>';
  else {
    const rows = data.checks.map((entry) => '<tr><td class="nowrap rd-' + esc(entry.state) + '">' + (entry.state === 'ok' ? '● ok' : entry.state === 'warn' ? '● check' : '● fix') + '</td><td><strong>' + esc(entry.title) + '</strong><div class="muted" style="font-size:12px">' + esc(entry.detail) + '</div></td></tr>').join('');
    const bad = data.checks.filter((entry) => entry.state === 'bad').length;
    const warn = data.checks.filter((entry) => entry.state === 'warn').length;
    body = '<p>' + (bad ? '<span class="bad">' + bad + ' to fix</span>' : '<span class="rd-ok">Nothing to fix</span>') + (warn ? ' · ' + warn + ' to check' : '') + '</p><div class="table-wrap"><table class="cfg-table"><tbody>' + rows + '</tbody></table></div><div class="actions"><button data-readiness-run="' + esc(project.id) + '">Check again</button></div>';
  }
  return cfgCard('Ready to run on its own?', 'Before a sprint: can the Team Manager and the contributors work through Slack without you?', body);
}

$('configView').addEventListener('click', async (event) => {
  const button = event.target && event.target.closest ? event.target.closest('[data-readiness-run]') : null;
  if (!button) return;
  const id = button.getAttribute('data-readiness-run');
  readinessCache[id] = { loading: true };
  if (currentView === 'config') renderConfig();
  try {
    const data = await (await api('/api/readiness?projectId=' + encodeURIComponent(id))).json();
    readinessCache[id] = data.error ? { error: data.error } : data;
  } catch (err) {
    readinessCache[id] = { error: err.message };
  }
  if (currentView === 'config') renderConfig();
});

function cfgCard(title, help, body) {
  return '<section class="cfg-card config-card"><header><h3>' + title + '</h3>' + (help ? '<p class="muted">' + help + '</p>' : '') + '</header><div class="cfg-body">' + body + '</div></section>';
}

function cfgPrompt(id, label, value, resetable) {
  return '<div class="cfg-prompt"><div class="cfg-prompt-head"><label for="' + id + '">' + label + '</label>' + (resetable ? '<button class="link" data-reset-prompt="' + id + '" type="button">Reset to default</button>' : '') + '</div><textarea id="' + id + '">' + esc(value) + '</textarea></div>';
}

function cfgSaveBar(buttonId, label, teamId) {
  return '<div class="cfg-savebar"><span id="cfgDirty" class="muted"></span><button id="' + buttonId + '" class="primary" data-team-save="' + esc(teamId) + '">' + label + '</button></div>';
}

/** Who a Team Manager asks above it: the project's Project Manager, in the project channel (the company's Waiting rule). */
function escalationText() {
  const pm = workersOf(activeProject()).find((worker) => worker.role === 'pm');
  return pm ? (pm.displayName || pm.name) + ', the Project Manager, in the project channel' : 'the Project Manager, in the project channel';
}

function teamPane(team, part, profiles, efforts, workers) {
  const project = activeProject();
  const key = project.id + '/' + team.id;
  const data = teamSettingsCache[key];
  if (!data) { void loadTeamSettings(team.id); return '<p class="muted">Loading…</p>'; }
  if (data.error) return '<p class="bad">' + esc(data.error) + '</p>';
  const settings = data.settings || {};
  const profileOpts = (selected) => profiles.map((profile) => '<option' + (profile === selected ? ' selected' : '') + '>' + esc(profile) + '</option>').join('');
  const effortOpts = (selected) => '<option value="">default</option>' + efforts.map((effort) => '<option' + (effort === selected ? ' selected' : '') + '>' + esc(effort) + '</option>').join('');
  if (part === 'members') {
    const members = workers.filter((worker) => teamIdOf(worker) === team.id && worker.role !== 'manager' && worker.role !== 'advisor');
    const rows = members.map((worker) => '<tr>'
      + '<td data-label="Contributor"><strong title="Worker id: ' + esc(worker.name) + '">' + esc(worker.displayName || worker.name) + '</strong></td>'
      + '<td data-label="Provider · model">' + esc((worker.profile || '') + (worker.model ? ' · ' + worker.model : '')) + '</td>'
      + '<td data-label="State">' + esc(worker.status === 'running' ? 'on' : worker.status || 'stopped') + '</td>'
      + '<td class="nowrap"><button data-config-scope="collab:' + esc(team.id) + ':' + esc(worker.name) + '">Open settings</button></td></tr>').join('');
    return cfgCard('Contributors', 'Each contributor works one issue at a time and has its own settings page (also listed in the menu on the left): provider and model, Slack persona, scope and schedule, pipelines (with the provider, model and prompt of each stage). The cards below apply to the whole team.',
        '<div class="table-wrap"><table class="cfg-table phone-cards"><thead><tr><th>Contributor</th><th>Provider · model</th><th>State</th><th></th></tr></thead><tbody>' + (rows || '<tr><td colspan="4" class="empty">No contributors yet.</td></tr>') + '</tbody></table></div>'
        + '<div class="actions"><button data-team-new-worker="' + esc(team.id) + '">+ Contributor</button></div>')
      // The team's conventions are the company's (its repositories' rules and each worker's brief): the app keeps no second copy.
      + cfgCard('What the contributors load', 'For every contributor of this team, instead of the pipeline default: every MCP tool and plugin skill is sent to the model on each turn, so loading less is cheaper. A contributor’s own pipeline step can still choose otherwise. Applies to stage sessions started from now on.',
        loadsPicker('tw', settings))
      + pipelinesCard(members.map((worker) => worker.name))
      + cfgSaveBar('saveTeamMembers', 'Save what they load', team.id);
  }
  const manager = data.manager;
  if (!manager) return '<p class="bad">This team has no Team Manager. Reload the page; one is created automatically.</p>';
  const mgr = settings.manager || {};
  const prompts = mgr.prompts || {};
  return cfgCard('Provider and model', 'Used for the manager’s sessions and for choosing the next issue.',
      '<div class="form-row"><label>Provider<select id="tmProfile">' + profileOpts(manager.profile) + '</select></label><label>Model<input id="tmModel" value="' + esc(manager.model || '') + '"></label><label>Effort<select id="tmEffort">' + effortOpts(manager.effort) + '</select></label></div>'
      + lightRow('tm', manager.light, profiles, efforts))
    + cfgCard('What its sessions load', 'MCP servers and plugins for the Team Manager’s own sessions.', loadsPicker('tm', mgr))
    + cfgCard('Slack', 'The team’s channel (contributors and the Team Manager talk here; paste its id from channel details → About) and how the Team Manager appears in it.',
      '<div class="form-row"><label>Team channel (Slack id)<input id="tmSlack" placeholder="C0123456789" value="' + esc(settings.slackChannel || '') + '"></label><label>Asks above it<span class="readonly-field">' + esc(escalationText()) + '</span></label></div>'

      + '<div class="form-row"><label>Name<input id="tmDisplayName" value="' + esc((manager.persona && manager.persona.name) || manager.displayName || manager.name) + '"></label><label>Handle<input id="tmPersonaHandle" placeholder="tm" value="' + esc((manager.persona && manager.persona.handle) || '') + '"></label><label>Also answers to<input id="tmPersonaAliases" placeholder="paul" value="' + esc(((manager.persona && manager.persona.aliases) || []).join(', ')) + '"></label><label>Icon<input id="tmPersonaIcon" placeholder=":brain:" value="' + esc((manager.persona && manager.persona.icon) || '') + '"></label></div>'
      + (!settings.slackChannel && slackInfo && slackInfo.botTokenSet ? '<div class="actions"><button data-slack-create="' + esc(project.id) + '" data-slack-team="' + esc(team.id) + '">Create #' + esc(slackSlug(project.name)) + '-' + esc(team.id) + '-team</button></div>' : (!settings.slackChannel && !slackInfo ? (void loadSlack(), '') : '')))
    + cfgSaveBar('saveTeamManager', 'Save Team Manager', team.id)
    + briefCard(manager.name)
    + pipelinesCard([manager.name]);
}

function renderConfig() {
  unmountWorkerPanes();
  collaboratorOnPage = '';
  const project = activeProject();
  const view = $('configView');
  const scrollTop = view.scrollTop;
  const textareaScrolls = [...view.querySelectorAll('textarea')].map((area) => area.scrollTop);
  const profiles = workerDefaults && workerDefaults.profiles ? Object.keys(workerDefaults.profiles) : [];
  const efforts = (workerDefaults && workerDefaults.efforts) || ['low', 'medium', 'high'];
  const workers = workersOf(project);
  const pmProfileName = pmSettings.profile || (profiles[0] || '');
  const pmProfile = (workerDefaults && workerDefaults.profiles && workerDefaults.profiles[pmProfileName]) || {};
  const pmModel = pmSettings.model || pmProfile.model || '';
  const pmEffort = pmSettings.effort || pmProfile.effort || '';
  const triggers = pmSettings.triggers || {};
  const human = triggers.humanReview || {};
  const needs = triggers.needsHuman || {};
  const profileOptions = (selected) => profiles.map((profile) => '<option' + (profile === selected ? ' selected' : '') + '>' + esc(profile) + '</option>').join('');
  const effortOptions = (selected) => '<option value="">default</option>' + efforts.map((effort) => '<option' + (effort === selected ? ' selected' : '') + '>' + esc(effort) + '</option>').join('');
  const pipelines = configRepos.map((repo) => '<details style="margin-top:6px"><summary><code>' + esc(repo.nameWithOwner) + '</code> → <span class="muted">' + esc(repo.path) + '</span></summary>'
    + '<p class="muted" style="font-size:11px">Stages from <code>' + esc(repo.pipelineFile || '.softdev/pipeline.json') + '</code> (read-only here; edit that file to change them).</p>'
    + (repo.stageDetails || []).map((stage) => '<div style="margin:6px 0"><strong>' + esc(stage.name) + '</strong> <code>' + esc(stage.label) + '</code>' + (stage.interactive ? ' · interactive' : '') + (stage.types && stage.types.length ? ' · types: ' + esc(stage.types.join(', ')) : '') + '<div class="muted" style="font-size:11px;margin-top:3px">Loads: MCP ' + esc(stage.mcp === undefined ? 'everything configured' : stage.mcp.length ? stage.mcp.join(', ') : 'none') + (stage.disablePlugins && stage.disablePlugins.length ? ' · plugins off: ' + esc(stage.disablePlugins.join(', ')) : '') + '</div><pre class="advice-comment">' + esc(stage.prompt) + '</pre></div>').join('')
    + '</details>').join('');
  const teamList = project ? project.teams : [];
  const managerOf = (team) => workers.find((worker) => teamIdOf(worker) === team.id && worker.role === 'manager');
  const membersOf = (team) => workers.filter((worker) => teamIdOf(worker) === team.id && worker.role !== 'manager' && worker.role !== 'advisor');
  const teamRows = teamList.map((team) => {
    const manager = managerOf(team);
    return '<tr><td data-label="Team"><strong>' + esc(team.name) + '</strong></td><td data-label="Manager">' + (manager ? esc(manager.status === 'running' ? 'on' : manager.status || 'stopped') : '<span class="bad">missing</span>') + '</td><td data-label="Contributors">' + membersOf(team).length + '</td>'
      + '<td class="nowrap"><button data-config-scope="team:' + esc(team.id) + ':manager">Team Manager</button> <button data-config-scope="team:' + esc(team.id) + ':members">Contributors</button></td></tr>';
  }).join('');
  const projectPane = project
    ? cfgCard('Project', 'The GitHub owner and the repositories every team of this project works on.',
        '<p><strong>' + esc(project.name) + '</strong> · ' + esc(project.owner) + '</p><p class="muted">' + esc(project.repos.join(', ') || 'no repositories') + '</p><div class="actions"><button data-project-settings="1">Edit project</button></div>')
      + cfgCard('Teams', 'Each team has a Team Manager and its contributors, and its own prompts and tool limits.',
        '<div class="table-wrap"><table class="cfg-table phone-cards"><thead><tr><th>Team</th><th>Manager</th><th>Contributors</th><th></th></tr></thead><tbody>' + (teamRows || '<tr><td colspan="4" class="empty">No teams yet.</td></tr>') + '</tbody></table></div><div class="actions"><button data-new-team="1">+ New team</button></div>')
      + readinessCard(project)
      + slackCard(project)
    : '<p class="muted">Create a project first.</p>';
  const pmWorker = workers.find((worker) => worker.role === 'pm');
  const pmPane = (pmWorker ? projectManagerPane(pmWorker, profiles, efforts) : cfgCard('Project Manager', 'Every project has a Project Manager. It is created when the owner (softdev serve) starts.', '<p class="muted">Restart the owner to create it.</p>'))
    + cfgCard('What its sessions load', 'MCP servers and plugins the Project Manager’s sessions load. Every tool is sent to the model on each turn, so loading less is cheaper.', loadsPicker('pm', pmSettings) + '<div class="actions"><button id="savePmLoads" class="primary">Save</button></div>');
  const pipelinePane = cfgCard('Pipelines', 'The stages of each repository, read from its pipeline file (edit that file to change them). A worker starts a stage in the repository folder of the issue; the stage label and pipeline choose the prompt and whether the session is headless or interactive.', pipelines || '<p class="muted">No configured repositories.</p>');
  const advisors = workers.filter((worker) => worker.role === 'advisor');
  const scopes = [{ id: 'project' }, { id: 'pm' }, { id: 'advisors' }].concat(advisors.map((worker) => ({ id: 'advisor:' + worker.name })), ...teamList.map((team) => [{ id: 'team:' + team.id + ':manager' }, { id: 'team:' + team.id + ':members' }].concat(membersOf(team).map((worker) => ({ id: 'collab:' + team.id + ':' + worker.name })))), [{ id: 'pipelines' }]);
  if (!scopes.some((entry) => entry.id === configScope)) configScope = 'project';
  let main = '';
  let crumb = project ? project.name : '';
  if (configScope === 'project') main = projectPane;
  else if (configScope === 'pm') { main = pmPane; crumb += ' › Project Manager'; }
  else if (configScope === 'pipelines') { main = pipelinePane; crumb = 'Pipelines'; }
  else if (configScope === 'advisors') { main = advisorsPane(advisors); crumb += ' › Advisors'; }
  else if (configScope.startsWith('advisor:')) {
    const worker = advisors.find((entry) => 'advisor:' + entry.name === configScope);
    main = worker ? advisorPane(worker, profiles, efforts) : '<p class="muted">This Advisor no longer exists.</p>';
    crumb += ' › Advisors › ' + (worker ? (worker.displayName || worker.name) : '');
  }
  else {
    const parts = configScope.split(':');
    const team = teamList.find((entry) => entry.id === parts[1]);
    if (parts[0] === 'collab') {
      const worker = membersOf(team || { id: parts[1] }).find((entry) => entry.name === parts[2]);
      main = team && worker ? collaboratorPane(team, worker, profiles, efforts) : '<p class="muted">This contributor no longer exists.</p>';
      crumb += ' › ' + (team ? team.name : '') + ' › ' + (worker ? (worker.displayName || worker.name) : parts[2]);
    } else {
      main = team ? teamPane(team, parts[2], profiles, efforts, workers) : '';
      crumb += ' › ' + (team ? team.name : '') + ' › ' + (parts[2] === 'members' ? 'Contributors' : 'Team Manager');
    }
  }
  const navItem = (projectId, scope, label, level) => '<button data-config-project="' + esc(projectId) + '" data-config-scope="' + esc(scope) + '" class="lvl' + level + ((projectId === (project ? project.id : '') && configScope === scope) ? ' on' : '') + '">' + esc(label) + '</button>';
  let nav = '<nav class="config-nav">';
  for (const entry of projects()) {
    const isActive = project && entry.id === project.id;
    const open = isActive ? !configNavClosed.has(entry.id) : configNavOpen.has(entry.id);
    nav += '<button class="cfg-proj' + (isActive ? ' active' : '') + '" data-config-project-toggle="' + esc(entry.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '"><span class="chev">' + (open ? '▾' : '▸') + '</span>' + esc(entry.name) + '</button>';
    if (open) {
      const pmOf = workersOf(entry).find((candidate) => candidate.role === 'pm');
      nav += navItem(entry.id, 'project', 'Overview', 1) + navItem(entry.id, 'pm', 'Project Manager' + (pmOf ? ' · ' + (pmOf.displayName || pmOf.name) : ''), 1);
      nav += navItem(entry.id, 'advisors', 'Advisors', 1);
      for (const worker of workersOf(entry).filter((candidate) => candidate.role === 'advisor')) nav += navItem(entry.id, 'advisor:' + worker.name, worker.displayName || worker.name, 2);
      for (const team of entry.teams || []) {
        const tm = workersOf(entry).find((candidate) => teamIdOf(candidate) === team.id && candidate.role === 'manager');
        nav += '<div class="cfg-team" style="' + teamTone(entry, team.id) + '">' + esc(team.name) + '</div>' + navItem(entry.id, 'team:' + team.id + ':manager', 'Team Manager' + (tm ? ' · ' + (tm.displayName || tm.name) : ''), 2) + navItem(entry.id, 'team:' + team.id + ':members', 'Contributors', 2);
        for (const worker of workersOf(entry).filter((candidate) => teamIdOf(candidate) === team.id && candidate.role !== 'manager' && candidate.role !== 'advisor')) {
          nav += navItem(entry.id, 'collab:' + team.id + ':' + worker.name, worker.displayName || worker.name, 3);
        }
      }
    }
  }
  nav += '</nav>';
  const phone = narrowLayout();
  let html;
  if (phone && !configPhoneOpen) {
    html = '<h2 style="margin:2px 0 6px">Configuration</h2>'
      + '<p class="muted" style="font-size:12px;margin:0 0 12px">Pick a project, a role or a team to open it.</p>'
      + '<div class="config-phone-list">' + nav + '</div>';
  } else if (phone) {
    html = '<button id="configBack" class="back" title="Back to the list of projects, roles and teams">← Configuration</button>'
      + '<div class="config-crumb">' + esc(crumb) + '</div><h2 style="margin:2px 0 14px">Configuration</h2>'
      + '<div class="config-main">' + main + '</div>';
  } else {
    html = '<div class="config-crumb">' + esc(crumb) + '</div><h2 style="margin:2px 0 14px">Configuration</h2>'
      + '<div class="config-layout">' + nav + '<div class="config-main">' + main + '</div></div>';
  }
  view.innerHTML = html;
  mountWorkerPanes();
  view.scrollTop = scrollTop;
  [...view.querySelectorAll('textarea')].forEach((area, index) => {
    if (textareaScrolls[index] !== undefined) area.scrollTop = textareaScrolls[index];
  });
}
function renderArchive() {
  const closed = snapshot.issues.filter((issue) => issue.state === 'CLOSED' || issueMeta(issue).closed);
  const generic = snapshot.runs.filter((run) => run.kind === 'generic' && !run.live).slice().sort((x, y) => String(y.startedAt).localeCompare(String(x.startedAt)));
  const projectNames = [...new Set([
    ...closed.map((info) => { const project = projectForIssue(info.issue); return project ? project.name : ''; }),
    ...generic.map((run) => run.project || ''),
  ].filter(Boolean))].sort();
  const projectKey = projectNames.join('|');
  if (projectKey !== archiveProjectKey) {
    archiveProjectKey = projectKey;
    $('archiveProject').innerHTML = '<option value="">all projects</option>' + projectNames.map((name) => '<option' + (name === archiveProject ? ' selected' : '') + '>' + esc(name) + '</option>').join('');
  }
  const query = archiveQuery.trim().toLowerCase();
  const rows = [];
  const tone = (outcome) => outcome === 'completed' || outcome === 'done' ? 'ok' : /fail|interrupt|error/.test(outcome) ? 'bad' : '';
  if (archiveKind !== 'session') {
    for (const info of closed) {
      const meta = issueMeta(info);
      const project = projectForIssue(info.issue);
      const projectName = project ? project.name : '';
      if (archiveProject && projectName !== archiveProject) continue;
      if (query && ![info.issue, info.worker, meta.stage, projectName].join(' ').toLowerCase().includes(query)) continue;
      rows.push('<tr><td><a href="#" data-issue-select="' + esc(info.issue) + '">' + esc(info.issue) + '</a></td><td><span class="pill">issue</span></td><td>' + esc(info.worker || 'Manual') + '</td><td>' + esc(meta.stage || '—') + '</td><td>' + esc(projectName || '—') + '</td><td><span class="pill">closed</span></td><td><button class="small" data-transcript-issue="' + esc(info.issue) + '">Latest log</button></td></tr>');
    }
  }
  if (archiveKind !== 'issue') {
    for (const run of generic) {
      if (archiveProject && (run.project || '') !== archiveProject) continue;
      if (query && ![run.issue, run.stage, run.project, run.outcome].join(' ').toLowerCase().includes(query)) continue;
      const outcome = run.outcome || 'ended';
      rows.push('<tr><td>' + esc(run.issue) + '</td><td><span class="pill">session</span></td><td>Manual</td><td>' + esc(run.stage || 'generic') + '</td><td>' + esc(run.project || '—') + '</td><td><span class="pill ' + tone(outcome) + '">' + esc(outcome) + '</span></td><td class="muted">' + esc(when(run.startedAt)) + '</td></tr>');
    }
  }
  $('archiveStats').innerHTML = [['Closed issues', closed.length], ['Ended sessions', generic.length]].map((stat) => '<div class="stat"><div class="label">' + stat[0] + '</div><div class="value">' + stat[1] + '</div></div>').join('');
  $('archiveCount').textContent = rows.length + ' shown';
  $('archive').innerHTML = rows.length ? rows.join('') : '<tr><td colspan="7" class="empty">' + (closed.length || generic.length ? 'Nothing matches the filters.' : 'Nothing archived yet.') + '</td></tr>';
}

function renderAll() {
  // Only the page that is open is highlighted: a factory page, or the project.
  document.querySelectorAll('#global [data-view]').forEach((button) => button.classList.toggle('active', (document.body.classList.contains('global-view') || currentView === 'meetings') && button.dataset.view === currentView));
  const explorer = document.querySelector('#global [data-activity="explorer"]');
  if (explorer) explorer.classList.toggle('active', currentView === 'workspace' || currentView === 'worker');
  renderProjects();
  const editingWorkerName = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('inline-name') && $('hierarchy').contains(document.activeElement);
  if (!editingWorkerName) renderHierarchy();
  renderWorkspace();
  renderDashboard();
  renderNotifications();
  // Configuration is a form. Auto-refreshing it moved scroll and overwrote what a
  // person was reading or typing; rebuild it when it is opened, loaded or saved.
  if (!configLoaded) renderConfig();
  renderArchive();
}

function selectProject(id) {
  selectedProjectId = id;
  localStorage.setItem('softdev-project', id);
  selectedIssue = '';
  selectedRun = { issue: '', runId: '', title: '' };
  selectedWorker = '';
  workerPageData = null;
  pipeline = null;
  void loadPmSettings();
  currentView = 'workspace';
  document.body.classList.remove('global-view', 'meetings-view', 'show-global', 'show-hierarchy');
  localStorage.removeItem('softdev-issue');
  renderAll();
}

function selectIssue(key) {
  clearActionStatus();
  selectedIssue = key;
  selectedWorker = '';
  workerPageData = null;
  selectedRun = { issue: key, runId: '', title: '' };
  pipeline = null;
  currentView = 'workspace';
  localStorage.setItem('softdev-issue', key);
  const project = projectForIssue(key);
  if (project && project.id !== selectedProjectId) {
    selectedProjectId = project.id;
    localStorage.setItem('softdev-project', project.id);
  }
  document.body.classList.remove('global-view', 'meetings-view', 'show-global', 'show-hierarchy');
  renderAll();
  const live = runsFor(key).find((run) => run.live);
  if (live) selectRun(live.runId, false);
  void loadPipeline(key);
}

function selectWorker(name) {
  clearActionStatus();
  selectedWorker = name;
  selectedIssue = '';
  selectedRun = { issue: '', runId: '', title: '' };
  pipeline = null;
  currentView = 'worker';
  workerPageData = null;
  localStorage.removeItem('softdev-issue');
  document.body.classList.remove('global-view', 'meetings-view', 'show-global', 'show-hierarchy');
  renderAll();
  void loadWorkerPage(name);
}

async function loadWorkerPage(name) {
  if (!name || workerPageLoading) return;
  workerPageLoading = true;
  try {
    const data = await (await api('/api/worker?name=' + encodeURIComponent(name))).json();
    if (selectedWorker === name) {
      workerPageData = data;
      renderAll();
    }
  } catch (err) {
    if (selectedWorker === name) {
      workerPageData = { error: err.message, worker: { name, active: [], parked: [], blocked: {} }, events: [] };
      renderAll();
    }
  } finally {
    workerPageLoading = false;
  }
}

function selectRun(runId, rerender = true) {
  clearActionStatus();
  const run = runById(runId);
  if (!run) return;
  const generic = run.kind === 'generic';
  selectedWorker = '';
  workerPageData = null;
  selectedRun = { issue: generic ? '' : run.issue, runId, title: run.issue + (run.stage ? ' · ' + run.stage : '') };
  if (generic) selectedIssue = '';
  else selectedIssue = run.issue;
  currentView = 'workspace';
  document.body.classList.remove('global-view', 'meetings-view', 'show-global', 'show-hierarchy');
  disposeTerminal();
  if (rerender) renderAll();
  renderTerminal();
}

function setView(view) {
  // Configuration from the menu starts at its list on a phone; "Configure" asks for one page outright.
  if (view === 'config') {
    if (narrowLayout() && !openConfigPage) configPhoneOpen = false;
    openConfigPage = false;
  } else if (currentView === 'config') configPhoneOpen = false;
  currentView = view;
  setTimeout(syncMobileBar, 0);
  document.body.classList.toggle('meetings-view', view === 'meetings');
  if (view === 'dashboard' || view === 'notifications' || view === 'config' || view === 'settings' || view === 'archive' || view === 'week' || view === 'subscriptions') {
    selectedIssue = '';
    selectedRun = { issue: '', runId: '', title: '' };
    selectedWorker = '';
    workerPageData = null;
    localStorage.removeItem('softdev-issue');
    document.body.classList.add('global-view');
  } else {
    document.body.classList.remove('global-view');
  }
  document.body.classList.remove('show-global', 'show-hierarchy');
  document.querySelectorAll('#global [data-view]').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  renderAll();
  if (view === 'config') {
    renderConfig();
    if (!configLoaded) void loadConfigInfo();
  }
  if (view === 'settings' && !configLoaded) void loadConfigInfo();
  if (view === 'notifications') {
    renderNotifications();
    void loadNotificationSettings();
  }
  if (view === 'meetings') void loadMeetings();
  else stopMeetingPoll();
  if (view === 'week') void loadWeek();
  if (view === 'subscriptions') void loadSubscriptions(false);
}

/** Subscriptions: every provider's limits (where the provider shows them), spend, alerts and the pay-as-you-go budget. */
let subsData = null;
async function loadSubscriptions(refresh) {
  if (!subsData || refresh) {
    const view = $('subscriptionsView');
    if (view && !subsData) view.innerHTML = '<p class="muted">Reading the limits of every subscription…</p>';
  }
  try {
    subsData = await (await api('/api/subscriptions' + (refresh ? '?refresh=1' : ''))).json();
  } catch (err) {
    subsData = { error: err.message };
  }
  renderSubscriptions();
}

function limitBar(window, thresholds) {
  const used = Math.max(0, Math.min(100, window.usedPercent));
  const tone = used >= (thresholds[thresholds.length - 1] || 90) ? 'bad' : used >= (thresholds[0] || 80) ? 'warn' : 'ok';
  return '<div class="sub-window"><div class="sub-window-head"><span>' + esc(window.label) + '</span><span class="' + tone + '">' + used + '% used</span></div>'
    + '<div class="sub-bar"><i class="' + tone + '" style="width:' + used + '%"></i>' + thresholds.map((value) => '<b style="left:' + value + '%" title="alert at ' + value + '%"></b>').join('') + '</div>'
    + (window.resetsAt ? '<div class="muted sub-reset">resets ' + esc(compactWhen(window.resetsAt)) + '</div>' : '') + (window.note ? '<div class="muted sub-reset">' + esc(window.note) + '</div>' : '') + '</div>';
}

function renderSubscriptions() {
  const view = $('subscriptionsView');
  if (!view || currentView !== 'subscriptions') return;
  const data = subsData;
  if (!data) { view.innerHTML = '<p class="muted">Loading…</p>'; return; }
  if (data.error) { view.innerHTML = '<p class="bad">' + esc(data.error) + '</p>'; return; }
  const thresholds = data.thresholds || [80, 90];
  const kindText = { claude: 'Claude login (Claude Code)', agy: 'Google subscription (agy)', ollama: 'Ollama Cloud', payg: 'Pay as you go' };
  const cards = data.subscriptions.map((sub) => {
    const spend = sub.spend || {};
    const month = spend.month || {};
    const today = spend.today || {};
    const body = sub.billing === 'payg'
      ? (sub.balance ? '<div class="sub-balance"><span class="muted">Balance left</span><strong>' + esc(sub.balance.currency === 'USD' ? usdText(sub.balance.amount) : sub.balance.amount.toFixed(2) + ' ' + sub.balance.currency) + '</strong></div>' : '')
        + (sub.error ? '<p class="bad" style="font-size:12px">' + esc(sub.error) + '</p>' : '')
        + '<p class="muted">Paid per token: the budget below is its limit' + (sub.balance ? '' : '; this provider does not say what is left') + '.</p>'
      : sub.windows.length
        ? sub.windows.map((window) => limitBar(window, thresholds)).join('')
        : '<p class="muted">' + esc(sub.error || 'No limits reported yet.') + '</p>';
    return '<div class="config-card sub-card"><div class="sub-head"><div><strong>' + esc(sub.profile) + (sub.account ? ' · ' + esc(sub.account) : '') + '</strong>'
      + '<div class="muted">' + esc(kindText[sub.kind] || sub.kind) + (sub.kind === 'payg' ? '' : ' · ' + (sub.billing === 'payg' ? 'pay as you go' : 'subscription')) + '</div></div>'
      + (sub.asOf ? '<span class="muted" title="When these numbers were read">' + esc(compactWhen(sub.asOf)) + '</span>' : '') + '</div>'
      + '<div class="sub-body">' + body + '</div>'
      + '<div class="sub-spend muted">Today ' + esc(tokenText(today.totalTokens || 0)) + ' tokens' + (sub.billing === 'payg' ? ' · ' + esc(usdText(today.costUsd || 0)) : '')
      + ' · this month ' + esc(tokenText(month.totalTokens || 0)) + ' tokens' + (sub.billing === 'payg' ? ' · ' + esc(usdText(month.costUsd || 0)) : '') + '</div></div>';
  }).join('');
  const b = data.budget || {};
  const bs = b.settings || {};
  const budget = '<div class="config-card sub-budget"><h3>Pay-as-you-go budget</h3>'
    + '<p class="muted">Only for providers paid per token (' + esc(data.subscriptions.filter((sub) => sub.billing === 'payg').map((sub) => sub.profile).join(', ') || 'none yet') + '). When it is reached, new stage sessions wait; running ones finish. Subscriptions have the provider’s limits instead (above).</p>'
    + '<div class="form-row"><label>Per day (USD)<input id="budgetDailyUsd" type="number" min="0" step="0.5" value="' + esc(bs.dailyUsd == null ? '' : bs.dailyUsd) + '" placeholder="no limit"></label>'
    + '<label>Per month (USD)<input id="budgetMonthlyUsd" type="number" min="0" step="1" value="' + esc(bs.monthlyUsd == null ? '' : bs.monthlyUsd) + '" placeholder="no limit"></label>'
    + '<label>Spent today<span class="readonly-field">' + esc(usdText((b.today || {}).costUsd || 0)) + '</span></label><label>Spent this month<span class="readonly-field">' + esc(usdText((b.month || {}).costUsd || 0)) + '</span></label></div>'
    + (b.status && b.status.exceeded ? '<p class="bad">' + esc(b.status.reason || 'The budget is reached.') + '</p>' : '')
    + '<div class="actions"><button class="primary" data-subs-budget="1">Save budget</button></div></div>';
  const alerts = '<div class="config-card sub-alerts"><h3>Alerts</h3>'
    + '<p class="muted">When a subscription passes one of these percentages of a limit, the app warns you once in its own Slack channel, so you can change the model or provider of the work, or set a fallback (Settings → Fallbacks), before work stops.</p>'
    + '<div class="form-row"><label>Warn at (% of a limit)<input id="limitAlerts" value="' + esc(thresholds.join(', ')) + '"></label>'
    + '<label>App channel (Slack id)<input id="appChannelId" placeholder="C0123456789 (channel details → About)" value="' + esc(data.appChannel || '') + '"></label></div>'
    + '<p class="muted" style="font-size:11px">A channel made in Slack: paste its id here and invite the app to it (type /invite @ and the app’s name in the channel).</p>'
    + '<div class="actions"><button data-subs-alerts="1">Save</button>'
    + (data.appChannel ? '' : '<button class="primary" data-subs-create-channel="1" title="A Slack channel for the app itself (it was down, limits, fallbacks), apart from the company channels; it can go when the app goes">Create #softdev-app</button>')
    + '</div></div>';
  const fallbacks = (data.fallbacks || []).map((entry) => '<li>' + esc(entry.from.profile + (entry.from.model ? ' · ' + entry.from.model : ' · any model')) + ' → ' + esc(entry.to.profile + ' · ' + entry.to.model + (entry.to.effort ? ' · ' + entry.to.effort : '')) + '</li>').join('');
  const fallbackCard = '<div class="config-card"><h3>When a limit is reached</h3><p class="muted">First another account of the same subscription, with the same model and effort. Then these rules (Settings → Fallbacks); with none, work waits for the reset.</p>'
    + (fallbacks ? '<ul>' + fallbacks + '</ul>' : '<p class="muted">No fallback rule.</p>') + '</div>';
  view.innerHTML = '<div class="panel-head"><h2>Subscriptions</h2><span class="muted">Limits as each provider reports them, and what the work used</span><button data-subs-refresh="1" style="margin-left:auto" title="Reads every limit now. Claude only reports its limits in unattended runs: when its last reading is older than 30 minutes, this runs one tiny Haiku turn (a few thousand tokens) to read them.">Refresh</button></div>'
    + '<div class="sub-grid">' + cards + '</div>' + alerts + budget + fallbackCard;
}

document.addEventListener('click', async (event) => {
  const target = event.target instanceof Element ? event.target.closest('[data-subs-refresh], [data-subs-budget], [data-subs-alerts], [data-subs-create-channel]') : null;
  if (!target) return;
  try {
    if (target.dataset.subsRefresh) { await loadSubscriptions(true); return; }
    if (target.dataset.subsBudget) {
      const value = (id) => ($(id).value.trim() === '' ? null : Number($(id).value));
      const result = await (await api('/api/budget', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dailyUsd: value('budgetDailyUsd'), monthlyUsd: value('budgetMonthlyUsd') }) })).json();
      if (result.error) throw new Error(result.error);
      toast('Budget saved');
    }
    if (target.dataset.subsAlerts) {
      const list = $('limitAlerts').value.split(',').map((part) => Number(part.trim())).filter((n) => n > 0 && n <= 100);
      const result = await (await api('/api/slack/app-channel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ limitAlerts: list }) })).json();
      if (result.error) throw new Error(result.error);
      const channel = await (await api('/api/slack/app-channel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: $('appChannelId').value.trim() }) })).json();
      if (channel.error) throw new Error(channel.error);
      toast('Alerts and app channel saved');
    }
    if (target.dataset.subsCreateChannel) {
      const result = await (await api('/api/slack/app-channel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ create: true }) })).json();
      if (result.error) throw new Error(result.error);
      toast('Created #' + result.name + (result.warning ? ' (' + result.warning + ')' : ''));
    }
    await loadSubscriptions(false);
  } catch (err) { problem.textContent = err.message; }
});

/** A live session's current turn or provider wait. */
function liveLabel(run) {
  if (run.apiError && run.apiError.kind === 'limit') return 'waiting on a limit';
  if (run.turn === 'working') return 'working';
  if (run.turn === 'idle') {
    if (!run.closesAt) return 'idle';
    const minutes = Math.max(0, Math.ceil((Date.parse(run.closesAt) - Date.now()) / 60000));
    return 'idle · closes in ' + minutes + ' min';
  }
  return 'live';
}
function liveDot(run) { return run.live ? (run.turn === 'idle' ? 'on idle' : 'on') : ''; }
function liveTitle(run) {
  return run.live && run.turn === 'idle' ? ' title="Its turn is over. With no reply in its thread it is ended after ten quiet minutes; a later reply resumes the same conversation."' : '';
}

/** Slack text for the page: its links (<url|label>) become links and mentions (<@U…|name>) names; everything else is escaped. */
function slackHtml(text) {
  const s = String(text || '');
  let out = '';
  let i = 0;
  for (;;) {
    const a = s.indexOf('<', i);
    const b = a < 0 ? -1 : s.indexOf('>', a);
    if (a < 0 || b < 0) { out += esc(s.slice(i)); break; }
    out += esc(s.slice(i, a));
    const inner = s.slice(a + 1, b);
    const bar = inner.indexOf('|');
    const target = bar < 0 ? inner : inner.slice(0, bar);
    const label = bar < 0 ? inner : inner.slice(bar + 1);
    if (target.indexOf('http') === 0) out += '<a href="' + esc(target) + '" target="_blank" rel="noopener">' + esc(label) + '</a>';
    else if (target.charAt(0) === '@' || target.charAt(0) === '#') out += esc(target.charAt(0) + (bar < 0 ? target.slice(1) : label));
    else out += esc('<' + inner + '>');
    i = b + 1;
  }
  return out;
}

/** The founder's week (quality.ts, people.ts): what waits for you, each team's line, what was merged and how good it is. */
let weekData = null;
async function loadWeek() {
  try {
    weekData = await (await api('/api/week')).json();
  } catch (err) {
    weekData = { error: err.message };
  }
  renderWeek();
}

function renderWeek() {
  const view = $('weekView');
  if (!view) return;
  const data = weekData;
  const badge = $('weekBadge');
  const stoppedCount = data && data.teams ? data.teams.filter((team) => team.stopped).length : 0;
  const waitingCount = data && data.waiting ? data.waiting.length : 0;
  if (badge) { badge.hidden = !(stoppedCount + waitingCount); badge.textContent = String(stoppedCount + waitingCount); }
  if (currentView !== 'week') return;
  if (!data) { view.innerHTML = '<p class="muted">Loading…</p>'; return; }
  if (data.error) { view.innerHTML = '<p class="bad">' + esc(data.error) + '</p>'; return; }
  const link = (pull) => '<a href="' + esc(pull.url) + '" target="_blank" rel="noopener">' + esc(pull.repo.split('/')[1] + '#' + pull.number) + '</a>';
  const waiting = data.waiting.length
    ? data.waiting.map((entry) => '<div class="waiting-row"><div><strong>' + esc(entry.who) + '</strong>' + (entry.issue ? ' <code>' + esc(entry.issue) + '</code>' : '') + ' <span class="muted">' + esc(when(entry.at)) + '</span><div>' + slackHtml(entry.text) + '</div></div><a class="slack-answer" href="' + esc(entry.link) + '" target="_blank" rel="noopener" title="' + (entry.ts ? 'Opens the message in Slack: answer in its thread, or react ✅ / ❌' : 'Opens the issue: its latest comment has the steps') + '">' + (entry.ts ? 'Answer in Slack' : 'Open the issue') + ' <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M14 3h7v7h-2V6.4l-8.3 8.3-1.4-1.4L17.6 5H14V3zM5 5h6v2H5v12h12v-6h2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/></svg></a></div>').join('')
    : '<p class="muted">Nothing waits for you.</p>';
  const teams = data.teams.map((team) => {
    const r = team.report;
    const line = team.stopped
      ? '<div class="config-card week-line stopped"><div><strong>' + esc(team.name) + ': the line is stopped</strong><div>' + esc(team.reason || '') + '. No new work is handed out.</div></div><button class="primary" data-line-resume="' + esc(team.key) + '">Looked at it: resume</button></div>'
      : '<div class="config-card week-line"><div><strong>' + esc(team.name) + '</strong> <span class="pill ok">taking work</span>' + (team.resumedAt ? ' <span class="muted">resumed ' + esc(when(team.resumedAt)) + '</span>' : '') + '</div><span class="muted">' + (r ? 'measured since ' + esc(when(r.since)) : 'not measured yet') + '</span></div>';
    if (!r) return line;
    // One row per change: the same title merged in several repositories (a rule applied everywhere) is one change.
    const groups = [];
    for (const pull of r.merged) {
      const same = groups.find((group) => group.title === pull.title);
      if (same) same.pulls.push(pull); else groups.push({ title: pull.title, pulls: [pull] });
    }
    const day = (at) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const mergedRow = (group) => {
      const lines = group.pulls.reduce((sum, pull) => sum + pull.additions + pull.deletions, 0);
      const biggest = Math.max.apply(null, group.pulls.map((pull) => pull.additions + pull.deletions));
      const big = biggest > data.limits.bigPull;
      const width = Math.min(100, Math.round((Math.log10(biggest + 1) / Math.log10(data.limits.bigPull * 4)) * 100));
      const adds = group.pulls.reduce((sum, pull) => sum + pull.additions, 0);
      const dels = group.pulls.reduce((sum, pull) => sum + pull.deletions, 0);
      return '<div class="merged-row"><div class="merged-title" title="' + esc(group.title) + '">' + esc(group.title) + '</div>'
        + '<div class="merged-links">' + group.pulls.map(link).join('') + '</div>'
        + '<div class="merged-size' + (big ? ' big' : '') + '" title="' + lines + ' lines changed' + (group.pulls.length > 1 ? ' in ' + group.pulls.length + ' pull requests' : '') + (big ? ': large, hard to review well' : '') + '"><span class="bar"><i style="width:' + width + '%"></i></span>+' + adds + ' −' + dels + '</div>'
        + '<div class="merged-when" title="' + esc(when(group.pulls[0].mergedAt)) + '">' + esc(day(group.pulls[0].mergedAt)) + '</div></div>';
    };
    const shown = groups.slice(0, 8).map(mergedRow).join('');
    const rest = groups.slice(8);
    const rows = shown ? '<div class="merged-list">' + shown + (rest.length ? '<details class="merged-more" data-keep-open="week-merged"' + (keptOpen['week-merged'] ? ' open' : '') + '><summary>' + rest.length + ' more</summary>' + rest.map(mergedRow).join('') + '</details>' : '') + '</div>' : '';
    const numbers = [
      [r.merged.length, 'merged'],
      [r.big.length, 'large (over ' + data.limits.bigPull + ' lines)'],
      [r.returns.reduce((sum, entry) => sum + entry.reviews - 1, 0), 'came back from review'],
      [r.reverts.length, 'reverted'],
      [r.broken.length, 'stage sessions broke'],
    ].map((pair) => '<div class="dash-stat"><b>' + pair[0] + '</b><span>' + esc(pair[1]) + '</span></div>').join('');
    const returns = r.returns.length ? '<p class="cfg-sub">Came back from review</p><ul>' + r.returns.map((entry) => '<li><code>' + esc(entry.issue) + '</code> reviewed ' + entry.reviews + ' times</li>').join('') + '</ul>' : '';
    const why = { 'no-handoff': 'ended without moving the issue on: no next stage, no waiting label', failed: 'failed: an error, a limit, or it stopped' };
    const broken = r.broken.length ? '<p class="cfg-sub">Stage sessions that broke</p><div class="config-card">' + r.broken.slice(0, 10).map((entry) => '<div class="broken-row"><div><code>' + esc(entry.issue) + '</code> ' + esc(entry.stage) + ' <span class="muted">' + esc(when(entry.at)) + '</span><div class="why">' + esc(why[entry.outcome] || entry.outcome) + '</div></div>'
      + '<span class="actions"><button data-issue-select="' + esc(entry.issue) + '">Open</button><button data-week-dismiss="' + esc(entry.id || '') + '" data-week-team="' + esc(team.key) + '" title="It was looked at and is not a problem of the work: it stops counting towards stopping the line">Dismiss</button></span></div>').join('') + '</div>' : '';
    return line + '<div class="dash">' + numbers + '</div>' + returns + broken
      + '<p class="cfg-sub">Merged · ' + groups.length + (groups.length === 1 ? ' change' : ' changes') + (r.merged.length !== groups.length ? ' in ' + r.merged.length + ' pull requests' : '') + '</p>' + (rows || '<p class="muted">Nothing merged in this window.</p>');
  }).join('');
  view.innerHTML = '<div class="panel-head"><h2>Week</h2><span class="muted">What waits for you, and how the work went (measured by the app, no model)</span></div>'
    + '<div class="config-card waiting-you"><h3>Waiting for you · ' + data.waiting.length + '</h3>' + waiting + '</div>'
    + (teams || '<p class="muted">No team is working.</p>')
    + (data.decider && data.decider.length ? '<p class="cfg-sub">Decision model (laya, in shadow)</p><div class="config-card">' + data.decider.map((entry) => '<div class="broken-row"><div><strong>' + esc(entry.kind === 'tier' ? 'Small job or real work' : entry.kind === 'slack-pipeline' ? 'Which pipeline a Slack request starts' : entry.kind) + '</strong> <span class="pill ' + (entry.ready ? 'ok' : 'muted') + '">' + (entry.ready ? 'ready' : 'not ready') + '</span> <span class="muted">' + esc(entry.mode === 'use' ? 'used' : 'shadow') + '</span><div class="why">' + esc(entry.measured) + (entry.missing.length ? '. Missing: ' + esc(entry.missing.join('; ')) : '. It meets the bar: it can be switched on (tierDecider).') + '</div></div></div>').join('') + '</div>' : '')
    + '<p class="muted" style="font-size:11px">The line stops when an item is reviewed ' + data.limits.reviewsOfOneItem + ' times, ' + data.limits.returns + ' items come back from review, a merged change is reverted, or ' + data.limits.broken + ' stage sessions break, in the last 7 days (or since you last resumed it).</p>';
}

document.addEventListener('click', async (event) => {
  const button = event.target instanceof Element ? event.target.closest('[data-week-dismiss]') : null;
  if (!button) return;
  try {
    const result = await (await api('/api/week/dismiss', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ team: button.dataset.weekTeam, id: button.dataset.weekDismiss }) })).json();
    if (!result.ok) throw new Error(result.error || 'could not dismiss');
    toast('Dismissed: it no longer counts');
    await loadWeek();
  } catch (err) { problem.textContent = err.message; }
});

document.addEventListener('click', async (event) => {
  const button = event.target instanceof Element ? event.target.closest('[data-line-resume]') : null;
  if (!button) return;
  try {
    const result = await (await api('/api/line/resume', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ team: button.dataset.lineResume }) })).json();
    if (!result.ok) throw new Error(result.error || 'could not resume');
    toast('Resumed: the team takes new work again');
    await loadWeek();
  } catch (err) { problem.textContent = err.message; }
});



// Provider, model and effort pickers: a provider's models are a list to pick from (with labels for agy), the efforts
// follow the model (an agy model allows only its own), and "Other model…" takes any name the provider serves.
const PICKER_GROUPS = [
  ['#cwProfile', '#cwModel', '#cwEffort'],
  ['#tmProfile', '#tmModel', '#tmEffort'],
  ['#cwLightProfile', '#cwLightModel', '#cwLightEffort'],
  ['#tmLightProfile', '#tmLightModel', '#tmLightEffort'],
  ['#pmDefaultProfile', '#pmDefaultModel', '#pmDefaultEffort'],
  ['[data-pipe-field="n.provider"]', '[data-pipe-field="n.model"]', '[data-pipe-field="n.effort"]'],
];
const OTHER_MODEL = '__other__';

function pickerProfiles() { return (workerDefaults && workerDefaults.profiles) || {}; }
function pickerEfforts(profileName, model) {
  const meta = pickerProfiles()[profileName];
  if (meta && meta.efforts && model && meta.efforts[model]) return meta.efforts[model];
  return (workerDefaults && workerDefaults.efforts) || ['low', 'medium', 'high'];
}
function pickerModels(profileName) {
  const all = pickerProfiles();
  if (profileName && all[profileName]) return { list: all[profileName].models || [], labels: all[profileName].labels || {} };
  const list = [];
  const labels = {};
  Object.values(all).forEach((meta) => { (meta.models || []).forEach((model) => { if (list.indexOf(model) < 0) list.push(model); }); Object.assign(labels, meta.labels || {}); });
  return { list: list, labels: labels };
}
function asSelect(element) {
  if (!element || element.tagName === 'SELECT') return element;
  const select = document.createElement('select');
  Array.from(element.attributes).forEach((attribute) => { if (attribute.name !== 'value' && attribute.name !== 'placeholder' && attribute.name !== 'type') select.setAttribute(attribute.name, attribute.value); });
  select.dataset.pickerValue = element.value;
  select.dataset.pickerPlaceholder = element.getAttribute('placeholder') || '';
  element.replaceWith(select);
  return select;
}
function fillOptions(select, options, current) {
  select.innerHTML = options.map((option) => '<option value="' + esc(option.value) + '"' + (option.value === current ? ' selected' : '') + '>' + esc(option.label) + '</option>').join('');
  if (current !== undefined && options.some((option) => option.value === current)) select.value = current;
}
function refreshPicker(group, keepModel) {
  const provider = group.provider ? group.provider.value : '';
  const placeholder = group.model.dataset.pickerPlaceholder;
  const current = keepModel !== undefined ? keepModel : group.model.value;
  const found = pickerModels(provider);
  const list = found.list.slice();
  if (current && current !== OTHER_MODEL && list.indexOf(current) < 0) list.push(current);
  const options = (placeholder || !provider ? [{ value: '', label: placeholder || 'provider default' }] : [])
    .concat(list.map((model) => ({ value: model, label: found.labels[model] ? found.labels[model] + ' · ' + model : model })))
    .concat([{ value: OTHER_MODEL, label: 'Other model…' }]);
  fillOptions(group.model, options, current);
  if (!group.effort) return;
  const effort = group.effort.value || group.effort.dataset.pickerValue || '';
  const efforts = pickerEfforts(provider, group.model.value);
  const effortPlaceholder = group.effort.dataset.pickerPlaceholder;
  fillOptions(group.effort, [{ value: '', label: effortPlaceholder || 'default' }].concat(efforts.map((value) => ({ value: value, label: value }))), efforts.indexOf(effort) >= 0 ? effort : '');
}
function upgradePickers(root) {
  if (!workerDefaults) return;
  PICKER_GROUPS.forEach((selectors) => {
    const providerInput = root.querySelector(selectors[0]);
    const modelInput = root.querySelector(selectors[1]);
    if (!modelInput || modelInput.dataset.pickerReady) return;
    let provider = providerInput;
    if (provider && provider.tagName !== 'SELECT') {
      provider = asSelect(provider);
      const value = provider.dataset.pickerValue;
      fillOptions(provider, [{ value: '', label: provider.dataset.pickerPlaceholder || 'default' }].concat(Object.keys(pickerProfiles()).map((name) => ({ value: name, label: name }))), value);
    }
    const model = asSelect(modelInput);
    const effort = asSelect(root.querySelector(selectors[2]));
    if (effort && effort.dataset.pickerValue === undefined) effort.dataset.pickerValue = effort.value;
    model.dataset.pickerReady = '1';
    const group = { provider: provider, model: model, effort: effort };
    refreshPicker(group, model.dataset.pickerValue || '');
    if (provider) provider.addEventListener('change', () => { refreshPicker(group, ''); model.dispatchEvent(new Event('change', { bubbles: true })); });
    model.addEventListener('change', (event) => {
      if (model.value === OTHER_MODEL) {
        event.stopImmediatePropagation();
        const before = model.dataset.pickerLast || '';
        askText('Another model', 'Its name exactly as the provider calls it (for example glm-5.3 for Ollama, or a name from the provider’s model list).', 'model name').then((name) => {
          refreshPicker(group, name || before);
          model.dispatchEvent(new Event('change', { bubbles: true }));
        });
        return;
      }
      model.dataset.pickerLast = model.value;
      if (effort) refreshPicker(group, model.value);
    }, true);
  });
}
new MutationObserver(() => upgradePickers(document)).observe(document.body, { childList: true, subtree: true });

// VS Code look: the Explorer activity, project switching in the side bar, tooltips on the activity bar.
document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest('[data-activity="explorer"], #newProjectSide') : null;
  if (!target) return;
  if (target.id === 'newProjectSide') { $('newProject').click(); return; }
  const project = activeProject();
  if (project) selectProject(project.id);
});
document.addEventListener('change', (event) => {
  if (event.target instanceof HTMLSelectElement && event.target.id === 'projectSwitch') selectProject(event.target.value);
});
document.querySelectorAll('#global .nav-group > button, #global .nav-bottom > button').forEach((button) => {
  if (!button.title) button.title = button.textContent.trim();
});

// ---- Meetings: a room per meeting; the app keeps it, the chair runs it (docs/MEETINGS.md). ----
let meetings = [];
let meetingId = localStorage.getItem('softdev-meeting') || '';
let meetingData = null;
let meetingEntries = [];
let meetingPoll;
let meetingFormOpen = false;
let myNameValue = '';
const myName = () => myNameValue || 'Me';

function stopMeetingPoll() { if (meetingPoll) clearInterval(meetingPoll); meetingPoll = undefined; }

async function loadMeetings() {
  try {
    const result = await (await api('/api/meetings')).json();
    meetings = result.meetings || [];
    if (!myNameValue) { try { myNameValue = (await (await api('/api/me')).json()).name || ''; } catch { /* not set yet */ } }
    const running = meetings.filter((entry) => entry.state === 'running').length;
    $('meetingBadge').hidden = !running;
    $('meetingBadge').textContent = running ? String(running) : '';
    if (meetingId && !meetings.some((entry) => entry.id === meetingId)) meetingId = '';
    if (meetingId) await loadMeeting(true); else renderMeetings();
  } catch (err) {
    $('meetingsView').innerHTML = '<p class="bad">' + esc(err.message) + '</p>';
  }
  stopMeetingPoll();
  meetingPoll = setInterval(() => { if (currentView === 'meetings' && meetingId) void loadMeeting(false); }, 2000);
}

async function loadMeeting(full) {
  const since = full ? 0 : (meetingEntries.length ? meetingEntries[meetingEntries.length - 1].n : 0);
  const result = await (await api('/api/meetings/' + encodeURIComponent(meetingId) + '?since=' + since)).json();
  const grew = full || result.entries.length || !meetingData || meetingData.state !== result.meeting.state || (meetingData.artifacts || []).length !== result.artifacts.length;
  meetingData = Object.assign({}, result.meeting, { artifacts: result.artifacts });
  meetingEntries = full ? result.entries : meetingEntries.concat(result.entries);
  if (grew) renderMeetings();
}

function participantName(id) {
  if (id === 'app') return 'Room';
  const found = meetingData && meetingData.participants.find((entry) => entry.id === id);
  return found ? found.name : id;
}

const meetingState = (entry) => entry.state === 'open' ? (entry.scheduledAt ? 'scheduled' : 'not started') : entry.state === 'running' ? 'in progress' : 'closed';
const meetingWhen = (iso) => { const d = new Date(iso); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); };

function renderMeetings() {
  const view = $('meetingsView');
  const side = $('meetingsSide');
  if (!view || !side) return;
  const keepDraft = $('meetingText') ? $('meetingText').value : '';
  const keepTo = [...document.querySelectorAll('[data-meeting-to]:checked')].map((box) => box.value);
  const keepAs = $('meetingAs') ? $('meetingAs').value : '';
  const item = (entry) => '<div class="side-item' + (entry.id === meetingId ? ' selected' : '') + '" data-meeting-open="' + esc(entry.id) + '">'
    + '<div class="side-title"><span class="state-dot ' + esc(entry.state) + '"></span>' + esc(entry.title) + '</div>'
    + '<div class="side-meta">' + esc(meetingState(entry)) + ' · ' + esc(meetingWhen(entry.scheduledAt || entry.createdAt)) + ' · ' + entry.participants.length + ' people' + (entry.state === 'open' && entry.scheduledAt ? ' · ' + entry.ready + ' ready' : '') + '</div></div>';
  const groups = [['In progress', meetings.filter((entry) => entry.state === 'running')], ['Upcoming', meetings.filter((entry) => entry.state === 'open')], ['Closed', meetings.filter((entry) => entry.state === 'closed')]];
  const listHtml = meetings.length ? groups.filter((group) => group[1].length).map((group) => '<div class="side-group">' + esc(group[0]) + '</div>' + group[1].map(item).join('')).join('') : '<p class="muted side-empty">No meetings yet.</p>';
  side.innerHTML = '<div class="side-head"><span>MEETINGS</span><button id="newMeeting" class="icon-btn" title="New meeting">+</button></div>'
    + listHtml
    + '<p class="muted side-note">The company record goes where its rules say; transcripts here are kept 30 days.</p>';
  const empty = phoneLayout()
    // On a phone the side panel is behind the ☰ bar; the list (and +) has to be on the page itself.
    ? '<div class="meeting-list-phone"><div class="panel-head"><h2>Meetings</h2><button id="newMeetingMain" class="primary" style="margin-left:auto">New meeting</button></div>'
      + '<div class="meeting-list">' + listHtml + '</div>'
      + '<p class="muted side-note">The company record goes where its rules say; transcripts here are kept 30 days.</p></div>'
    : '<div class="empty-card"><h2>Meetings</h2><p class="muted">Pick a meeting on the left, or create one with +.</p></div>';
  view.innerHTML = meetingFormOpen ? meetingForm() : meetingId && meetingData ? '<div class="meeting-room">' + meetingRoom() + '</div>' : empty;
  if ($('meetingAs') && keepAs) $('meetingAs').value = keepAs;
  if ($('meetingText')) { $('meetingText').value = keepDraft; keepTo.forEach((value) => { const box = document.querySelector('[data-meeting-to][value="' + CSS.escape(value) + '"]'); if (box) box.checked = true; }); }
  const chat = $('meetingChat');
  if (chat) chat.scrollTop = chat.scrollHeight;
}

// The layout switches at 1000px (side panels become overlays) and 760px (Configuration lists its scopes): re-render
// the page that has two forms at those widths, so turning the phone does not leave a page with no list.
window.matchMedia('(max-width: 1000px)').addEventListener('change', () => {
  if (currentView === 'meetings' && !meetingId && !meetingFormOpen) renderMeetings();
  if (currentView === 'config') renderConfig();
});

function meetingRoom() {
  const m = meetingData;
  const me = m.participants.find((entry) => entry.you);
  const ready = m.ready || [];
  const people = m.participants.map((entry) => {
    const isReady = ready.indexOf(entry.id) >= 0;
    const markable = m.state === 'open' && !isReady && !(me && entry.id === me.id);
    return '<span class="pill' + (entry.id === m.chair ? ' chair' : '') + '" title="' + (m.state === 'open' ? (isReady ? 'ready' : 'not ready yet') : '') + '">' + (m.state === 'open' ? (isReady ? '✓ ' : '… ') : '') + esc(entry.name) + (entry.id === m.chair ? ' · chair' : '')
      + (markable ? ' <button class="link" data-meeting-mark="' + esc(entry.id) + '" title="Mark ready (for a person, or a role a person holds)">mark ready</button>' : '') + '</span>';
  }).join('');
  const msgs = meetingEntries.map((entry) => {
    const cls = entry.from === 'app' ? 'room' : me && entry.from === me.id ? 'mine' : '';
    const asksMe = me && entry.to && entry.to.indexOf(me.id) >= 0 ? ' asks-me' : '';
    const to = entry.to && entry.to.length ? ' → ' + entry.to.map(participantName).join(', ') : '';
    const file = entry.attachment ? '<div><a href="#" data-meeting-artifact="' + esc(entry.attachment) + '">📎 ' + esc(entry.attachment) + '</a></div>' : '';
    return '<div class="msg ' + cls + asksMe + '"><div class="who">' + esc(participantName(entry.from) + to) + ' · ' + esc(String(entry.at).slice(11, 16)) + '</div>' + esc(entry.text) + file + '</div>';
  }).join('');
  const actions = (m.state === 'open' && me && ready.indexOf(me.id) < 0 ? '<button id="meetingReady" class="primary">I’m ready</button>' : '')
    + (m.state === 'open' ? '<button id="meetingOpenNow"' + (me && ready.indexOf(me.id) < 0 ? '' : ' class="primary"') + '>Open now</button>' : '')
    + (m.state === 'running' ? '<button id="meetingClose">Close</button>' : '')
    + '<button id="meetingZip">Download zip</button>'
    + (m.state !== 'running' ? '<button id="meetingDelete" class="bad">Delete</button>' : '');
  // Participants a person holds (an Advisor you ask in a chat app, a colleague): you copy what they need and speak for them.
  const relayed = m.participants.filter((entry) => (!me || entry.id !== me.id) && (entry.kind === 'person' || (entry.worker && (snapshot.workers || []).some((worker) => worker.name === entry.worker && worker.driver === 'person'))));
  const speakAs = relayed.length ? '<label class="muted">Speak as <select id="meetingAs"><option value="">' + esc(me ? me.name : 'me') + '</option>' + relayed.map((entry) => '<option value="' + esc(entry.id) + '">' + esc(entry.name) + ' (relayed)</option>').join('') + '</select></label>' : '';
  const copyFor = relayed.map((entry) => '<button data-meeting-relay="' + esc(entry.id) + '" title="Copy who they are, the agenda, what was said and the files, to paste in their chat">Copy for ' + esc(entry.name) + '</button>').join('');
  const composer = me && m.state === 'running'
    ? '<div class="composer"><div class="row"><span class="muted">To</span>' + m.participants.filter((entry) => entry.id !== me.id).map((entry) => '<label><input type="checkbox" data-meeting-to value="' + esc(entry.id) + '"> ' + esc(entry.name) + '</label>').join('') + '<span class="muted" style="font-size:12px">(nobody ticked: said to everyone, the chair takes it)</span></div>'
      + '<textarea id="meetingText" placeholder="Speak as ' + esc(me.name) + '…"></textarea>'
      + '<div class="row"><button id="meetingSay" class="primary">Say</button>' + speakAs + '<label class="button-like">Attach <input type="file" id="meetingFile" hidden></label>' + copyFor + '</div></div>'
    : me ? '' : '<p class="muted">You follow this meeting; you are not a participant.</p>';
  return '<div class="meeting-top"><button id="meetingBack" class="back" title="Close this meeting (it keeps going; open it again from the list)">← Meetings</button></div>'
    + '<div><h2 style="margin:0">' + esc(m.title) + ' <span class="pill">' + esc(meetingState(m)) + '</span></h2>'
    + '<div class="muted" style="font-size:12px">' + esc(m.scheduledAt ? 'At ' + when(m.scheduledAt) : 'Created ' + when(m.createdAt)) + (m.organizer ? ' · by ' + esc(m.organizer) : '') + (m.timeboxMinutes ? ' · time box ' + m.timeboxMinutes + ' min' : '') + (m.record ? ' · record: <a href="' + esc(m.record) + '" target="_blank" rel="noopener">' + esc(m.record) + '</a>' : '') + '</div></div>'
    + '<div class="meeting-people">' + people + '</div>'
    + '<details' + (meetingEntries.length ? '' : ' open') + '><summary>Agenda</summary><div style="white-space:pre-wrap">' + esc(m.agenda || '(none)') + '</div></details>'
    + '<div class="row" style="display:flex;gap:8px;flex-wrap:wrap">' + actions + '</div>'
    + '<div class="chat" id="meetingChat">' + (msgs || '<p class="muted">Nothing said yet.' + (m.state === 'open' ? (m.scheduledAt ? ' It opens at its time once everyone is ready; the chair gets the turn first.' : ' Open it to start: the chair gets the turn first.') : '') + '</p>') + '</div>'
    + composer
    + (m.artifacts && m.artifacts.length ? '<div><strong>Artifacts</strong> ' + m.artifacts.map((name) => '<a href="#" data-meeting-artifact="' + esc(name) + '">' + esc(name) + '</a>').join(' · ') + '</div>' : '');
}

function meetingForm() {
  const project = activeProject();
  const workers = (snapshot.workers || []).filter((worker) => !project || (worker.projectId || worker.project) === project.id || worker.project === project.name);
  const roleOf = (worker) => worker.role === 'pm' ? 'Project Manager' : worker.role === 'manager' ? 'Team Manager' : worker.role === 'advisor' ? 'Advisor' : 'Contributor';
  const teamOf = (worker) => { const team = project && project.teams.find((entry) => entry.id === worker.teamId); return team ? team.name : ''; };
  const rows = workers.map((worker) => '<label><input type="checkbox" data-meeting-worker value="' + esc(worker.name) + '"> ' + esc(worker.displayName || worker.name) + ' <span class="muted">' + esc(roleOf(worker) + (teamOf(worker) ? ' · ' + teamOf(worker) : '')) + (worker.driver === 'person' ? ' · held by a person' : '') + '</span></label>').join('<br>');
  return '<div class="meeting-form"><div class="meeting-top"><button id="meetingBack" class="back">← Meetings</button></div><h2 style="margin:0">New meeting' + (project ? ' · ' + esc(project.name) : '') + '</h2>'
    + '<label>Title <input id="mfTitle" placeholder="Sprint 2 preparation"></label>'
    + '<div><strong>Participants</strong><br><label><input type="checkbox" id="mfMe" checked> Me, as <input id="mfMyName" value="' + esc(myName()) + '" style="width:12em"></label><br>' + rows
    + '<br><label>Other people (comma separated) <input id="mfPeople" placeholder="Sam"></label></div>'
    + '<label>Chair <select id="mfChair"><option value="me">Me</option>' + workers.filter((worker) => worker.role !== 'advisor').map((worker) => '<option value="' + esc(worker.name) + '">' + esc(worker.displayName || worker.name) + '</option>').join('') + '</select></label>'
    + '<label>Agenda <textarea id="mfAgenda" placeholder="1. …"></textarea></label>'
    + '<label>Record (the company record, for example a Notion page) <input id="mfRecord" placeholder="https://…"></label>'
    + '<div class="row"><label>When <input id="mfWhen" type="datetime-local"></label><label>Time box (minutes) <input id="mfTimebox" type="number" min="5" step="5" value="45" style="width:6em"></label><span class="muted" style="font-size:12px">Empty: you open it by hand.</span></div>'
    + '<div class="row"><button id="mfCreate" class="primary">Create</button><button id="mfCancel">Cancel</button><span id="mfError" class="bad"></span></div></div>';
}

async function meetingPost(path, body) {
  const result = await (await api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })).json();
  if (!result.ok) throw new Error(result.error || 'failed');
  if (result.message) toast(result.message);
  return result;
}

async function downloadBlob(path, filename) {
  const blob = await (await api(path)).blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

document.addEventListener('click', async (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target || !(($('meetingsView') && $('meetingsView').contains(target)) || ($('meetingsSide') && $('meetingsSide').contains(target)))) return;
  const pick = target.closest('[data-meeting-open]');
  try {
    if (pick) { meetingId = pick.dataset.meetingOpen; localStorage.setItem('softdev-meeting', meetingId); meetingFormOpen = false; await loadMeeting(true); return; }
    const artifact = target.closest('[data-meeting-artifact]');
    if (artifact) { event.preventDefault(); await downloadBlob('/api/meetings/' + encodeURIComponent(meetingId) + '/artifact?name=' + encodeURIComponent(artifact.dataset.meetingArtifact), artifact.dataset.meetingArtifact); return; }
    if (target.id === 'newMeeting' || target.id === 'newMeetingMain') { meetingFormOpen = true; renderMeetings(); return; }
    if (target.id === 'mfCancel') { meetingFormOpen = false; renderMeetings(); return; }
    if (target.id === 'mfCreate') {
      const me = $('mfMe').checked ? $('mfMyName').value.trim() || 'Me' : '';
      if (me && me !== myNameValue) { await meetingPost('/api/me', { name: me }).catch(() => undefined); myNameValue = me; }
      const participants = (me ? [{ kind: 'person', name: me, you: true }] : [])
        .concat([...document.querySelectorAll('[data-meeting-worker]:checked')].map((box) => ({ kind: 'ai', worker: box.value })))
        .concat($('mfPeople').value.split(',').map((name) => name.trim()).filter(Boolean).map((name) => ({ kind: 'person', name })));
      const chairValue = $('mfChair').value;
      const chair = chairValue === 'me' ? me : chairValue;
      const project = activeProject();
      try {
        const result = await meetingPost('/api/meetings', { title: $('mfTitle').value, project: project ? project.id : '', chair, participants, agenda: $('mfAgenda').value, record: $('mfRecord').value, timeboxMinutes: Number($('mfTimebox').value) || undefined, scheduledAt: $('mfWhen').value ? new Date($('mfWhen').value).toISOString() : undefined });
        meetingFormOpen = false;
        meetingId = result.meeting.id;
        localStorage.setItem('softdev-meeting', meetingId);
        await loadMeetings();
      } catch (err) { $('mfError').textContent = err.message; }
      return;
    }
    const mark = target.closest('[data-meeting-mark]');
    if (mark) { await meetingPost('/api/meetings/' + encodeURIComponent(meetingId) + '/ready', { participant: mark.dataset.meetingMark }); await loadMeetings(); return; }
    if (target.id === 'meetingReady') { await meetingPost('/api/meetings/' + encodeURIComponent(meetingId) + '/ready'); await loadMeetings(); return; }
    if (target.id === 'meetingOpenNow') { await meetingPost('/api/meetings/' + encodeURIComponent(meetingId) + '/open'); await loadMeetings(); return; }
    if (target.id === 'meetingClose') { if (confirm('Close this meeting? The AI participants finish and their sessions end.')) { await meetingPost('/api/meetings/' + encodeURIComponent(meetingId) + '/close', $('meetingAs') && $('meetingAs').value ? { as: $('meetingAs').value } : {}); await loadMeetings(); } return; }
    if (target.id === 'meetingBack') { meetingId = ''; meetingData = null; meetingFormOpen = false; localStorage.removeItem('softdev-meeting'); renderMeetings(); return; }
    if (target.id === 'meetingDelete') { if (confirm('Delete this meeting and its files now? This cannot be undone.')) { await meetingPost('/api/meetings/' + encodeURIComponent(meetingId) + '/delete'); meetingId = ''; meetingData = null; await loadMeetings(); } return; }
    if (target.id === 'meetingZip') { await downloadBlob('/api/meetings/' + encodeURIComponent(meetingId) + '/zip', meetingId + '.zip'); return; }
    if (target instanceof HTMLElement && target.dataset.meetingRelay) {
      const data = await (await api('/api/meetings/' + encodeURIComponent(meetingId) + '/relay?participant=' + encodeURIComponent(target.dataset.meetingRelay))).json();
      if (data.error) throw new Error(data.error);
      await navigator.clipboard.writeText(data.text);
      toast('Copied: paste it in their chat, then paste their answer here as them');
      return;
    }
    if (target.id === 'meetingSay') {
      const text = $('meetingText').value.trim();
      if (!text) return;
      const to = [...document.querySelectorAll('[data-meeting-to]:checked')].map((box) => box.value);
      const as = $('meetingAs') ? $('meetingAs').value : '';
      await meetingPost('/api/meetings/' + encodeURIComponent(meetingId) + '/say', { text, to, ...(as ? { as } : {}) });
      $('meetingText').value = '';
      document.querySelectorAll('[data-meeting-to]:checked').forEach((box) => { box.checked = false; });
      await loadMeeting(false);
    }
  } catch (err) {
    toast(err.message);
  }
});

document.addEventListener('change', async (event) => {
  const box = event.target;
  if (!(box instanceof HTMLInputElement) || !box.dataset.teamSetting || !box.dataset.teamId) return;
  const project = activeProject();
  const team = box.dataset.teamId;
  const setting = box.dataset.teamSetting;
  const cacheKey = project.id + '/' + team;
  const timeBox = document.querySelector('input.pipe-time[data-team-id="' + CSS.escape(team) + '"]');
  const key = setting === 'dailyNoteOn' ? 'dailyNoteAt' : setting;
  const value = setting === 'dailyNoteOn' ? (box.checked ? ((timeBox && timeBox.value) || '09:00') : false) : setting === 'dailyNoteAt' ? (box.value || '09:00') : box.checked;
  const said = {
    nextWork: box.checked ? 'The Team Manager is woken when the team runs low on work' : 'The Team Manager is not woken when the team runs low on work',
    signals: box.checked ? 'The Team Manager is woken when an issue is opened, stuck or waiting long' : 'The Team Manager is not woken for new, stuck or waiting issues',
    dailyNoteAt: 'The daily note is asked for every day at ' + value,
    dailyNoteOn: value ? 'The daily note is asked for every day at ' + value : 'The daily note is off',
  };
  try {
    const current = teamSettingsCache[cacheKey] || (await (await api('/api/factory/team-settings?projectId=' + encodeURIComponent(project.id) + '&teamId=' + encodeURIComponent(team))).json());
    const settings = Object.assign({}, current.settings || {}, { [key]: value });
    const result = await (await api('/api/factory/team-settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: project.id, teamId: team, settings }) })).json();
    if (!result.ok) throw new Error(result.error || 'could not save');
    delete teamSettingsCache[cacheKey];
    toast(said[setting] || 'Saved');
    if (currentView === 'config') renderConfig();
  } catch (err) { if (box.type === 'checkbox') box.checked = !box.checked; problem.textContent = err.message; }
});

document.addEventListener('change', async (event) => {
  const box = event.target;
  if (!(box instanceof HTMLInputElement) || !box.dataset.pipeEnable) return;
  const name = box.dataset.pipeWorker;
  const data = workerPipelinesCache[name];
  if (!data || !data.pipelines) return;
  try {
    const pipelines = data.pipelines.map((pipeline) => pipeline.id === box.dataset.pipeEnable ? Object.assign({}, pipeline, { enabled: box.checked }) : pipeline);
    await pipePersist(name, pipelines, box.checked ? 'Pipeline on' : 'Pipeline off');
  } catch (err) { box.checked = !box.checked; problem.textContent = err.message; }
});

document.addEventListener('change', async (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.id !== 'meetingFile' || !input.files || !input.files[0]) return;
  const file = input.files[0];
  try {
    const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] || ''); reader.onerror = reject; reader.readAsDataURL(file); });
    const to = [...document.querySelectorAll('[data-meeting-to]:checked')].map((box) => box.value);
    await meetingPost('/api/meetings/' + encodeURIComponent(meetingId) + '/attach', { name: file.name, data, to, text: ($('meetingText').value || '').trim() });
    $('meetingText').value = '';
    await loadMeeting(false);
  } catch (err) { toast(err.message); }
});

// An advisor's reference files, like a Claude Code project's files: uploaded into the app.
document.addEventListener('change', async (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.files) return;
  const sharedProject = input.id === 'advisorSharedFiles' ? input.dataset.advisorSharedProject || '' : '';
  const name = input.id === 'advisorFiles' ? input.dataset.advisorName || '' : '';
  if (input.id !== 'advisorFiles' && !sharedProject) return;
  try {
    for (const file of [...input.files]) {
      const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] || ''); reader.onerror = reject; reader.readAsDataURL(file); });
      const body = sharedProject ? { scope: 'shared', projectId: sharedProject, file: { name: file.name, data } } : { name, file: { name: file.name, data } };
      const result = await (await api('/api/advisor-context', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
      if (result.error) throw new Error(result.error);
    }
    if (sharedProject) await loadAdvisorShared(sharedProject); else await loadAdvisorContext(name);
    toast(sharedProject ? 'Files added to all advisors' : 'Files added to the advisor');
  } catch (err) { problem.textContent = err.message; }
  input.value = '';
});
document.addEventListener('click', async (event) => {
  const remove = event.target.closest ? event.target.closest('[data-advisor-file-remove], [data-advisor-shared-remove]') : null;
  if (remove) {
    const shared = remove.hasAttribute('data-advisor-shared-remove');
    const key = remove.dataset.advisorCache || '';
    const sharedProject = key.indexOf('shared:') === 0 ? key.slice(7) : '';
    const name = shared ? '' : key;
    try {
      const body = sharedProject ? { scope: 'shared', projectId: sharedProject, file: { name: remove.getAttribute('data-advisor-shared-remove') } } : { name, file: { name: remove.getAttribute('data-advisor-file-remove') } };
      const result = await (await api('/api/advisor-context', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
      if (result.error) throw new Error(result.error);
      if (sharedProject) await loadAdvisorShared(sharedProject); else await loadAdvisorContext(name);
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  const save = event.target.closest ? event.target.closest('[data-advisor-shared-save]') : null;
  if (!save) return;
  const projectId = save.getAttribute('data-advisor-shared-save');
  try {
    const result = await (await api('/api/advisor-context', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope: 'shared', projectId, instructions: $('advisorSharedInstructions').value }) })).json();
    if (result.error) throw new Error(result.error);
    advisorSharedInstructions[projectId] = result.instructions || '';
    await loadAdvisorShared(projectId);
    toast('Common advisor instructions saved');
  } catch (err) { problem.textContent = err.message; }
});

function disposeTerminal() {
  if (terminalAbort) terminalAbort.abort();
  terminalAbort = undefined;
  if (terminalObserver) terminalObserver.disconnect();
  terminalObserver = undefined;
  if (xterm) {
    try { xterm.dispose(); } catch { /* already disposed */ }
  }
  xterm = undefined;
  fitAddon = undefined;
  terminalRunId = '';
  endedRunId = '';
  if (headlessTimer) clearInterval(headlessTimer);
  headlessTimer = undefined;
  headlessRunId = '';
  const container = $('terminal');
  if (container) container.innerHTML = '';
}

function terminalNote(text) {
  disposeTerminal();
  const note = document.createElement('div');
  note.className = 'term-note';
  note.textContent = text;
  $('terminal').appendChild(note);
}

const TX_BT = String.fromCharCode(96);
const TX_FENCE = TX_BT + TX_BT + TX_BT;
function txInline(text) {
  let out = esc(text);
  out = out.replace(new RegExp(TX_BT + '([^' + TX_BT + ']+)' + TX_BT, 'g'), '<code>$1</code>');
  out = out.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
  out = out.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return out;
}
function txToolSummary(rest) {
  const keys = ['command', 'file_path', 'pattern', 'path', 'url', 'description', 'prompt', 'query'];
  try {
    const parsed = JSON.parse(rest);
    for (const key of keys) if (parsed && typeof parsed[key] === 'string') return parsed[key];
  } catch (error) { /* truncated JSON: fall back to a loose match */ }
  for (const key of keys) {
    const found = rest.match(new RegExp('"' + key + '":"(.*?)(?:"[,}]|$)'));
    if (found) return found[1].replace(/\\\\n/g, ' ').replace(/\\\\"/g, '"');
  }
  return rest;
}
/** Turns the Markdown transcript into Claude-Code-style blocks: answers, tool calls with their results, your prompts. */
function renderTx(text, open) {
  let resIdx = 0;
  const lines = String(text).split('\\n');
  const out = [];
  let para = [];
  const flush = () => {
    if (!para.length) return;
    const joined = para.join('\\n');
    para = [];
    if (joined.indexOf('**You:** ') === 0) out.push('<div class="tx-you">› ' + txInline(joined.slice(9)) + '</div>');
    else if (joined.indexOf('model ' + TX_BT) === 0) out.push('<div class="tx-meta">' + txInline(joined) + '</div>');
    else if (joined === '---') out.push('<hr class="tx-rule">');
    else if (joined.indexOf('**Result:**') === 0) out.push('<div class="tx-result">' + txInline(joined) + '</div>');
    else out.push('<div class="tx-a"><span class="tx-dot">●</span><div class="tx-body">' + txInline(joined) + '</div></div>');
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.indexOf(TX_FENCE) === 0) {
      flush();
      const body = [];
      i++;
      while (i < lines.length && lines[i].indexOf(TX_FENCE) !== 0) { body.push(lines[i]); i++; }
      const idx = resIdx++;
      const expanded = Boolean(open && open.has(idx));
      const shown = (expanded ? body : body.slice(0, 8)).join('\\n');
      out.push('<div class="tx-res">' + esc(shown) + (body.length > 8 ? '<button type="button" class="tx-more" data-tx-more="' + idx + '">' + (expanded ? 'show less' : '… +' + (body.length - 8) + ' lines') + '</button>' : '') + '</div>');
      continue;
    }
    const tool = line.match(/^> \\*\\*([^*]+)\\*\\* ?(.*)$/);
    if (tool) {
      flush();
      out.push('<div class="tx-tool"><span class="tx-dot ok">●</span><b>' + esc(tool[1]) + '</b><span class="tx-arg" title="' + esc(tool[2]) + '">' + esc(txToolSummary(tool[2])) + '</span></div>');
      continue;
    }
    if (line.indexOf('## Session') === 0) {
      flush();
      out.push('<div class="tx-meta">' + esc(line.slice(3)) + '</div>');
      continue;
    }
    // Markdown the models write: headings, bullet and numbered lists (indented), and links in txInline.
    const heading = line.match(/^(#{1,4})\\s+(.*)$/);
    if (heading) {
      flush();
      out.push('<div class="tx-head h' + heading[1].length + '">' + txInline(heading[2]) + '</div>');
      continue;
    }
    const listed = line.match(/^(\\s*)([-*]|\\d+\\.)\\s+(.*)$/);
    if (listed) {
      flush();
      const indent = Math.min(6, Math.floor(listed[1].length / 2));
      const ordered = /\\d/.test(listed[2]);
      out.push('<div class="tx-li' + (ordered ? ' ordered' : '') + '" style="margin-left:' + indent * 14 + 'px">'
        + (ordered ? '<span class="tx-mark">' + esc(listed[2]) + '</span>' : '')
        + '<div class="tx-body">' + txInline(listed[3]) + '</div></div>');
      continue;
    }
    if (line.trim() === '') { flush(); continue; }
    para.push(line);
  }
  flush();
  return out.join('');
}
function setTx(el, text) {
  el.classList.add('tx');
  el._tx = text;
  if (!el._txOpen) el._txOpen = new Set();
  el.innerHTML = renderTx(text, el._txOpen);
}
document.addEventListener('click', (event) => {
  const more = event.target.closest && event.target.closest('[data-tx-more]');
  if (!more) return;
  const el = more.closest('.tx');
  if (!el || !el._txOpen) return;
  const idx = Number(more.getAttribute('data-tx-more'));
  if (el._txOpen.has(idx)) el._txOpen.delete(idx); else el._txOpen.add(idx);
  setTx(el, el._tx);
});

function startEndedView(run) {
  if (endedRunId === run.runId) return;
  disposeTerminal();
  endedRunId = run.runId;
  const container = $('terminal');
  const pre = document.createElement('pre');
  pre.className = 'headless-live';
  pre.textContent = 'Loading the session transcript…';
  container.appendChild(pre);
  const query = new URLSearchParams({ runId: run.runId });
  if (run.issue) query.set('issue', run.issue);
  void (async () => {
    try {
      const text = await (await api('/api/transcript?' + query)).text();
      if (text.trim() === '') pre.textContent = 'The session transcript is empty.'; else setTx(pre, text);
    } catch (err) {
      pre.textContent = 'Transcript unavailable: ' + err.message;
    }
    pre.scrollTop = pre.scrollHeight;
  })();
}

function startHeadlessView(run) {
  if (headlessRunId === run.runId && headlessTimer) return;
  disposeTerminal();
  headlessRunId = run.runId;
  const container = $('terminal');
  const pre = document.createElement('pre');
  pre.className = 'headless-live';
  pre.textContent = 'Loading the live session transcript…';
  container.appendChild(pre);
  const update = async () => {
    if (headlessRunId !== run.runId) return;
    const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
    try {
      const query = new URLSearchParams({ issue: run.issue, runId: run.runId });
      setTx(pre, await (await api('/api/transcript?' + query)).text());
      if (atBottom) pre.scrollTop = pre.scrollHeight;
    } catch (err) {
      pre.textContent = err.message;
    }
  };
  void update();
  headlessTimer = setInterval(() => void update(), 1000);
}

function startTerminal(run) {
  if (terminalRunId === run.runId && xterm) return;
  disposeTerminal();
  terminalRunId = run.runId;
  const TerminalCtor = window.Terminal;
  const FitCtor = window.FitAddon && window.FitAddon.FitAddon;
  if (!TerminalCtor || !FitCtor) {
    terminalNote('The terminal renderer did not load. Reload the page.');
    return;
  }
  const term = new TerminalCtor({
    cursorBlink: true,
    fontSize: 12,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    scrollback: 5000,
    allowProposedApi: true,
    theme: { background: '#07090d', foreground: '#cfd8e3', cursor: '#6c8cff', selectionBackground: '#2c3947' },
  });
  const fit = new FitCtor();
  term.loadAddon(fit);
  term.open($('terminal'));
  xterm = term;
  fitAddon = fit;
  try { fit.fit(); } catch { /* hidden */ }
  requestAnimationFrame(() => { try { fit.fit(); } catch { /* hidden */ } });
  term.onData((data) => { void sendTerminalData(data); });
  term.onResize(({ cols, rows }) => { void sendTerminalResize(cols, rows); });
  const controller = new AbortController();
  terminalAbort = controller;
  const query = new URLSearchParams({ runId: run.runId, cols: String(term.cols || 80), rows: String(term.rows || 24) });
  if (run.kind !== 'generic') query.set('issue', run.issue);
  fetch('/api/terminal/stream?' + query, { headers: { authorization: 'Bearer ' + token }, signal: controller.signal })
    .then(async (response) => {
      if (!response.ok) {
        const text = await response.text();
        term.write(String.fromCharCode(13, 10) + text + String.fromCharCode(13, 10));
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        term.write(decoder.decode(value, { stream: true }));
      }
    })
    .catch((err) => {
      if (err.name !== 'AbortError') term.write(String.fromCharCode(13, 10) + err.message + String.fromCharCode(13, 10));
    });
  if (window.ResizeObserver) {
    terminalObserver = new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } });
    terminalObserver.observe($('terminalPanel'));
  }
}

async function sendTerminalData(data) {
  if (!selectedRun.runId) return;
  try {
    await fetch('/api/terminal/input', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ runId: selectedRun.runId }, selectedRun.issue ? { issue: selectedRun.issue } : {}, { data })),
    });
  } catch {
    // A closed stream is handled by the terminal fetch and the next selection.
  }
}

async function sendTerminalResize(cols, rows) {
  if (!selectedRun.runId) return;
  try {
    await fetch('/api/terminal/input', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ runId: selectedRun.runId }, selectedRun.issue ? { issue: selectedRun.issue } : {}, { resize: { cols, rows } })),
    });
  } catch {
    // Ignore a resize race while the stream is opening.
  }
}

async function loadPipeline(issue) {
  try {
    const data = await (await api('/api/issue-settings?issue=' + encodeURIComponent(issue))).json();
    if (selectedIssue !== issue) return;
    pipeline = data;
    renderAll();
  } catch {
    if (selectedIssue === issue) {
      pipeline = null;
      renderAll();
    }
  }
}

function startInlineRename(element, current, save) {
  if (!element || element.dataset.editing === '1') return;
  const original = current === undefined ? (element.textContent || '') : current;
  element.dataset.editing = '1';
  const input = document.createElement('input');
  input.className = 'inline-name';
  input.value = original;
  element.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    if (!commit || !value || value === original) {
      input.replaceWith(element);
      element.dataset.editing = '0';
      return;
    }
    try {
      await save(value);
      await refresh();
    } catch (err) {
      input.replaceWith(element);
      element.dataset.editing = '0';
      void askConfirm(err.message, 'Rename failed');
    }
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); void finish(true); }
    if (event.key === 'Escape') { event.preventDefault(); void finish(false); }
  });
  input.addEventListener('blur', () => void finish(true));
}


/** A line of text, asked in the app's own dialog (not the browser's prompt). Resolves to '' when cancelled. */
function askText(title, message, placeholder, okText) {
  return new Promise((resolve) => {
    $('textTitle').textContent = title;
    $('textMessage').textContent = message || '';
    $('textValue').value = '';
    $('textValue').placeholder = placeholder || '';
    $('textOk').textContent = okText || 'Add';
    const dialog = $('textDialog');
    let value = '';
    const accept = () => { value = $('textValue').value.trim(); dialog.close(); };
    $('textOk').onclick = (event) => { event.preventDefault(); accept(); };
    $('textValue').onkeydown = (event) => { if (event.key === 'Enter') { event.preventDefault(); accept(); } };
    dialog.onclose = () => resolve(value);
    dialog.showModal();
    setTimeout(() => $('textValue').focus(), 0);
  });
}
window.softdevAskText = askText;

function askConfirm(message, title) {
  return new Promise((resolve) => {
    $('confirmTitle').textContent = title || 'Confirm';
    $('confirmMessage').textContent = message;
    const dialog = $('confirmDialog');
    let accepted = false;
    $('confirmOk').onclick = () => { accepted = true; dialog.close(); };
    dialog.onclose = () => resolve(accepted);
    dialog.showModal();
  });
}

// ---- Settings → Try: a provider's own session, apart from every project, in a window that holds only its terminal.
// Closing the window ends it (the session is killed and marked done), so nothing of a try-out stays behind. ----
let tryState = null;

function tryEfforts(choices, model) {
  const allowed = choices && choices.efforts && choices.efforts[model];
  if (allowed && allowed.length) return allowed;
  return choices && choices.harness === 'agy' ? ['medium'] : pickerEfforts();
}

function fillTryEfforts(choices, wanted) {
  const select = $('tryEffort');
  const allowed = tryEfforts(choices, $('tryModel').value);
  select.innerHTML = '<option value="">(model default)</option>' + allowed.map((effort) => '<option value="' + esc(effort) + '"' + (effort === wanted ? ' selected' : '') + '>' + esc(effort) + '</option>').join('');
}

async function openTry(profile, choices) {
  if (!choices) {
    try {
      const data = await (await api('/api/worker-defaults')).json();
      choices = (data.profiles || {})[profile] || {};
    } catch { choices = {}; }
  }
  const savedModel = choices.model || '';
  const savedEffort = choices.effort || '';
  const models = [...new Set([...(choices.models || []), ...(savedModel ? [savedModel] : [])])];
  const labels = choices.labels || {};
  $('tryProblem').textContent = '';
  $('tryTitle').textContent = 'Try · ' + profile;
  $('tryModel').innerHTML = '<option value="">' + esc(savedModel ? '(saved default) ' + (labels[savedModel] ? labels[savedModel] + ' · ' : '') + savedModel : '(the provider’s default model)') + '</option>'
    + models.filter((model) => model !== savedModel).map((model) => '<option value="' + esc(model) + '">' + esc(labels[model] ? labels[model] + ' · ' + model : model) + '</option>').join('')
    + '<option value="__other__">Other model…</option>';
  fillTryEfforts(choices, savedEffort);
  $('tryModelNote').textContent = savedModel
    ? 'Saved default for ' + profile + ': ' + savedModel + (savedEffort ? ' · ' + savedEffort : '') + '. Picking another model or effort here applies to this try-out only.'
    : 'This provider has no saved model, so it uses the provider’s default model. Picking one here applies to this try-out only.';
  $('tryModel').onchange = async () => {
    let model = $('tryModel').value;
    if (model === '__other__') {
      const typed = (await askText('Another model', 'Its name exactly as the provider calls it (for example a name from the provider’s model list). It is used for this try-out only.', 'model name')).trim();
      if (typed && !models.includes(typed)) {
        $('tryModel').insertAdjacentHTML('beforeend', '<option value="' + esc(typed) + '">' + esc(typed) + '</option>');
        models.push(typed);
      }
      model = typed || savedModel;
      $('tryModel').value = model;
    }
    fillTryEfforts(choices, model === savedModel ? savedEffort : '');
  };
  $('trySetup').hidden = false;
  $('tryTerminalWrap').hidden = true;
  $('tryDialog').classList.remove('running');
  $('tryStart').onclick = async () => {
    const model = $('tryModel').value || savedModel;
    const effort = $('tryEffort').value || (model === savedModel ? savedEffort : '');
    $('tryStart').disabled = true;
    try {
      const result = await (await api('/api/try', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profile, model, effort }) })).json();
      if (result.error || !result.ok) throw new Error(result.error || result.message || 'could not start it');
      tryState = { runId: result.runId };
      $('trySetup').hidden = true;
      $('tryTerminalWrap').hidden = false;
      $('tryDialog').classList.add('running');
      $('tryTitle').textContent = result.name || ('Try · ' + profile + ' · ' + model);
      startTryTerminal(result.runId);
    } catch (err) {
      $('tryProblem').textContent = err.message;
    } finally {
      $('tryStart').disabled = false;
    }
  };
  $('tryDialog').showModal();
}

window.softdevTry = openTry;

function disposeTryTerminal() {
  if (!tryState) return;
  if (tryState.abort) tryState.abort.abort();
  if (tryState.observer) tryState.observer.disconnect();
  if (tryState.term) { try { tryState.term.dispose(); } catch { /* already disposed */ } }
  tryState.term = undefined;
  $('tryTerminal').innerHTML = '';
}

function startTryTerminal(runId) {
  const TerminalCtor = window.Terminal;
  const FitCtor = window.FitAddon && window.FitAddon.FitAddon;
  if (!TerminalCtor || !FitCtor) { $('tryTerminal').innerHTML = '<p class="terminal-note">The terminal renderer did not load. Reload the page.</p>'; return; }
  const term = new TerminalCtor({
    cursorBlink: true,
    fontSize: 12,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    scrollback: 5000,
    allowProposedApi: true,
    theme: { background: '#07090d', foreground: '#cfd8e3', cursor: '#6c8cff', selectionBackground: '#2c3947' },
  });
  const fit = new FitCtor();
  term.loadAddon(fit);
  term.open($('tryTerminal'));
  tryState.term = term;
  try { fit.fit(); } catch { /* hidden */ }
  requestAnimationFrame(() => { try { fit.fit(); } catch { /* hidden */ } });
  const send = (body) => fetch('/api/terminal/input', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ runId }, body)) });
  term.onData((data) => { void send({ data }); });
  term.onResize(({ cols, rows }) => { void send({ resize: { cols, rows } }); });
  const controller = new AbortController();
  tryState.abort = controller;
  const query = new URLSearchParams({ runId, cols: String(term.cols || 80), rows: String(term.rows || 24) });
  fetch('/api/terminal/stream?' + query, { headers: { authorization: 'Bearer ' + token }, signal: controller.signal })
    .then(async (response) => {
      if (!response.ok) { term.write(String.fromCharCode(13, 10) + (await response.text()) + String.fromCharCode(13, 10)); return; }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        term.write(decoder.decode(value, { stream: true }));
      }
    })
    .catch((err) => { if (err.name !== 'AbortError') term.write(String.fromCharCode(13, 10) + err.message + String.fromCharCode(13, 10)); });
  if (window.ResizeObserver) {
    tryState.observer = new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } });
    tryState.observer.observe($('tryTerminalWrap'));
  }
}

async function endTry() {
  if (!tryState || !tryState.runId) return;
  const runId = tryState.runId;
  disposeTryTerminal();
  tryState = null;
  try {
    await fetch('/api/try/end', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ runId }) });
  } catch {
    // The console itself may be going away; the owner ends a lost try-out on its next pass.
  }
}

$('tryDialog').addEventListener('close', () => {
  $('trySetup').hidden = false;
  $('tryTerminalWrap').hidden = true;
  $('tryDialog').classList.remove('running');
  void endTry();
});
window.addEventListener('pagehide', () => {
  if (!tryState || !tryState.runId) return;
  const runId = tryState.runId;
  tryState = null;
  try {
    fetch('/api/try/end', { method: 'POST', keepalive: true, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ runId }) });
  } catch { /* nothing left to do */ }
});

function setupSplitters() {
  const app = $('app');
  if (!app) return;
  const savedLeft = Number(localStorage.getItem('softdev-left-width'));
  const savedMiddle = Number(localStorage.getItem('softdev-middle-width'));
  if (savedLeft) app.style.setProperty('--left', savedLeft + 'px');
  if (savedMiddle) app.style.setProperty('--middle', savedMiddle + 'px');
  let dragging = null;
  const start = (handle, event) => {
    event.preventDefault();
    dragging = handle;
    handle.classList.add('dragging');
    handle.setPointerCapture(event.pointerId);
  };
  const move = (event) => {
    if (!dragging) return;
    if (dragging.id === 'splitGlobal') {
      const width = Math.max(160, Math.min(420, event.clientX));
      app.style.setProperty('--left', width + 'px');
    } else {
      const left = $('global').getBoundingClientRect().width;
      const width = Math.max(240, Math.min(620, event.clientX - left - 5));
      app.style.setProperty('--middle', width + 'px');
    }
  };
  const end = () => {
    if (!dragging) return;
    dragging.classList.remove('dragging');
    localStorage.setItem('softdev-left-width', String(Math.round($('global').getBoundingClientRect().width)));
    const hierarchy = $('hierarchy');
    if (hierarchy && getComputedStyle(hierarchy).display !== 'none') {
      localStorage.setItem('softdev-middle-width', String(Math.round(hierarchy.getBoundingClientRect().width)));
    }
    dragging = null;
  };
  for (const id of ['splitGlobal', 'splitHierarchy']) {
    const handle = $(id);
    if (!handle) continue;
    handle.addEventListener('pointerdown', (event) => start(handle, event));
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }
}

function pmProjectQuery() {
  const project = activeProject();
  return project ? '?projectId=' + encodeURIComponent(project.id) : '';
}

async function loadPmSettings() {
  try {
    const data = await (await api('/api/factory/pm-settings' + pmProjectQuery())).json();
    if (data && data.settings) { pmSettings = data.settings; renderPmMode(); if (currentView === 'config') renderConfig(); }
  } catch (err) { /* the old values stay until the next refresh */ }
}

async function loadConfigInfo() {
  configLoaded = true;
  // Render the form immediately; the GitHub/repository checks can be slow and
  // must not blank the whole Configuration page while they run.
  if (currentView === 'config') renderConfig();
  const get = async (path) => {
    try { return await (await api(path)).json(); } catch (err) { return { error: err.message }; }
  };
  const [gh, defaults, notificationData, repos, pmData, launchData] = await Promise.all([
    get('/api/github'),
    get('/api/worker-defaults'),
    get('/api/notifications/settings'),
    get('/api/repos'),
    get('/api/factory/pm-settings' + pmProjectQuery()),
    get('/api/launch-options'),
  ]);
  if (launchData && Array.isArray(launchData.mcp)) launchChoices = launchData;
  ghStatus = gh && gh.authenticated ? gh : { authenticated: false, error: gh && gh.error ? gh.error : 'not authenticated' };
  workerDefaults = defaults && defaults.profiles ? defaults : null;
  if (notificationData && notificationData.settings) notificationSettings = notificationData.settings;
  configRepos = repos && repos.repos ? repos.repos : [];
  if (pmData && pmData.settings) {
    pmSettings = pmData.settings;
    if (pmData.defaults) pmPromptDefaults = pmData.defaults;
  }
  renderPmMode();
  if (currentView === 'config') renderConfig();
  if (currentView === 'notifications') renderNotifications();
}

async function loadNotificationSettings() {
  try {
    const [data, people, waiting] = await Promise.all([
      api('/api/notifications/settings').then((response) => response.json()),
      api('/api/people').then((response) => response.json()),
      api('/api/escalations').then((response) => response.json()),
    ]);
    if (data.settings) notificationSettings = data.settings;
    if (people && Array.isArray(people.people)) peopleSettings = people;
    if (waiting && Array.isArray(waiting.escalations)) escalationsWaiting = waiting.escalations;
  } catch {
    // keep the current values
  }
  renderNotifications();
}

async function refresh() {
  try {
    const pulls = snapshot.pulls;
    const pullsAt = snapshot.pullsAt;
    const pullsErrors = snapshot.pullsErrors;
    snapshot = await (await api('/api/state')).json();
    snapshot.pulls = pulls || {};
    snapshot.pullsAt = pullsAt || '';
    snapshot.pullsErrors = pullsErrors || [];
    // Only a connection error this refresh raised clears itself; a message about an action stays until closed.
    if (refreshError && problem.textContent === refreshError) problem.textContent = '';
    refreshError = '';
    auth.hidden = true;
    if (!selectedProjectId || !projectById(selectedProjectId)) {
      selectedProjectId = projects()[0] ? projects()[0].id : '';
      if (selectedProjectId) localStorage.setItem('softdev-project', selectedProjectId);
    }
    if (selectedIssue && !snapshot.issues.some((issue) => issue.issue === selectedIssue) && !runsFor(selectedIssue).length) {
      selectedIssue = '';
      selectedRun = { issue: '', runId: '', title: '' };
    }
    if (selectedWorker && !snapshot.workers.some((worker) => worker.name === selectedWorker)) {
      selectedWorker = '';
      workerPageData = null;
      if (currentView === 'worker') currentView = 'workspace';
    }
    if (selectedIssue) {
      const place = projectForIssue(selectedIssue);
      if (place && place.id !== selectedProjectId) {
        selectedProjectId = place.id;
        localStorage.setItem('softdev-project', place.id);
      }
      const current = selectedRun.runId ? runById(selectedRun.runId) : undefined;
      if (!selectedRun.runId || !current || !current.live) {
        const live = runsFor(selectedIssue).find((run) => run.live);
        if (live) selectedRun = { issue: selectedIssue, runId: live.runId, title: live.issue + (live.stage ? ' · ' + live.stage : '') };
      }
    }
    renderAll();
    if (currentView === 'dashboard') void loadMetrics(false);
    void refreshPulls();
    if (selectedWorker && currentView === 'worker') void loadWorkerPage(selectedWorker);
    if (!configLoaded) void loadConfigInfo();
  } catch (err) {
    if (err.message.indexOf('Authentication failed') === 0) auth.hidden = false;
    else { refreshError = err.message; problem.textContent = err.message; }
  }
}

let settingsIssue = '';
let settingsData;

function selectOptions(values, selected, includeDefault) {
  let html = includeDefault ? '<option value="">default</option>' : '';
  for (const value of values) html += '<option value="' + esc(value) + '"' + (value === selected ? ' selected' : '') + '>' + esc(value) + '</option>';
  return html;
}

function profileModels(profile, current, data) {
  const meta = ((data || settingsData).profiles || {})[profile] || {};
  return Array.from(new Set([meta.model, ...(meta.models || []), current].filter(Boolean)));
}

function fillModel(select, profile, current, data) {
  const models = profileModels(profile, current, data);
  select.innerHTML = models.length ? selectOptions(models, current || models[0], false) : '<option value="">(choose a provider first)</option>';
}

async function openSettings(issue) {
  settingsIssue = issue;
  $('settingsProblem').textContent = '';
  $('settingsIssue').textContent = issue;
  const rows = $('settingsRows');
  rows.innerHTML = '<tr><td colspan="4" class="empty">Loading…</td></tr>';
  $('settingsDialog').showModal();
  try {
    settingsData = await (await api('/api/issue-settings?issue=' + encodeURIComponent(issue))).json();
    rows.innerHTML = settingsData.stages.map((stage) => {
      const profiles = Object.keys(settingsData.profiles || {});
      return '<tr data-stage="' + esc(stage.stage) + '"><td>' + esc(stage.stage) + (stage.interactive ? ' <small class="muted">interactive</small>' : '') + '</td>'
        + '<td><select class="profile">' + selectOptions(profiles, stage.profile || '', false) + '</select></td>'
        + '<td><select class="model"></select></td>'
        + '<td><select class="effort">' + selectOptions(settingsData.efforts || [], stage.effort || '', true) + '</select></td></tr>';
    }).join('');
    for (const stage of settingsData.stages) {
      const row = rows.querySelector('tr[data-stage="' + esc(stage.stage) + '"]');
      const profile = row.querySelector('.profile');
      const model = row.querySelector('.model');
      fillModel(model, profile.value, stage.model);
      profile.addEventListener('change', () => fillModel(model, profile.value, ''));
    }
  } catch (err) {
    rows.innerHTML = '';
    $('settingsProblem').textContent = err.message;
  }
}

$('saveSettings').addEventListener('click', async () => {
  const overrides = {};
  for (const row of document.querySelectorAll('#settingsRows tr[data-stage]')) {
    const stage = row.dataset.stage;
    const profile = row.querySelector('.profile').value;
    const model = row.querySelector('.model').value;
    const effort = row.querySelector('.effort').value;
    if (!profile || !model) {
      $('settingsProblem').textContent = stage + ': choose a provider and model';
      return;
    }
    overrides[stage] = { profile, model, ...(effort ? { effort } : {}) };
  }
  try {
    const result = await (await api('/api/issue-settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ issue: settingsIssue, overrides }),
    })).json();
    if (!result.ok) throw new Error(result.message || 'could not save settings');
    $('settingsDialog').close();
    await refresh();
  } catch (err) {
    $('settingsProblem').textContent = err.message;
  }
});

const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
let workerSettingsName = '';
let workerSettingsData;
let workerSettingsProject = '';
let workerSettingsTeam = '';
let workerCreatingRole = 'issues';
let workerCreating = false;
let configuredRepos = [];
let configRepos = [];

let scopeRules = [];
let scopeKinds = [{ kind: 'label', title: 'Label', hint: '', options: [] }, { kind: 'type', title: 'Issue type', hint: '', options: [] }, { kind: 'parent', title: 'Parent issue', hint: '', options: [] }];
let scopeOptionsKey = '';
let scopePreviewTimer = 0;

// The older requiredLabels are shown as one Label rule each, so nothing is lost on save.
function scopeFromConfig(config) {
  const rules = (config.scope || []).map((rule) => ({ kind: rule.kind, values: rule.values.slice() }));
  for (const label of config.requiredLabels || []) rules.push({ kind: 'label', values: [label] });
  return rules;
}

function selectedScopeRepos() {
  return [...document.querySelectorAll('#workerRepos input:checked')].map((input) => input.value);
}

async function loadScopeOptions() {
  const repos = selectedScopeRepos();
  const key = repos.join(',');
  if (key === scopeOptionsKey) return;
  scopeOptionsKey = key;
  if (!repos.length) { renderScopeRules(); return; }
  try {
    const data = await (await api('/api/worker-scope-options?repos=' + encodeURIComponent(key))).json();
    if (key !== scopeOptionsKey) return;
    if (data.kinds) scopeKinds = data.kinds;
    scopeRules = scopeRules.filter((rule) => scopeKinds.some((entry) => entry.kind === rule.kind));
    renderScopeRules();
  } catch { /* the pickers still accept typed values */ }
}

function scopeKind(kind) {
  return scopeKinds.find((entry) => entry.kind === kind) || { kind, title: kind, hint: '', options: [] };
}

function scopeLabel(kind, value) {
  const option = scopeKind(kind).options.find((entry) => entry.value === value);
  return option ? option.label : value;
}

function renderScopeRules(focusIndex) {
  const root = $('workerScopeRules');
  if (!root) return;
  root.innerHTML = scopeRules.length
    ? scopeRules.map((rule, index) => {
      const kind = scopeKind(rule.kind);
      return '<div class="scope-rule" data-rule="' + index + '">'
        + '<select data-rule-kind>' + scopeKinds.map((entry) => '<option value="' + esc(entry.kind) + '"' + (entry.kind === rule.kind ? ' selected' : '') + '>' + esc(entry.title) + '</option>').join('') + '</select>'
        + '<span class="scope-is">is</span>'
        + '<div class="scope-values">'
        + rule.values.map((value) => '<span class="scope-chip" title="' + esc(value) + '">' + esc(scopeLabel(rule.kind, value)) + '<button type="button" data-rule-remove-value="' + esc(value) + '" title="Remove">×</button></span>').join('')
        + '<input data-rule-input autocomplete="off" placeholder="' + (kind.options.length ? 'pick or type…' : 'type a value…') + '">'
        + '<div class="scope-menu" hidden></div>'
        + '</div>'
        + '<button type="button" data-rule-delete title="Delete rule">Delete</button>'
        + (kind.hint ? '<div class="scope-hint">' + esc(kind.hint) + '</div>' : '')
        + '</div>' + (index < scopeRules.length - 1 ? '<div class="scope-and">and</div>' : '');
    }).join('')
    : '<div class="scope-empty">No rules: this worker can pick <strong>any open issue</strong> in the repositories above.</div>';
  scheduleScopePreview();
  if (focusIndex !== undefined) {
    const input = root.querySelector('[data-rule="' + focusIndex + '"] [data-rule-input]');
    if (input) { input.focus(); refreshScopeMenu(input); }
  }
}

function scopeMatches(index, text) {
  const rule = scopeRules[index];
  const query = String(text || '').trim().toLowerCase();
  return scopeKind(rule.kind).options
    .filter((option) => rule.values.indexOf(option.value) < 0)
    .filter((option) => !query || option.label.toLowerCase().includes(query) || option.value.toLowerCase().includes(query));
}

function refreshScopeMenu(input) {
  const row = input.closest('[data-rule]');
  const menu = row.querySelector('.scope-menu');
  const index = Number(row.getAttribute('data-rule'));
  const matches = scopeMatches(index, input.value);
  menu.innerHTML = matches.length
    ? matches.map((option) => '<button type="button" class="scope-opt" data-rule-pick="' + esc(option.value) + '">' + esc(option.label) + '</button>').join('')
    : '<div class="scope-none">' + (input.value.trim() ? 'No match: press Enter to add “' + esc(input.value.trim()) + '”' : (scopeKind(scopeRules[index].kind).options.length ? 'Everything available is already selected.' : 'No values found in these repositories: type one.')) + '</div>';
  menu.hidden = false;
}

// A typed value is normalised per kind; a bare issue number means the only selected repository.
function normaliseScopeValue(kind, raw) {
  const value = String(raw || '').trim();
  if (kind === 'parent') {
    const bare = /^#?(\\d+)$/.exec(value);
    const repos = selectedScopeRepos();
    if (bare) return repos.length === 1 ? repos[0] + '#' + bare[1] : '';
    return /^[^/\\s#]+\\/[^/\\s#]+#\\d+$/.test(value) ? value : '';
  }
  return value;
}

function scheduleScopePreview() {
  clearTimeout(scopePreviewTimer);
  scopePreviewTimer = setTimeout(loadScopePreview, 450);
}

async function loadScopePreview() {
  const box = $('workerScopePreview');
  const repos = selectedScopeRepos();
  if (!repos.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<span class="muted">Checking open issues…</span>';
  const rules = scopeRules.filter((rule) => rule.values.length);
  try {
    const data = await (await api('/api/worker-scope-preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repos, scope: rules }),
    })).json();
    if (data.error) throw new Error(data.error);
    const list = (items) => items.map((item) => '<li><code>' + esc(item.issue) + '</code> ' + esc(item.title) + (item.detail ? ' <span class="muted">· ' + esc(item.detail) + '</span>' : '') + '</li>').join('');
    box.innerHTML = '<div class="scope-count"><strong>' + data.matchCount + '</strong> of ' + data.open + ' open issues match this scope</div>'
      + (data.matchCount ? '<details open><summary>Matching issues</summary><ul>' + list(data.matches) + (data.matchCount > data.matches.length ? '<li class="muted">… and ' + (data.matchCount - data.matches.length) + ' more</li>' : '') + '</ul></details>' : '<p class="muted">Nothing matches yet. Check the rules above.</p>')
      + (data.excludedCount ? '<details><summary>' + data.excludedCount + ' left out</summary><ul>' + list(data.excluded) + (data.excludedCount > data.excluded.length ? '<li class="muted">… and ' + (data.excludedCount - data.excluded.length) + ' more</li>' : '') + '</ul></details>' : '');
  } catch (err) {
    box.innerHTML = '<span class="bad">' + esc(err.message) + '</span>';
  }
}

function addScopeValue(index, raw) {
  const rule = scopeRules[index];
  if (!rule) return;
  const value = normaliseScopeValue(rule.kind, raw);
  if (!value || rule.values.indexOf(value) >= 0) return;
  rule.values.push(value);
  renderScopeRules(index);
}

$('workerScopeAdd').addEventListener('click', () => {
  const used = scopeRules.map((rule) => rule.kind);
  const kind = (scopeKinds.find((entry) => used.indexOf(entry.kind) < 0) || scopeKinds[0]).kind;
  scopeRules.push({ kind, values: [] });
  renderScopeRules();
});
$('workerScopeRules').addEventListener('click', (event) => {
  const row = event.target.closest ? event.target.closest('[data-rule]') : null;
  if (!row) return;
  const index = Number(row.getAttribute('data-rule'));
  const remove = event.target.closest('[data-rule-remove-value]');
  if (remove) {
    scopeRules[index].values = scopeRules[index].values.filter((value) => value !== remove.getAttribute('data-rule-remove-value'));
    renderScopeRules();
  } else if (event.target.closest('[data-rule-delete]')) {
    scopeRules.splice(index, 1);
    renderScopeRules();
  }
});
$('workerScopeRules').addEventListener('change', (event) => {
  const row = event.target.closest ? event.target.closest('[data-rule]') : null;
  if (!row) return;
  const index = Number(row.getAttribute('data-rule'));
  if (event.target.matches('[data-rule-kind]')) {
    scopeRules[index] = { kind: event.target.value, values: [] };
    renderScopeRules();
  }
});
$('workerScopeRules').addEventListener('focusin', (event) => {
  if (event.target.matches && event.target.matches('[data-rule-input]')) refreshScopeMenu(event.target);
});
$('workerScopeRules').addEventListener('input', (event) => {
  if (event.target.matches && event.target.matches('[data-rule-input]')) refreshScopeMenu(event.target);
});
$('workerScopeRules').addEventListener('focusout', (event) => {
  if (!event.target.matches || !event.target.matches('[data-rule-input]')) return;
  const menu = event.target.closest('[data-rule]').querySelector('.scope-menu');
  setTimeout(() => { menu.hidden = true; }, 120);
});
// mousedown, not click: the input loses focus (and the menu closes) before a click lands.
$('workerScopeRules').addEventListener('mousedown', (event) => {
  const pick = event.target.closest ? event.target.closest('[data-rule-pick]') : null;
  if (!pick) return;
  event.preventDefault();
  addScopeValue(Number(pick.closest('[data-rule]').getAttribute('data-rule')), pick.getAttribute('data-rule-pick'));
});
$('workerScopeRules').addEventListener('keydown', (event) => {
  if (!event.target.matches || !event.target.matches('[data-rule-input]')) return;
  if (event.key === 'Escape') { event.target.closest('[data-rule]').querySelector('.scope-menu').hidden = true; return; }
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const index = Number(event.target.closest('[data-rule]').getAttribute('data-rule'));
  const typed = event.target.value.trim();
  const first = scopeMatches(index, typed)[0];
  // Enter takes the top suggestion unless what was typed is already a complete value.
  addScopeValue(index, first && !scopeMatches(index, typed).some((option) => option.value === typed) ? first.value : typed);
});
$('workerRepos').addEventListener('change', () => { void loadScopeOptions(); scheduleScopePreview(); });
$('workerTabs').addEventListener('click', (event) => {
  const tab = event.target.closest ? event.target.closest('[data-wtab]') : null;
  if (!tab) return;
  showWorkerTab(tab.getAttribute('data-wtab'));
});
function showWorkerTab(id) {
  for (const button of $('workerTabs').querySelectorAll('[data-wtab]')) button.classList.toggle('on', button.getAttribute('data-wtab') === id);
  for (const pane of document.querySelectorAll('#workerSettingsDialog [data-wpane]')) pane.hidden = pane.getAttribute('data-wpane') !== id;
}

function renderWorkerDays(selected) {
  $('workerDays').innerHTML = dayNames.map((day, index) =>
    '<label class="check"><input type="checkbox" value="' + index + '"' + (selected.indexOf(index) >= 0 ? ' checked' : '') + '> ' + day + '</label>'
  ).join('');
}

function repoScopeName(value) {
  return String(value || '').split('/').pop();
}

function renderWorkerScope(project, config) {
  const projectRepos = (project && project.repos) || [];
  const selected = (config.repos && config.repos.length ? config.repos : projectRepos);
  const values = projectRepos.slice();
  for (const repo of selected) {
    if (!values.some((value) => value === repo || repoScopeName(value) === repo)) values.push(repo);
  }
  const checked = (value) => selected.some((repo) => repo === value || repoScopeName(value) === repo);
  $('workerRepos').innerHTML = values.length
    ? values.map((repo) => '<label class="check"><input type="checkbox" value="' + esc(repo) + '"' + (checked(repo) ? ' checked' : '') + '> ' + esc(repo) + '</label>').join('')
    : '<span class="muted" style="font-size:12px">Add repositories to the project first.</span>';
  scopeRules = scopeFromConfig(config);
  scopeOptionsKey = '';
  renderScopeRules();
  void loadScopeOptions();
}

function fillWorkerModel(profile, current) {
  const meta = (workerSettingsData.profiles || {})[profile] || {};
  const models = Array.from(new Set([...(meta.models || []), meta.model, current].filter(Boolean)));
  $('workerModel').innerHTML = models.length
    ? models.map((model) => '<option' + (model === current ? ' selected' : '') + '>' + esc(model) + '</option>').join('')
    : '<option value="">(configure models for this provider)</option>';
  if (current && models.indexOf(current) >= 0) $('workerModel').value = current;
}

function fillPlannerModel(profile, current) {
  const effective = profile || $('workerProfile').value;
  const meta = (workerSettingsData.profiles || {})[effective] || {};
  const models = Array.from(new Set([meta.model, ...(meta.models || []), current].filter(Boolean)));
  const inherit = profile
    ? ''
    : '<option value="">Worker default' + (meta.model ? ' (' + meta.model + ')' : '') + '</option>';
  $('workerPlannerModel').innerHTML = inherit
    + (models.length
      ? models.map((model) => '<option' + (model === current ? ' selected' : '') + '>' + esc(model) + '</option>').join('')
      : '<option value="">(configure models for this provider)</option>');
  if (current && models.indexOf(current) >= 0) $('workerPlannerModel').value = current;
  else $('workerPlannerModel').value = profile ? (models[0] || '') : '';
}

async function openWorkerSettings(name, creating = false, teamId, role) {
  unmountWorkerPanes();
  workerPanesFor = '';
  workerCreating = creating;
  workerCreatingRole = role || 'issues';
  workerSettingsName = name;
  const nameInput = $('workerName');
  $('workerSettingsName').textContent = creating ? (workerCreatingRole === 'manager' ? 'new Team Manager' : 'new contributor') : name;
  $('workerNameLabel').textContent = creating ? 'Name (worker id)' : 'Display name';
  nameInput.value = creating ? '' : name;
  nameInput.disabled = false;
  $('workerIdLine').hidden = creating;
  $('workerIdLine').textContent = creating ? '' : 'Worker ID: ' + name + ' · it does not change when the display name changes.';
  $('deleteWorker').hidden = creating;
  $('saveWorkerSettings').textContent = creating ? (workerCreatingRole === 'manager' ? 'Create Team Manager' : 'Create contributor') : 'Save settings';
  $('workerSettingsProblem').textContent = '';
  showWorkerTab('models');
  $('workerSettingsDialog').showModal();
  try {
    const endpoint = creating ? '/api/worker-defaults' : '/api/worker-config?name=' + encodeURIComponent(name);
    workerSettingsData = await (await api(endpoint)).json();
    const config = workerSettingsData.config || {};
    const persona = config.persona || {};
    $('workerPersonaHandle').value = persona.handle || '';
    $('workerPersonaAliases').value = (persona.aliases || []).join(', ');
    $('workerPersonaIcon').value = persona.icon || '';
    if (!creating) {
      const displayName = config.displayName || name;
      nameInput.value = displayName;
      $('workerSettingsName').textContent = displayName === name ? name : displayName + ' · ' + name;
    }
    const project = creating
      ? activeProject()
      : (projectById(config.projectId) || projects().find((entry) => entry.name === config.project || entry.owner === config.project));
    workerSettingsProject = project ? project.id : '';
    workerSettingsTeam = teamId || config.teamId || 'development';
    renderWorkerScope(project, config);
    try { configuredRepos = (await (await api('/api/repos')).json()).repos || []; } catch { configuredRepos = []; }
    const profiles = workerSettingsData.profiles || {};
    const profileNames = Object.keys(profiles);
    if (config.profile && profileNames.indexOf(config.profile) < 0) profileNames.push(config.profile);
    const planner = config.planner || {};
    const plannerProfiles = [...profileNames];
    if (planner.profile && plannerProfiles.indexOf(planner.profile) < 0) plannerProfiles.push(planner.profile);
    $('workerProfile').innerHTML = profileNames
      .map((profile) => '<option' + (profile === config.profile ? ' selected' : '') + '>' + esc(profile) + '</option>').join('');
    fillWorkerModel(config.profile, config.model || '');
    const efforts = workerSettingsData.efforts || [];
    $('workerEffort').innerHTML = '<option value="">default</option>'
      + efforts.map((effort) => '<option' + (effort === config.effort ? ' selected' : '') + '>' + esc(effort) + '</option>').join('');
    $('workerPlannerProfile').innerHTML = '<option value="">Same as worker (' + esc(config.profile || 'default') + ')</option>'
      + plannerProfiles.map((profile) => '<option' + (profile === planner.profile ? ' selected' : '') + '>' + esc(profile) + '</option>').join('');
    $('workerPlannerProfile').value = planner.profile || '';
    fillPlannerModel(planner.profile || '', planner.model || '');
    $('workerPlannerEffort').innerHTML = '<option value="">Worker default' + (config.effort ? ' (' + esc(config.effort) + ')' : '') + '</option>'
      + efforts.map((effort) => '<option' + (effort === planner.effort ? ' selected' : '') + '>' + esc(effort) + '</option>').join('');
    $('workerPlannerEffort').value = planner.effort || '';
    fillWorkerSchedule(config);
  } catch (err) {
    $('workerSettingsProblem').textContent = err.message;
  }
}

$('workerProfile').addEventListener('change', () => {
  fillWorkerModel($('workerProfile').value, '');
  if (!$('workerPlannerProfile').value) fillPlannerModel('', '');
});
$('workerModel').addEventListener('change', () => {
  if (!$('workerPlannerProfile').value && !$('workerPlannerModel').value) fillPlannerModel('', '');
});
$('workerPlannerProfile').addEventListener('change', () => {
  fillPlannerModel($('workerPlannerProfile').value, '');
});

$('saveWorkerSettings').addEventListener('click', async () => {
  const problem = $('workerSettingsProblem');
  problem.textContent = '';
  const workerName = $('workerName').value.trim();
  if (!workerName) { problem.textContent = workerCreating ? 'Give the worker a name.' : 'The display name must not be empty.'; return; }
  const project = projectById(workerSettingsProject);
  if (!project) { problem.textContent = 'No project is selected for this worker.'; return; }
  const repos = selectedScopeRepos();
  if (repos.length === 0) { problem.textContent = 'Choose at least one repository for this worker.'; return; }
  const scope = scopeRules.filter((rule) => rule.values.length).map((rule) => ({ kind: rule.kind, values: rule.values.slice() }));
  const existingConfig = (workerSettingsData && workerSettingsData.config) || {};
  const config = {
    version: 1,
    role: workerCreating ? workerCreatingRole : (existingConfig.role || 'issues'),
    ...(workerCreating ? {} : { displayName: workerName }),
    ...(existingConfig.prompts ? { prompts: existingConfig.prompts } : {}),
    ...(existingConfig.auto ? { auto: existingConfig.auto } : {}),
    projectId: project.id,
    project: project.name,
    teamId: workerSettingsTeam || 'development',
    repos,
    ...(scope.length ? { scope } : {}),
    profile: $('workerProfile').value,
    model: $('workerModel').value,
    pollSeconds: Number($('workerPoll').value),
    maxActive: Number($('workerMaxActive').value) || 1,
    maxWorking: Number($('workerMaxWorking').value) || 1,
    ...(existingConfig.stages ? { stages: existingConfig.stages } : {}),
  };
  const effort = $('workerEffort').value;
  if (effort) config.effort = effort;
  const persona = { handle: $('workerPersonaHandle').value.trim(), aliases: $('workerPersonaAliases').value.split(',').map((word) => word.trim()).filter(Boolean), icon: $('workerPersonaIcon').value.trim() };
  if (persona.handle || persona.aliases.length || persona.icon) config.persona = persona;
  const plannerProfile = $('workerPlannerProfile').value;
  const plannerModel = $('workerPlannerModel').value;
  const plannerEffort = $('workerPlannerEffort').value;
  if (plannerProfile && !plannerModel) {
    problem.textContent = 'Choose a planner model for the selected planner provider.';
    return;
  }
  const planner = {};
  if (plannerProfile) planner.profile = plannerProfile;
  if (plannerModel) planner.model = plannerModel;
  if (plannerEffort) planner.effort = plannerEffort;
  if (Object.keys(planner).length) config.planner = planner;
  if ($('workerHoursEnabled').checked) {
    config.activeHours = {
      from: $('workerFrom').value,
      to: $('workerTo').value,
      timezone: $('workerTimezone').value.trim(),
      days: [...document.querySelectorAll('#workerDays input:checked')].map((input) => Number(input.value)),
    };
  }
  try {
    const result = await (await api(workerCreating ? '/api/workers/create' : '/api/worker-config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: workerCreating ? workerName : workerSettingsName, config }),
    })).json();
    if (!result.ok) throw new Error(result.error || 'could not save worker settings');
    $('workerSettingsDialog').close();
    await refresh();
  } catch (err) {
    problem.textContent = err.message;
  }
});

$('workerSettingsDialog').addEventListener('close', () => {
  // A change made in the dialog (scope, schedule) must show on the collaborator's page.
  workerConfigCache = {};
  workerPanesFor = '';
  if (currentView === 'config') renderConfig();
});

$('deleteWorker').addEventListener('click', async () => {
  if (!workerSettingsName || workerCreating) return;
  if (!(await askConfirm('Delete worker ' + workerSettingsName + '? Its state, logs and reports are archived.', 'Delete worker'))) return;
  const problem = $('workerSettingsProblem');
  problem.textContent = '';
  try {
    const result = await (await api('/api/workers/' + encodeURIComponent(workerSettingsName) + '/delete', { method: 'POST' })).json();
    if (!result.ok) throw new Error(result.error || 'could not delete the worker');
    $('workerSettingsDialog').close();
    await refresh();
  } catch (err) {
    problem.textContent = err.message;
  }
});

function workersFor(issueKey) {
  const parts = issueParts(issueKey);
  if (!parts) return [];
  return snapshot.workers.filter((worker) => (worker.role || 'issues') === 'issues'
    && (worker.repos || []).some((repo) => repo === parts.repo || repo === parts.owner + '/' + parts.repo));
}

function workerOptionText(worker) {
  const state = worker.status === 'running' ? 'running' : worker.status === 'paused' ? 'paused' : 'not running';
  const load = (worker.active || []).length + (worker.maxActive ? ' / ' + worker.maxActive : '') + ' active';
  return (worker.displayName || worker.name) + ' · ' + state + ' · ' + load;
}

function workerStateNote(worker) {
  if (!worker) return '';
  if (worker.status === 'running') return 'It takes the issue on its next cycle.';
  if (worker.status === 'paused') return 'This worker is paused: it takes the issue when you resume it.';
  return 'This worker is not running: it takes the issue when you start it.';
}

let assignIssueKey = '';

// Handing an issue to a worker is how a person tracks it: the worker owns it like one it picked.
function openAssignDialog(issueKey) {
  const workers = workersFor(issueKey);
  if (!workers.length) {
    const parts = issueParts(issueKey);
    problem.textContent = 'No worker covers ' + (parts ? parts.owner + '/' + parts.repo : 'this repository') + '. Add the repository to a worker (Worker settings, Scope) or create a worker, then assign the issue.';
    return;
  }
  assignIssueKey = issueKey;
  $('assignIssue').textContent = issueKey;
  $('assignProblem').textContent = '';
  const last = localStorage.getItem('softdev-assign-worker') || '';
  const preferred = workers.find((worker) => worker.name === last) || workers.find((worker) => worker.status === 'running') || workers[0];
  $('assignWorker').innerHTML = workers.map((worker) => '<option value="' + esc(worker.name) + '"' + (worker === preferred ? ' selected' : '') + '>' + esc(workerOptionText(worker)) + '</option>').join('');
  $('assignNote').textContent = workerStateNote(preferred);
  $('assignDialog').showModal();
}

$('assignWorker').addEventListener('change', () => {
  $('assignNote').textContent = workerStateNote(snapshot.workers.find((worker) => worker.name === $('assignWorker').value));
});
$('assignButton').addEventListener('click', async () => {
  const worker = $('assignWorker').value;
  $('assignProblem').textContent = '';
  try {
    const result = await (await api('/api/issues/assign', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ issue: assignIssueKey, worker }),
    })).json();
    if (!result.ok) throw new Error(result.error || result.message || 'could not assign the issue');
    try { localStorage.setItem('softdev-assign-worker', worker); } catch { /* storage can be unavailable */ }
    $('assignDialog').close();
    problem.textContent = result.message;
    await refresh();
  } catch (err) {
    $('assignProblem').textContent = err.message;
  }
});

// The Run by choice in the Start issue dialog follows the chosen issue's repository.
function fillStartWorkers() {
  const select = $('startWorker');
  const workers = workersFor($('startIssue').value);
  const last = localStorage.getItem('softdev-assign-worker') || '';
  const preferred = workers.find((worker) => worker.name === last) || workers.find((worker) => worker.status === 'running') || workers[0];
  select.innerHTML = workers.map((worker) => '<option value="' + esc(worker.name) + '"' + (worker === preferred ? ' selected' : '') + '>' + esc(workerOptionText(worker)) + '</option>').join('')
    + '<option value="">Me, by hand (interactive stages open a terminal)</option>';
  if (!workers.length) select.value = '';
  updateStartMode();
}

function updateStartMode() {
  const worker = snapshot.workers.find((entry) => entry.name === $('startWorker').value);
  $('startStages').hidden = Boolean(worker);
  $('startWorkerNote').textContent = worker
    ? workerStateNote(worker)
    : (workersFor($('startIssue').value).length ? '' : 'No worker covers this repository, so it runs by hand.');
}
$('startWorker').addEventListener('change', updateStartMode);

let startSettingsData;

async function loadStartSettings() {
  const issue = $('startIssue').value;
  const rows = $('startRows');
  const problem = $('startProblem');
  if (!issue) { rows.innerHTML = ''; return; }
  problem.textContent = '';
  fillStartWorkers();
  rows.innerHTML = '<tr><td colspan="4" class="empty">Loading…</td></tr>';
  try {
    startSettingsData = await (await api('/api/issue-settings?issue=' + encodeURIComponent(issue))).json();
    rows.innerHTML = startSettingsData.stages.map((stage) => {
      const profiles = Object.keys(startSettingsData.profiles || {});
      return '<tr data-stage="' + esc(stage.stage) + '"><td>' + esc(stage.stage) + (stage.interactive ? ' <small class="muted">interactive</small>' : '') + '</td>'
        + '<td><select class="profile">' + selectOptions(profiles, stage.profile || '', false) + '</select></td>'
        + '<td><select class="model"></select></td>'
        + '<td><select class="effort">' + selectOptions(startSettingsData.efforts || [], stage.effort || '', true) + '</select></td></tr>';
    }).join('');
    for (const stage of startSettingsData.stages) {
      const row = rows.querySelector('tr[data-stage="' + esc(stage.stage) + '"]');
      const profile = row.querySelector('.profile');
      const model = row.querySelector('.model');
      fillModel(model, profile.value, stage.model, startSettingsData);
      profile.addEventListener('change', () => fillModel(model, profile.value, '', startSettingsData));
    }
  } catch (err) {
    rows.innerHTML = '';
    problem.textContent = err.message;
  }
}

async function loadStartIssues() {
  const repo = $('startRepo').value;
  const select = $('startIssue');
  const problem = $('startProblem');
  $('startRows').innerHTML = '';
  select.innerHTML = '<option>Loading…</option>';
  try {
    const data = await (await api('/api/issues?repo=' + encodeURIComponent(repo))).json();
    if (data.error) throw new Error(data.error);
    const list = data.issues || [];
    select.innerHTML = list.length
      ? list.map((issue) => '<option value="' + esc(data.repo + '#' + issue.number) + '">#' + issue.number + ' ' + esc(issue.title) + ' [' + esc((issue.labels || []).join(', ')) + ']</option>').join('')
      : '<option value="">No open issues</option>';
    await loadStartSettings();
  } catch (err) {
    select.innerHTML = '<option value="">—</option>';
    problem.textContent = err.message;
  }
}

async function openStartIssue() {
  $('startProblem').textContent = '';
  $('startRows').innerHTML = '';
  $('startIssueDialog').showModal();
  const repoSelect = $('startRepo');
  repoSelect.innerHTML = '<option>Loading…</option>';
  try {
    const data = await (await api('/api/repos')).json();
    if (data.error) throw new Error(data.error);
    configuredRepos = data.repos || [];
    repoSelect.innerHTML = configuredRepos.length
      ? configuredRepos.map((repo) => '<option value="' + esc(repo.nameWithOwner) + '">' + esc(repo.nameWithOwner) + '</option>').join('')
      : '<option value="">No configured repositories</option>';
    if (configuredRepos.length > 0) await loadStartIssues();
  } catch (err) {
    repoSelect.innerHTML = '<option value="">—</option>';
    $('startProblem').textContent = err.message;
  }
}

$('startRepo').addEventListener('change', () => void loadStartIssues());
$('startIssue').addEventListener('change', () => void loadStartSettings());
$('newIssue').addEventListener('click', () => void openStartIssue());
$('startIssueButton').addEventListener('click', async () => {
  const problem = $('startProblem');
  const issue = $('startIssue').value;
  problem.textContent = '';
  if (!issue) { problem.textContent = 'Choose an issue.'; return; }
  const worker = $('startWorker').value;
  if (worker) {
    try {
      const result = await (await api('/api/issues/assign', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ issue, worker }),
      })).json();
      if (!result.ok) throw new Error(result.error || result.message || 'could not assign the issue');
      try { localStorage.setItem('softdev-assign-worker', worker); } catch { /* storage can be unavailable */ }
      $('startIssueDialog').close();
      $('problem').textContent = result.message;
      await refresh();
    } catch (err) {
      $('startProblem').textContent = err.message;
    }
    return;
  }
  const overrides = {};
  for (const row of document.querySelectorAll('#startRows tr[data-stage]')) {
    const profile = row.querySelector('.profile').value;
    const model = row.querySelector('.model').value;
    const effort = row.querySelector('.effort').value;
    if (!profile || !model) { problem.textContent = row.dataset.stage + ': choose a provider and model.'; return; }
    overrides[row.dataset.stage] = { profile, model, ...(effort ? { effort } : {}) };
  }
  try {
    const result = await (await api('/api/issues/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ issue, overrides }),
    })).json();
    if (!result.ok) throw new Error(result.message || result.error || 'could not start the issue');
    $('startIssueDialog').close();
    await refresh();
  } catch (err) {
    problem.textContent = err.message;
  }
});

let projectDialogId = '';

function openProjectDialog(project) {
  projectDialogId = project ? project.id : '';
  $('projectName').value = project ? project.name : '';
  $('projectId').value = project ? project.id : '';
  $('projectId').disabled = Boolean(project);
  $('projectOwnerInput').value = project ? project.owner : '';
  $('projectRootPath').value = project ? (project.rootPath || '') : '';
  $('projectRepos').value = project ? (project.repos || []).join(String.fromCharCode(10)) : '';
  $('deleteProject').hidden = !project;
  $('projectProblem').textContent = '';
  $('projectDialog').showModal();
}

$('saveProject').addEventListener('click', async () => {
  const name = $('projectName').value.trim();
  const owner = $('projectOwnerInput').value.trim();
  if (!name || !owner) { $('projectProblem').textContent = 'Name and owner are required.'; return; }
  const repos = $('projectRepos').value.split(/[\\n,]/).map((repo) => repo.trim()).filter(Boolean);
  const rootPath = $('projectRootPath').value.trim();
  const project = {
    ...(projectDialogId ? { id: projectDialogId } : ($('projectId').value.trim() ? { id: $('projectId').value.trim() } : {})),
    name,
    owner,
    repos,
    rootPath,
  };
  try {
    const result = await (await api('/api/factory/project', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project }),
    })).json();
    if (!result.ok) throw new Error(result.error || 'could not save the project');
    $('projectDialog').close();
    if (result.warning) problem.textContent = result.warning;
    selectedProjectId = result.project.id;
    localStorage.setItem('softdev-project', selectedProjectId);
    await refresh();
  } catch (err) {
    $('projectProblem').textContent = err.message;
  }
});

async function removeProject(id) {
  if (!(await askConfirm('Remove project ' + id + '? Workers must be removed first.', 'Remove project'))) return false;
  try {
    const result = await (await api('/api/factory/project', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ delete: id }),
    })).json();
    if (!result.ok) throw new Error(result.error || 'could not remove the project');
    if (result.warning) problem.textContent = result.warning;
    if (selectedProjectId === id) {
      selectedProjectId = '';
      localStorage.removeItem('softdev-project');
    }
    await refresh();
    return true;
  } catch (err) {
    await askConfirm(err.message, 'Remove project failed');
    return false;
  }
}

$('deleteProject').addEventListener('click', async () => {
  if (!projectDialogId) return;
  if (await removeProject(projectDialogId)) $('projectDialog').close();
});

let teamDialogProject = '';

function openTeamDialog(projectId) {
  teamDialogProject = projectId || (activeProject() ? activeProject().id : '');
  $('teamName').value = '';
  $('teamDescription').value = '';
  $('teamProblem').textContent = '';
  $('teamDialog').showModal();
}

$('saveTeam').addEventListener('click', async () => {
  const name = $('teamName').value.trim();
  if (!name) { $('teamProblem').textContent = 'Give the team a name.'; return; }
  if (!teamDialogProject) { $('teamProblem').textContent = 'Select a project first.'; return; }
  try {
    const result = await (await api('/api/factory/team', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: teamDialogProject, team: { name, description: $('teamDescription').value.trim() } }),
    })).json();
    if (!result.ok) throw new Error(result.error || 'could not save the team');
    $('teamDialog').close();
    if (result.warning) problem.textContent = result.warning;
    await refresh();
  } catch (err) {
    $('teamProblem').textContent = err.message;
  }
});

function renderPmMode() {
  document.querySelectorAll('#pmMode button').forEach((button) => {
    button.classList.toggle('active', button.dataset.pmMode === (pmSettings.auto ? 'auto' : 'normal'))
  })
}

let pmDialogTeam = '';

let pmDialogWorker = '';
async function openPmDialog(teamId, workerName) {
  pmDialogTeam = teamId || '';
  const projectForPm = activeProject();
  const pmOfProject = projectForPm ? workersOf(projectForPm).find((worker) => worker.role === 'pm') : null;
  pmDialogWorker = workerName || (!teamId && pmOfProject ? pmOfProject.name : '');
  if (!workerDefaults) await loadConfigInfo();
  const project = activeProject();
  if (!project) { problem.textContent = 'Create a project before starting a PM session.'; return; }
  const profiles = Object.keys((workerDefaults && workerDefaults.profiles) || {});
  $('pmProfile').innerHTML = profiles.length
    ? profiles.map((profile) => '<option' + (profile === pmSettings.profile ? ' selected' : '') + '>' + esc(profile) + '</option>').join('')
    : '<option value="">(no profiles)</option>';
  const fillPmModel = () => {
    const choices = ((workerDefaults && workerDefaults.profiles) || {})[$('pmProfile').value] || {};
    const models = [...new Set([...(choices.models || []), ...(choices.model ? [choices.model] : [])])];
    const saved = $('pmProfile').value === pmSettings.profile;
    $('pmModel').innerHTML = '<option value="">(provider default)</option>' + models.map((model) => '<option value="' + esc(model) + '"' + (saved && pmSettings.model === model ? ' selected' : '') + '>' + esc((choices.labels || {})[model] ? (choices.labels[model] + ' · ' + model) : model) + '</option>').join('');
    const allowed = (choices.efforts || {})[$('pmModel').value || choices.model || ''] || workerDefaults.efforts || ['low', 'medium', 'high'];
    $('pmEffort').innerHTML = '<option value="">(model default)</option>' + allowed.map((effort) => '<option value="' + esc(effort) + '"' + (saved && pmSettings.effort === effort ? ' selected' : '') + '>' + esc(effort) + '</option>').join('');
  };
  fillPmModel();
  $('pmProfile').onchange = fillPmModel;
  $('pmModel').onchange = fillPmModel;
  // A Project Manager session is usually planning: start from its strong model; change it for a routine session.
  if (asWorker && asWorker.role === 'pm') {
    try {
      const info = await (await api('/api/worker-config?name=' + encodeURIComponent(asWorker.name))).json();
      const strong = info.config && info.config.strong;
      if (strong && strong.profile) {
        $('pmProfile').value = strong.profile;
        fillPmModel();
        if (strong.model) $('pmModel').value = strong.model;
        if (strong.effort) $('pmEffort').value = strong.effort;
        $('pmDialogNote').textContent = 'Starts on the Project Manager’s strong model (' + strong.profile + ' · ' + strong.model + '). Change it above for a routine session.';
      }
    } catch { /* the dialog still works on the normal model */ }
  }
  const team = pmDialogTeam ? (project.teams || []).find((entry) => entry.id === pmDialogTeam) : null;
  $('pmName').value = (team ? 'Team Manager · ' + team.name : 'PM · ' + project.name) + ' · ' + new Date().toTimeString().slice(0, 5);
  $('pmDialogTitle').textContent = team ? 'New Team Manager session · ' + team.name : 'New Project Manager session';
  const asWorker = pmDialogWorker ? workersOf(project).find((worker) => worker.name === pmDialogWorker) : null;
  if (asWorker && !team) {
    $('pmName').value = (asWorker.displayName || asWorker.name) + ' · ' + new Date().toTimeString().slice(0, 5);
    $('pmDialogTitle').textContent = 'New session · ' + (asWorker.displayName || asWorker.name);
  }
  for (const id of ['pmProfile', 'pmModel', 'pmEffort']) $(id).closest('label').hidden = Boolean(team || (asWorker && asWorker.role !== 'pm'));
  $('pmDialogNote').textContent = team || asWorker
    ? 'Opens as ' + (asWorker ? (asWorker.displayName || asWorker.name) : 'the Team Manager') + ', with its role, provider and tools (Slack, meetings). You talk with it in the terminal.'
    : 'The session opens without a prompt. Pick the model for this session: a strong one for planning (Opus or Gemini 4 Neon), a normal one for routine questions (deepseek).';
  $('pmProblem').textContent = '';
  $('pmDialog').showModal();
}

$('newPm').addEventListener('click', () => void openPmDialog());
$('followUpsButton').addEventListener('click', () => openFollowUpsDialog());
$('startPm').addEventListener('click', async () => {
  const project = activeProject();
  if (!project) return;
  $('pmProblem').textContent = '';
  try {
    const result = await (await api('/api/factory/pm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ project: project.id, name: $('pmName').value.trim() }, pmDialogTeam ? { team: pmDialogTeam } : pmDialogWorker ? { worker: pmDialogWorker } : { profile: $('pmProfile').value, ...($('pmModel').value ? { model: $('pmModel').value } : {}), ...($('pmEffort').value ? { effort: $('pmEffort').value } : {}) })),
    })).json();
    if (!result.ok) throw new Error(result.error || result.message || 'could not start the PM session');
    $('pmDialog').close();
    problem.textContent = result.message || 'PM session started';
    await refresh();
  } catch (err) {
    $('pmProblem').textContent = err.message;
  }
});

async function savePmSetting(patch) {
  try {
    const result = await (await api('/api/factory/pm-settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({}, patch, activeProject() && !('auto' in patch) ? { projectId: activeProject().id } : {})),
    })).json();
    if (!result.ok) throw new Error(result.error || 'could not save PM settings');
    pmSettings = result.settings;
    toast('PM settings saved');
    renderPmMode();
    renderConfig();
  } catch (err) {
    problem.textContent = err.message;
    renderPmMode();
  }
}

$('pmFilterQuery').addEventListener('input', () => {
  pmFilter.query = $('pmFilterQuery').value;
  saveFilter('softdev-pm-filter', pmFilter);
  renderHierarchy();
});
$('pmFilterRepo').addEventListener('change', () => {
  pmFilter.repo = $('pmFilterRepo').value;
  saveFilter('softdev-pm-filter', pmFilter);
  renderHierarchy();
});
$('pmFilterLive').addEventListener('change', () => {
  pmFilter.live = $('pmFilterLive').value;
  saveFilter('softdev-pm-filter', pmFilter);
  renderHierarchy();
});
syncFilterInputs();

let logTabs = [];
let activeTermTab = 'session';
let logTabsOwner = '';
let logTimer = null;
function logTabLabel(query) {
  const run = runById(query.get('runId') || '');
  if (!run) return 'Log';
  return 'Log · ' + (run.kind === 'generic' ? 'PM · ' + pmShortName(run) : (run.stage || run.kind)) + (run.live ? ' ●' : '');
}
function renderTermTabs() {
  const owner = selectedIssue || selectedRun.runId || '';
  if (owner !== logTabsOwner) { logTabsOwner = owner; logTabs = []; activeTermTab = 'session'; }
  if (!logTabs.length) activeTermTab = 'session';
  const bar = $('termTabs');
  bar.hidden = !logTabs.length;
  bar.innerHTML = logTabs.length
    ? '<div class="term-tab' + (activeTermTab === 'session' ? ' on' : '') + '" data-term-tab="session">Terminal</div>'
      + logTabs.map((tab) => '<div class="term-tab' + (activeTermTab === tab.id ? ' on' : '') + '" data-term-tab="' + esc(tab.id) + '">' + esc(logTabLabel(new URLSearchParams(tab.query))) + '<button type="button" class="x" data-term-close="' + esc(tab.id) + '" title="Close this log">×</button></div>').join('')
    : '';
  $('terminal').hidden = activeTermTab !== 'session';
  $('logPane').hidden = activeTermTab === 'session';
}
async function loadLogTab(tab) {
  const pane = $('logPane');
  if (activeTermTab !== tab.id) return;
  try {
    const text = await (await api('/api/transcript?' + tab.query)).text();
    if (activeTermTab !== tab.id) return;
    const atBottom = tab.fresh || pane.scrollHeight - pane.scrollTop - pane.clientHeight < 24;
    pane._txOpen = tab.open;
    if (text.trim() === '') { pane.classList.remove('tx'); pane.textContent = 'The session transcript is empty.'; }
    else setTx(pane, text);
    tab.fresh = false;
    if (atBottom) pane.scrollTop = pane.scrollHeight;
  } catch (err) {
    pane.classList.remove('tx');
    pane.textContent = err.message;
  }
}
function showLogTab(id) {
  activeTermTab = id;
  clearInterval(logTimer);
  logTimer = null;
  renderTermTabs();
  const tab = logTabs.find((entry) => entry.id === id);
  if (!tab) return;
  const pane = $('logPane');
  pane.classList.remove('tx');
  pane.textContent = 'Loading…';
  tab.fresh = true;
  void loadLogTab(tab);
  const run = runById(new URLSearchParams(tab.query).get('runId') || '');
  if (run && run.live) logTimer = setInterval(() => void loadLogTab(tab), 2000);
}
function openLogTab(query) {
  renderTermTabs();
  const id = query.get('runId') || query.toString();
  if (!logTabs.some((tab) => tab.id === id)) logTabs.push({ id, query: query.toString(), open: new Set(), fresh: true });
  try { localStorage.setItem('softdev-term-hidden', '0'); } catch (error) {}
  $('workspace').classList.remove('term-hidden');
  $('termToggle').textContent = 'Hide terminal';
  showLogTab(id);
}
document.addEventListener('click', (event) => {
  const close = event.target.closest && event.target.closest('[data-term-close]');
  if (close) {
    const id = close.getAttribute('data-term-close');
    logTabs = logTabs.filter((tab) => tab.id !== id);
    if (activeTermTab === id) { clearInterval(logTimer); logTimer = null; activeTermTab = 'session'; }
    renderTermTabs();
    event.stopPropagation();
    return;
  }
  const tab = event.target.closest && event.target.closest('[data-term-tab]');
  if (tab) showLogTab(tab.getAttribute('data-term-tab'));
}, true);

async function openTranscript(title, query) {
  if (!$('terminalPanel').hidden && currentView === 'workspace') { openLogTab(new URLSearchParams(query)); return; }
  $('transcript-title').textContent = title;
  $('transcript-body').classList.remove('tx');
  $('transcript-body').textContent = 'Loading…';
  $('transcript').showModal();
  try {
    const body = $('transcript-body');
    body._txOpen = new Set();
    setTx(body, await (await api('/api/transcript?' + query)).text());
  } catch (err) {
    $('transcript-body').classList.remove('tx');
    $('transcript-body').textContent = err.message;
  }
}

async function openWorkerLog(name, file) {
  $('transcript-title').textContent = name + ' · ' + file;
  $('transcript-body').classList.remove('tx');
  $('transcript-body').textContent = 'Loading…';
  $('transcript').showModal();
  try {
    $('transcript-body').textContent = await (await api('/api/worker-log?' + new URLSearchParams({ name, file }))).text();
  } catch (err) {
    $('transcript-body').textContent = err.message;
  }
}

function currentIssue() {
  return selectedIssue || '';
}

function clearActionStatus() {
  const status = $('actionStatus');
  if (status) { status.textContent = ''; status.className = 'muted'; }
}

function actionLabel(action, busy) {
  const labels = {
    resume: ['Resuming…', 'Resume run'],
    restart: ['Restarting…', 'Restart stage'],
    continue: ['Continuing…', 'Continue'],
    open: ['Opening…', 'Open stage'],
    pause: ['Pausing…', 'Pause'],
    advance: ['Resuming…', 'Resume'],
    stop: ['Stopping…', 'Force stop'],
    untrack: ['Updating…', 'Untrack'],
    start: ['Starting…', 'Start']
  };
  const pair = labels[action] || ['Working…', 'Working'];
  return busy ? pair[0] : pair[1];
}

async function issueAction(action, button) {
  const issue = currentIssue();
  const status = $('actionStatus');
  if (!issue) {
    if (status) { status.className = 'bad'; status.textContent = 'Select an issue first.'; }
    return;
  }
  if ((action === 'stop' || action === 'restart') && !(await askConfirm(action + ' ' + issue + '?', action === 'stop' ? 'Stop run' : 'Restart stage'))) return;
  if (status) { status.className = 'muted'; status.textContent = issue + ' · ' + actionLabel(action, true); }
  if (button) {
    button.disabled = true;
    button.classList.add('busy');
    button.dataset.idleLabel = button.textContent;
    button.textContent = actionLabel(action, true);
  }
  try {
    const result = await (await api('/api/issues/' + action, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ issue }),
    })).json();
    if (!result.ok) throw new Error(result.message || result.error || 'action failed');
    if (status && currentIssue() === issue) {
      status.className = 'ok';
      status.textContent = issue + ' · ' + (action === 'pause' ? 'Pausing after this step.' : (result.message || 'Request accepted.'));
    }
    problem.textContent = '';
    await refresh();
  } catch (err) {
    if (status && currentIssue() === issue) { status.className = 'bad'; status.textContent = issue + ' · ' + err.message; }
    problem.textContent = err.message;
  } finally {
    if (button && button.isConnected) {
      button.disabled = false;
      button.classList.remove('busy');
      button.textContent = button.dataset.idleLabel || actionLabel(action, false);
    }
  }
}

$('openStage').addEventListener('click', () => void issueAction('open', $('openStage')));
$('continueIssue').addEventListener('click', () => void issueAction('continue', $('continueIssue')));
$('resumeRun').addEventListener('click', () => void issueAction('resume', $('resumeRun')));
$('restartStage').addEventListener('click', () => void issueAction('restart', $('restartStage')));

$('newProject').addEventListener('click', () => openProjectDialog(null));
$('newTeam').addEventListener('click', () => openTeamDialog(activeProject() ? activeProject().id : ''));
$('mobileGlobal').addEventListener('click', () => document.body.classList.toggle('show-global'));
// A tap outside the open menu or team list closes it.
document.addEventListener('click', (event) => {
  if (!document.body.classList.contains('show-global') && !document.body.classList.contains('show-hierarchy')) return;
  const target = event.target;
  if (!(target instanceof Element) || target.closest('#global, #hierarchy, #mobileGlobal, #mobileHierarchy')) return;
  document.body.classList.remove('show-global', 'show-hierarchy');
});
$('mobileHierarchy').addEventListener('click', () => document.body.classList.toggle('show-hierarchy'));
document.addEventListener('click', (event) => {
  const b = document.body;
  if (!b.classList.contains('show-global') && !b.classList.contains('show-hierarchy')) return;
  // On a phone the side panels are overlays: picking a view, a meeting, a worker or an issue closes them.
  if (event.target.closest('#global [data-view], #global [data-activity], #hierarchy [data-meeting-open], #hierarchy [data-worker-row], #hierarchy [data-issue-select], #hierarchy [data-run-select]')) {
    setTimeout(() => b.classList.remove('show-global', 'show-hierarchy'), 0);
    return;
  }
  if (event.target.closest('#global, #hierarchy, .mobile-bar, dialog')) return;
  b.classList.remove('show-global', 'show-hierarchy');
});
// The list button names what the side panel holds in this view (the meetings, or the teams and their work).
function syncMobileBar() {
  const list = $('mobileHierarchy');
  if (list) list.textContent = currentView === 'meetings' ? 'Meeting list' : 'Teams';
  document.querySelectorAll('.mobile-bar [data-view]').forEach((button) => button.classList.toggle('on', button.dataset.view === currentView));
}
const globalCollapsedKey = 'softdev-global-collapsed';
function setGlobalCollapsed(collapsed) {
  document.body.classList.toggle('global-collapsed', collapsed);
  $('showGlobal').hidden = !collapsed;
  if (collapsed) localStorage.setItem(globalCollapsedKey, '1');
  else localStorage.removeItem(globalCollapsedKey);
}
if (localStorage.getItem(globalCollapsedKey) === '1') setGlobalCollapsed(true);
$('showGlobal').addEventListener('click', () => setGlobalCollapsed(false));
$('collapseGlobal').addEventListener('click', () => {
  if (window.matchMedia('(max-width:1000px)').matches) document.body.classList.toggle('show-global');
  else setGlobalCollapsed(true);
});
$('saveToken').addEventListener('click', () => {
  const value = $('tokenInput').value.trim();
  if (!value) return;
  token = value;
  localStorage.setItem(tokenKey, value);
  auth.hidden = true;
  void refresh();
});

document.addEventListener('click', async (event) => {
  const target = event.target;
  // Notification and issue actions use SVG icons inside buttons. SVGElement is
  // not an HTMLElement; the old check made those clicks fall through.
  if (!(target instanceof Element)) return;
  if (target.closest('summary') || target.closest('input') || target.closest('label.switch')) return;
  const button = target.closest('button, a, [data-team-head], [data-issue-select], [data-run-select], [data-project-select], [data-view], [data-worker-rename], [data-pm-rename], [data-notification-issue], [data-notification-read], [data-notification-unread], [data-notification-delete], [data-worker-trail]');
  if (!button) return;
  if (button.id === 'saveSlackToken' || button.id === 'removeSlackToken') {
    const field = $('slackToken');
    if (button.id === 'removeSlackToken' && !(await askConfirm('Remove the Slack app token? The app stops listening to Slack until you save a token again.', 'Remove token'))) return;
    try {
      const body = button.id === 'removeSlackToken' ? { remove: true } : { token: field ? field.value.trim() : '' };
      if (button.id === 'saveSlackToken' && !body.token) throw new Error('paste the app-level token (xapp-…) first');
      const result = await (await api('/api/slack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
      if (!result.ok) throw new Error(result.error || 'could not save the Slack token');
      slackInfo = result;
      toast(button.id === 'removeSlackToken' ? 'Slack token removed' : 'Slack token saved');
      renderConfig();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.slackCreate) {
    button.disabled = true;
    try {
      const result = await (await api('/api/slack/channel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: button.dataset.slackCreate, teamId: button.dataset.slackTeam || '' }),
      })).json();
      if (!result.ok) throw new Error(result.error || 'could not create the Slack channel');
      toast('Created #' + result.name);
      if (result.warning) problem.textContent = result.warning;
      delete teamSettingsCache[button.dataset.slackCreate + '/' + (button.dataset.slackTeam || '')];
      await refresh();
      if (button.dataset.slackTeam) await loadTeamSettings(button.dataset.slackTeam);
    } catch (err) { problem.textContent = err.message; button.disabled = false; }
    return;
  }
  if (button.id === 'saveSlackBot' || button.id === 'removeSlackBot') {
    const field = $('slackBotToken');
    if (button.id === 'removeSlackBot' && !(await askConfirm('Remove the Slack bot token? New teams and projects will not get a Slack channel until you save it again.', 'Remove token'))) return;
    try {
      const body = button.id === 'removeSlackBot' ? { removeBot: true } : { botToken: field ? field.value.trim() : '' };
      if (button.id === 'saveSlackBot' && !body.botToken) throw new Error('paste the bot token (xoxb-…) first');
      const result = await (await api('/api/slack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
      if (!result.ok) throw new Error(result.error || 'could not save the Slack bot token');
      slackInfo = result;
      toast(button.id === 'removeSlackBot' ? 'Slack bot token removed' : 'Slack bot token saved');
      renderConfig();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.id === 'saveSlackInvite') {
    try {
      const result = await (await api('/api/slack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ inviteUserId: $('slackInvite').value.trim() }) })).json();
      if (!result.ok) throw new Error(result.error || 'could not save the member id');
      slackInfo = result;
      toast('Member id saved');
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.id === 'saveSlackChannel') {
    const project = activeProject();
    try {
      const result = await (await api('/api/factory/project', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: { id: project.id, name: project.name, owner: project.owner, slackChannel: $('slackProjectChannel').value.trim() } }),
      })).json();
      if (!result.ok) throw new Error(result.error || 'could not save the channel');
      toast('Project channel saved');
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.workerDuplicate) {
    const source = button.dataset.workerDuplicate;
    const target = window.prompt('Name (id) for the copy of ' + source, source + '-2');
    if (!target) return;
    try {
      const result = await (await api('/api/workers/clone', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source, target: target.trim() }),
      })).json();
      if (!result.ok) throw new Error(result.error || 'could not duplicate the worker');
      toast(result.message);
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.collabDelete) {
    const name = button.dataset.collabDelete;
    if (!(await askConfirm('Delete contributor ' + name + '? Its state, logs and reports are archived.', 'Delete contributor'))) return;
    try {
      const result = await (await api('/api/workers/' + encodeURIComponent(name) + '/delete', { method: 'POST' })).json();
      if (!result.ok) throw new Error(result.error || 'could not delete the contributor');
      workerConfigCache = {};
      workerPipelinesCache = {};
      configScope = 'team:' + button.dataset.collabTeam + ':members';
      toast('Deleted ' + name);
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.collabSave) {
    const name = button.dataset.collabSave;
    const cached = workerConfigCache[name];
    if (!cached || !cached.config) { problem.textContent = 'The contributor is still loading; try again in a moment.'; return; }
    try {
      const next = Object.assign({}, cached.config, { profile: $('cwProfile').value || cached.config.profile, model: $('cwModel').value.trim() || cached.config.model });
      const displayName = $('cwName').value.trim();
      if (!displayName) throw new Error('the display name must not be empty');
      next.displayName = displayName;
      const effort = $('cwEffort').value;
      if (effort) next.effort = effort; else delete next.effort;
      if ($('cwLightProfile')) { const light = readLight('cw'); if (light) next.light = light; else delete next.light; }
      if ($('cwStrongProfile')) { const strong = readStrong('cw'); if (strong) next.strong = strong; else delete next.strong; }
      const outsideTeams = cached.config.role === 'pm' || cached.config.role === 'advisor';
      if (cached.config.role === 'advisor' && $('cwWeb')) { if ($('cwWeb').checked) delete next.web; else next.web = false; }
      if (cached.config.role === 'advisor' && $('cwNotion')) { if ($('cwNotion').checked) delete next.notion; else next.notion = false; }
      if (!outsideTeams) {
        const repos = selectedScopeRepos();
        if (repos.length === 0) throw new Error('choose at least one repository for this contributor');
        next.repos = repos;
        delete next.requiredLabels;
        const scope = scopeRules.filter((rule) => rule.values.length).map((rule) => ({ kind: rule.kind, values: rule.values.slice() }));
        if (scope.length) next.scope = scope; else delete next.scope;
        delete next.activeHours;
        Object.assign(next, readWorkerSchedule());
      }
      const persona = { ...(outsideTeams ? { name: displayName } : {}), handle: $('cwPersonaHandle').value.trim(), aliases: $('cwPersonaAliases').value.split(',').map((word) => word.trim()).filter(Boolean), icon: $('cwPersonaIcon').value.trim() };
      if (persona.name || persona.handle || persona.aliases.length || persona.icon) next.persona = persona; else delete next.persona;
      const result = await (await api('/api/worker-config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, config: next }),
      })).json();
      if (!result.ok) throw new Error(result.error || 'could not save the contributor');
      workerConfigCache = {};
      workerPanesFor = '';
      configDirty = false;
      toast('Saved ' + displayName);
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.recoverRun) {
    const note = $('sessionAlertNote');
    try {
      button.disabled = true;
      const issue = button.dataset.recoverIssue;
      const result = await (await api('/api/session/recover', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(issue ? { runId: button.dataset.recoverRun, issue } : { runId: button.dataset.recoverRun }),
      })).json();
      if (note) note.textContent = ' ' + (result.message || 'Resuming…');
      await refresh();
    } catch (err) {
      button.disabled = false;
      if (note) note.textContent = ' ' + err.message;
    }
    return;
  }
  if (button.id === 'savePeople') {
    const people = [...document.querySelectorAll('[data-person-row]')].map((row) => ({
      name: row.querySelector('[data-person="name"]').value.trim(),
      role: row.querySelector('[data-person="role"]').value.trim(),
      slackUserId: row.querySelector('[data-person="slackUserId"]').value.trim(),
    })).filter((person) => person.name || person.slackUserId);
    try {
      const result = await (await api('/api/people', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ escalationsChannel: $('peopleChannel').value.trim(), people, gate: $('peopleGate').value.split('\\n').map((line) => line.trim()).filter(Boolean) }) })).json();
      if (!result.ok) throw new Error(result.error || 'could not save');
      peopleSettings = Object.assign({ defaultGate: peopleSettings.defaultGate }, result.people);
      toast('Saved: the app listens to the escalations channel');
      renderNotifications();
    } catch (err) { $('peopleProblem').textContent = err.message; }
    return;
  }
  if (button.id === 'saveNotifications') {
    try {
      const result = await (await api('/api/notifications/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: $('notifEnabled').checked,
          slackWebhook: $('notifWebhook').value.trim() || null,
          onHumanReview: $('notifHuman').checked,
          onBlocked: $('notifBlocked').checked,
          onInterrupted: $('notifInterrupted').checked,
          onPaused: $('notifPaused').checked,
          onInvalid: $('notifInvalid').checked,
          onBudget: $('notifBudget').checked,
        }),
      })).json();
      notificationSettings = result.settings || notificationSettings;
      await refresh();
      renderNotifications();
          const status = $('notifProblem');
      if (status) { status.textContent = 'Saved.'; status.className = 'ok'; }
    } catch (err) {
      const status = $('notifProblem');
      if (status) { status.textContent = err.message; status.className = 'bad'; }
    }
    return;
  }
  if (button.id === 'testNotifications') {
    try {
      const result = await (await api('/api/notifications/test', { method: 'POST' })).json();
      await refresh();
      const status = $('notifProblem');
      if (status) { status.textContent = result.message || 'Test notification saved.'; status.className = result.ok ? 'ok' : 'bad'; }
    } catch (err) {
      const status = $('notifProblem');
      if (status) { status.textContent = err.message; status.className = 'bad'; }
    }
    return;
  }
  if (button.id === 'markNotificationsRead') {
    try {
      await api('/api/notifications/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ all: true }),
      });
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.id === 'clearReadNotifications') {
    if (!(await askConfirm('Delete all notifications marked read? The audit trail keeps the underlying events.', 'Delete read notifications'))) return;
    try {
      await api('/api/notifications/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ read: true }),
      });
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.notifGroup) {
    const key = button.dataset.notifGroup;
    if (notifOpenGroups.has(key)) notifOpenGroups.delete(key); else notifOpenGroups.add(key);
    renderNotifications();
    return;
  }
  if (button.dataset.notificationRead) {
    try {
      await api('/api/notifications/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: button.dataset.notificationRead.split(',') }),
      });
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.notificationUnread) {
    try {
      await api('/api/notifications/unread', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: [button.dataset.notificationUnread] }),
      });
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.notificationDelete) {
    if (!(await askConfirm('Delete this notification from the inbox? The audit trail keeps the underlying event.', 'Delete notification'))) return;
    try {
      await api('/api/notifications/delete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: button.dataset.notificationDelete.split(',') }),
      });
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.notificationIssue) {
    selectIssue(button.dataset.notificationIssue);
    return;
  }
  if (button.id === 'savePmDefaults') {
    await savePmSetting({
      profile: $('pmDefaultProfile').value,
      model: $('pmDefaultModel').value.trim(),
      effort: $('pmDefaultEffort').value,
    });
    return;
  }
  if (button.id === 'savePmLoads') {
    await savePmSetting(readLoads('pm'));
    return;
  }
  if (button.dataset.resetPrompt) {
    const data = teamSettingsCache[activeProject().id + '/' + configScope.split(':')[1]];
    const defaults = { tmSelect: data && data.manager ? data.manager.plannerDefault : '', tmHumanReview: data ? data.defaults.humanReview : '', tmNeedsHuman: data ? data.defaults.needsHuman : '' };
    const box = $(button.dataset.resetPrompt);
    if (box) { box.value = defaults[button.dataset.resetPrompt] || ''; configDirty = true; const note = document.getElementById('cfgDirty'); if (note) note.textContent = 'Unsaved changes'; }
    return;
  }
  if (button.dataset.teamSave) {
    const project = activeProject();
    const key = project.id + '/' + button.dataset.teamSave;
    const data = teamSettingsCache[key];
    const checked = (attr) => [...document.querySelectorAll('[' + attr + ']')].filter((box) => box.checked).map((box) => box.getAttribute(attr));
    const settings = Object.assign({}, data.settings || {});
    let manager;
    if (button.id === 'saveTeamMembers') {
      const loads = readLoads('tw');
      settings.mcp = loads.mcp === null ? undefined : loads.mcp;
      settings.disablePlugins = loads.disablePlugins;
      delete settings.launchTo;
    } else {
      const loads = readLoads('tm');
      const same = (value, base) => (value.trim() === String(base || '').trim() ? '' : value);
      settings.manager = {
        mcp: loads.mcp === null ? undefined : loads.mcp,
        disablePlugins: loads.disablePlugins,
      };
      settings.slackChannel = $('tmSlack').value.trim();
      delete settings.escalateTo;
      manager = { name: data.manager.name, profile: $('tmProfile').value, model: $('tmModel').value.trim(), effort: $('tmEffort').value, light: readLight('tm'), displayName: $('tmDisplayName').value.trim(), persona: { handle: $('tmPersonaHandle').value.trim(), aliases: $('tmPersonaAliases').value.split(',').map((word) => word.trim()).filter(Boolean), icon: $('tmPersonaIcon').value.trim() } };
    }
    try {
      const result = await (await api('/api/factory/team-settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, teamId: button.dataset.teamSave, settings, manager }),
      })).json();
      if (!result.ok) throw new Error(result.error || 'could not save the team settings');
      delete teamSettingsCache[key];
      workerPipelinesCache = {};
      configDirty = false;
      toast('Team settings saved');
      await loadTeamSettings(button.dataset.teamSave);
    } catch (err) {
      problem.textContent = err.message;
    }
    return;
  }
  if (button.dataset.pmMode) { void savePmSetting({ auto: button.dataset.pmMode === 'auto' }); return; }
  if (button.dataset.projectSelect) { event.preventDefault(); selectProject(button.dataset.projectSelect); return; }
  if (button.dataset.view) { event.preventDefault(); setView(button.dataset.view); return; }
  if (button.dataset.issueSelect) { event.preventDefault(); selectIssue(button.dataset.issueSelect); return; }
  if (button.dataset.pmReconnect) {
    if (!(await askConfirm('Restart this Claude process to reconnect its MCP servers? The session resumes the same conversation; an active session is refused.', 'Reconnect MCPs'))) return;
    try {
      const data = await (await api('/api/mcp/reconnect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runIds: [button.dataset.pmReconnect] }),
      })).json();
      if (!data.ok) {
        const first = data.results && data.results[0];
        throw new Error((first && first.message) || data.error || 'could not reconnect the session');
      }
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.pmResume) {
    try {
      const result = await (await api('/api/pm/resume', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runId: button.dataset.pmResume }),
      })).json();
      if (!result.ok) throw new Error(result.error || result.message || 'could not resume the session');
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.pmComplete) {
    if (!(await askConfirm('Mark this session completed? A live terminal is closed; the transcript stays on disk.', 'Mark completed'))) return;
    try {
      const result = await (await api('/api/pm/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runIds: button.dataset.pmComplete.split(',').filter(Boolean) }),
      })).json();
      if (!result.ok) throw new Error(result.error || result.message || 'could not complete the session');
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.pmDelete) {
    if (!(await askConfirm('Delete this session? Its journal entries are removed; the Claude Code transcript stays on disk.', 'Delete session'))) return;
    try {
      for (const runId of button.dataset.pmDelete.split(',').filter(Boolean)) {
        const result = await (await api('/api/pm/delete', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ runId }),
        })).json();
        if (!result.ok) throw new Error(result.error || result.message || 'could not delete the session');
      }
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.pmRename) {
    event.stopPropagation();
    const runIds = button.dataset.pmRename.split(',').filter(Boolean);
    startInlineRename(button, button.textContent, async (value) => {
      const result = await (await api('/api/pm/rename', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runIds, name: value }),
      })).json();
      if (!result.ok) throw new Error(result.error || result.message || 'could not rename the session');
    });
    return;
  }
  if (button.dataset.runSelect) {
    event.preventDefault();
    backToWorker = $('workerView').contains(button) ? selectedWorker : '';
    selectRun(button.dataset.runSelect);
    return;
  }
  if (button.id === 'backToWorker') { const name = backToWorker; backToWorker = ''; if (name) selectWorker(name); else selectProject(selectedProjectId); return; }
  if (button.dataset.workerRename) {
    event.stopPropagation();
    startInlineRename(button, button.textContent, async (value) => {
      const result = await (await api('/api/workers/' + encodeURIComponent(button.dataset.workerRename) + '/rename', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: value }),
      })).json();
      if (!result.ok) throw new Error(result.error || 'could not rename the worker');
    });
    return;
  }
  if (button.dataset.workerTab) {
    workerTab = button.dataset.workerTab;
    try { localStorage.setItem('softdev-worker-tab', workerTab); } catch (error) {}
    renderWorkerPage();
    return;
  }
  if (button.dataset.workerTrail) {
    workerTrailFilter = button.dataset.workerTrail;
    renderWorkerPage();
    return;
  }
  if (button.dataset.workerUnblock) {
    const name = button.dataset.workerName || selectedWorker;
    if (!(await askConfirm('Unblock ' + button.dataset.workerUnblock + '? The planner may block it again if it still sees an unmerged prerequisite.', 'Unblock issue'))) return;
    try {
      const result = await (await api('/api/workers/' + encodeURIComponent(name) + '/unblock', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ issue: button.dataset.workerUnblock }),
      })).json();
      if (!result.ok) throw new Error(result.error || result.message || 'could not unblock the issue');
      await loadWorkerPage(name);
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.newAdvisor) {
    const project = activeProject();
    try {
      const result = await (await api('/api/factory/advisor', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: project.id, name: $('newAdvisorName').value, driver: $('newAdvisorDriver').value }) })).json();
      if (!result.ok) throw new Error(result.error || 'could not add the Advisor');
      toast(result.message);
      await refresh();
      configScope = 'advisor:' + result.name;
      renderConfig();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.workerDelete) {
    if (!(await askConfirm('Delete worker ' + button.dataset.workerDelete + '? Its state and logs are archived.', 'Delete worker'))) return;
    try {
      const result = await (await api('/api/workers/' + encodeURIComponent(button.dataset.workerDelete) + '/delete', { method: 'POST' })).json();
      if (!result.ok) throw new Error(result.error || 'could not delete the worker');
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.teamRename) {
    const project = projectById(button.dataset.teamProject);
    const team = project && project.teams ? project.teams.find((entry) => entry.id === button.dataset.teamRename) : null;
    if (!team || !project) { problem.textContent = 'That team no longer exists; the list has been refreshed.'; await refresh(); return; }
    const nameElement = document.querySelector('[data-team-rename="' + team.id + '"].name') || button;
    startInlineRename(nameElement, team.name, async (value) => {
      const result = await (await api('/api/factory/team', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, team: { id: team.id, name: value } }),
      })).json();
      if (!result.ok) throw new Error(result.error || 'could not rename the team');
    });
    return;
  }
  if (button.dataset.teamDelete) {
    if (!(await askConfirm('Delete this team and all its workers?', 'Delete team'))) return;
    try {
      const result = await (await api('/api/factory/team', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: button.dataset.teamProject, delete: button.dataset.teamDelete }),
      })).json();
      if (!result.ok) throw new Error(result.error || 'could not delete the team');
      if (result.warning) problem.textContent = result.warning;
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.worker) {
    button.disabled = true;
    try {
      const result = await (await api('/api/workers/' + encodeURIComponent(button.dataset.worker) + '/' + button.dataset.action, { method: 'POST' })).json();
      if (!result.ok) throw new Error(result.error || result.message || 'worker action failed');
      await refresh();
    } catch (err) { problem.textContent = err.message; }
    finally { button.disabled = false; }
    return;
  }
  if (button.dataset.workerSettings) { await openWorkerSettings(button.dataset.workerSettings); return; }
  if (button.dataset.teamNewWorker) {
    void openWorkerSettings('', true, button.dataset.teamNewWorker);
    return;
  }
  if (button.dataset.teamSettings) {
    configScope = 'team:' + button.dataset.teamSettings + ':manager';
    configDirty = false;
    setView('config');
    return;
  }
  if (button.dataset.teamHead) {
    const id = button.dataset.teamHead;
    if (collapsedTeams.has(id)) collapsedTeams.delete(id); else collapsedTeams.add(id);
    try { localStorage.setItem('softdev-teams-collapsed', JSON.stringify([...collapsedTeams])); } catch (error) { /* storage can be unavailable */ }
    renderHierarchy();
    return;
  }
  if (button.dataset.briefReset) {
    const box = $('brief-' + button.dataset.briefReset);
    if (box) box.value = box.dataset.briefDefault || '';
    return;
  }
  if (button.dataset.briefSave) {
    const name = button.dataset.briefSave;
    const cached = workerConfigCache[name];
    const box = $('brief-' + name);
    if (!cached || !cached.config || !box) return;
    try {
      const next = Object.assign({}, cached.config);
      if (box.value.trim() && box.value.trim() !== String(cached.briefDefault || '').trim()) next.brief = box.value; else delete next.brief;
      const result = await (await api('/api/worker-config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, config: next }) })).json();
      if (!result.ok) throw new Error(result.error || 'could not save the brief');
      delete workerConfigCache[name];
      toast('Saved the brief of ' + (cached.config.displayName || name));
      if (currentView === 'config') renderConfig();
    } catch (err) { problem.textContent = err.message; }
    return;
  }
  if (button.dataset.workerConfigure) {
    openWorkerConfig(button.dataset.workerConfigure);
    return;
  }
  if (button.dataset.pmWorkerSession) {
    void openPmDialog('', button.dataset.pmWorkerSession);
    return;
  }
  if (button.dataset.teamManagerSession) {
    void openPmDialog(button.dataset.teamManagerSession);
    return;
  }
  if (button.dataset.teamNewManager) {
    void openWorkerSettings('', true, button.dataset.teamNewManager, 'manager');
    return;
  }
  if (button.dataset.projectSettings) {
    openProjectDialog(button.dataset.projectSettings === '1' ? activeProject() : projectById(button.dataset.projectSettings));
    return;
  }
  if (button.dataset.projectDelete) { await removeProject(button.dataset.projectDelete); return; }
  if (button.dataset.newTeam) { openTeamDialog(activeProject() ? activeProject().id : ''); return; }
  if (button.dataset.settings) { if (currentIssue()) await openSettings(currentIssue()); return; }
  if (button.dataset.issueAction) { await issueAction(button.dataset.issueAction, button); return; }
  if (button.dataset.log) { await openWorkerLog(button.dataset.log, button.dataset.file); return; }
  if (button.dataset.transcript) {
    const run = button.dataset.run;
    await openTranscript(button.dataset.transcript + ' · ' + run, new URLSearchParams({ issue: button.dataset.transcript, runId: run }));
    return;
  }
  if (button.dataset.transcriptIssue) {
    const runs = runsFor(button.dataset.transcriptIssue);
    if (runs.length) {
      await openTranscript(button.dataset.transcriptIssue + ' · ' + runs[0].runId, new URLSearchParams({ issue: button.dataset.transcriptIssue, runId: runs[0].runId }));
    } else problem.textContent = 'No transcript for ' + button.dataset.transcriptIssue;
    return;
  }
});

document.addEventListener('toggle', (event) => {
  const target = event.target;
}, true);

document.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const row = target.closest('[data-worker-row]');
  if (!row || target.closest('button, input, label.switch, summary, a, details, [data-worker-rename]')) return;
  const name = row.dataset.workerRow;
  if (!name) return;
  if (expandedWorkers.has(name)) expandedWorkers.delete(name);
  else expandedWorkers.add(name);
  selectWorker(name);
});

async function workerPost(path, body, button) {
  if (button) button.disabled = true;
  try {
    const result = await (await api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    if (!result.ok) throw new Error(result.error || 'could not change the worker');
    if (result.message) toast(result.message);
    await refresh();
  } catch (err) {
    problem.textContent = err.message;
  } finally {
    if (button) button.disabled = false;
  }
}

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest('[data-worker-driver],[data-worker-pause]') : null;
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  if (target.dataset.workerDriver) {
    if (target.classList.contains('on')) return;
    void workerPost('/api/workers/' + encodeURIComponent(target.dataset.workerDriver) + '/driver', { driver: target.dataset.driver }, target);
  } else {
    void workerPost('/api/workers/' + encodeURIComponent(target.dataset.workerPause) + '/enable', { enabled: target.dataset.enabled === 'true' }, target);
  }
}, true);

$('issueToggle').addEventListener('change', async () => {
  if (!selectedIssue) return;
  const enabled = $('issueToggle').checked;
  if (enabled && (snapshot.issues.find((entry) => entry.issue === selectedIssue) || {}).tracked === false) {
    $('issueToggle').checked = false;
    openAssignDialog(selectedIssue);
    return;
  }
  await issueAction(enabled ? 'advance' : 'pause');
});

async function trackToggle() {
  const issue = currentIssue();
  if (!issue) return;
  const info = snapshot.issues.find((entry) => entry.issue === issue);
  if (info && info.tracked !== false) {
    await issueAction('untrack');
    return;
  }
  // Tracking is handing the issue to a worker, which then owns it like one it picked.
  openAssignDialog(issue);
}
$('trackIssue').addEventListener('click', () => void trackToggle());

document.addEventListener('change', async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.dataset.issueToggle) return;
  const issue = target.dataset.issueToggle;
  // Turning an untracked issue on means giving it to a worker first.
  if (target.checked && (snapshot.issues.find((entry) => entry.issue === issue) || {}).tracked === false) {
    target.checked = false;
    openAssignDialog(issue);
    return;
  }
  target.disabled = true;
  try {
    const result = await (await api('/api/issues/' + (target.checked ? 'advance' : 'pause'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ issue }),
    })).json();
    if (!result.ok) throw new Error(result.message || result.error || 'could not change the issue');
    await refresh();
  } catch (err) {
    target.checked = !target.checked;
    problem.textContent = err.message;
  } finally {
    target.disabled = false;
  }
});

document.addEventListener('toggle', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLDetailsElement) || !target.dataset.workerDetails) return;
  if (target.open) workerDetailsOpen.add(target.dataset.workerDetails);
  else workerDetailsOpen.delete(target.dataset.workerDetails);
}, true);

setupSplitters();
$('dashboardView').addEventListener('change', (event) => {
  const target = event.target;
  if (!target || !target.id) return;
  if (target.id === 'dashDays') {
    dashboardDays = Number(target.value) || 14;
    try { localStorage.setItem('softdev-dash-days', String(dashboardDays)); } catch { /* storage can be unavailable */ }
    void loadMetrics(true);
  } else if (target.id === 'dashRepo') {
    dashboardRepo = target.value || '';
    try { localStorage.setItem('softdev-dash-repo', dashboardRepo); } catch { /* storage can be unavailable */ }
    void loadMetrics(true);
  }
});
$('dashboardView').addEventListener('click', (event) => {
  const tab = event.target.closest ? event.target.closest('[data-dash-tab]') : null;
  if (!tab) return;
  dashboardTab = tab.getAttribute('data-dash-tab');
  try { localStorage.setItem('softdev-dash-tab', dashboardTab); } catch { /* storage can be unavailable */ }
  dashboardKey = '';
  renderDashboard();
});
$('dashboardView').addEventListener('change', (event) => {
  if (event.target && event.target.id === 'dashMetric') {
    dashboardMetric = event.target.value;
    try { localStorage.setItem('softdev-dash-metric', dashboardMetric); } catch { /* storage can be unavailable */ }
    dashboardKey = '';
    renderDashboard();
    return;
  }
  if (event.target && event.target.id === 'dashActor') {
    dashboardActor = event.target.value;
    dashboardKey = '';
    renderDashboard();
  }
});
$('notificationsView').addEventListener('click', (event) => {
  const tab = event.target.closest ? event.target.closest('[data-notif-tab]') : null;
  const filter = event.target.closest ? event.target.closest('[data-notif-filter]') : null;
  if (tab) {
    notifTab = tab.getAttribute('data-notif-tab');
    try { localStorage.setItem('softdev-notif-tab', notifTab); } catch { /* storage can be unavailable */ }
  } else if (filter) {
    notifFilter = filter.getAttribute('data-notif-filter');
  } else return;
  renderNotifications();
});
$('notificationsView').addEventListener('change', (event) => {
  if (event.target && event.target.id === 'notifUnreadOnly') {
    notifUnreadOnly = event.target.checked;
    renderNotifications();
  }
});
function switchProjectKeepView(id) {
  selectedProjectId = id;
  try { localStorage.setItem('softdev-project', id); } catch (error) { /* storage can be unavailable */ }
  selectedIssue = '';
  selectedRun = { issue: '', runId: '', title: '' };
  selectedWorker = '';
  workerPageData = null;
  pipeline = null;
  teamSettingsCache = {};
  workerPipelinesCache = {};
  workerConfigCache = {};
  void loadPmSettings();
  renderAll();
}

$('configView').addEventListener('click', async (event) => {
  const back = event.target.closest ? event.target.closest('#configBack') : null;
  if (back) {
    if (configDirty && !(await askConfirm('This page has changes you have not saved. Leave without saving?', 'Unsaved changes'))) return;
    configDirty = false;
    configPhoneOpen = false;
    renderConfig();
    return;
  }
  const toggle = event.target.closest ? event.target.closest('[data-config-project-toggle]') : null;
  if (toggle) {
    const id = toggle.getAttribute('data-config-project-toggle');
    const open = toggle.getAttribute('aria-expanded') === 'true';
    if (open) {
      configNavOpen.delete(id);
      configNavClosed.add(id);
    } else {
      configNavOpen.add(id);
      configNavClosed.delete(id);
    }
    renderConfig();
    return;
  }
  const tab = event.target.closest ? event.target.closest('[data-config-scope]') : null;
  if (!tab) return;
  if (configDirty && !(await askConfirm('This page has changes you have not saved. Leave without saving?', 'Unsaved changes'))) return;
  configDirty = false;
  const projectId = tab.getAttribute('data-config-project');
  configScope = tab.getAttribute('data-config-scope');
  if (narrowLayout()) configPhoneOpen = true;
  if (projectId) { configNavOpen.add(projectId); configNavClosed.delete(projectId); }
  const current = activeProject();
  if (projectId && (!current || current.id !== projectId)) { switchProjectKeepView(projectId); return; }
  renderConfig();
});
$('configView').addEventListener('input', (event) => {
  // Cards with their own Save button (the Slack tokens) are not part of the page's unsaved-changes check.
  if (event.target && event.target.closest && event.target.closest('.no-dirty')) return;
  configDirty = true;
  const note = document.getElementById('cfgDirty');
  if (note) note.textContent = 'Unsaved changes';
});
$('configView').addEventListener('change', (event) => {
  if (event.target && event.target.closest && event.target.closest('.no-dirty')) return;
  configDirty = true;
  const note = document.getElementById('cfgDirty');
  if (note) note.textContent = 'Unsaved changes';
});
$('archiveView').addEventListener('input', (event) => {
  if (event.target && event.target.id === 'archiveSearch') { archiveQuery = event.target.value; renderArchive(); }
});
$('archiveView').addEventListener('change', (event) => {
  if (!event.target) return;
  if (event.target.id === 'archiveKind') { archiveKind = event.target.value; renderArchive(); }
  if (event.target.id === 'archiveProject') { archiveProject = event.target.value; renderArchive(); }
});
function formatGiB(bytes) {
  const gib = bytes / (1024 * 1024 * 1024);
  return (gib >= 100 ? gib.toFixed(0) : gib.toFixed(1)) + ' GB';
}

// A read-only look at the machine. More items can be added to the groups below.
async function refreshStatusBar() {
  const bar = $('statusbar');
  try {
    const status = await (await api('/api/system-status')).json();
    const item = (cls, text, title) => '<span class="sb-item ' + cls + '" title="' + esc(title) + '">' + esc(text) + '</span>';
    const left = [item('env', status.host.kind === 'wsl' ? 'WSL: ' + status.host.name : status.host.name, status.host.kind === 'wsl' ? 'Linux running inside Windows' : 'This machine')];
    const right = [];
    const wsl = status.host.kind === 'wsl';
    if (wsl && status.linux) {
      const files = (status.wslFiles || []).map((file) => file.name + ': ' + formatGiB(file.sizeBytes)).join(', ');
      right.push(item('', 'WSL disk ' + formatGiB(status.linux.usedBytes) + ' used', 'Linux disk inside WSL: ' + formatGiB(status.linux.usedBytes) + ' used, ' + formatGiB(status.linux.freeBytes) + ' free of the ' + formatGiB(status.linux.totalBytes) + ' its file may grow to. That free figure is not the real limit: the file lives on a Windows drive.' + (files ? ' Disk files on Windows: ' + files + '.' : '')));
    }
    for (const volume of status.volumes) {
      const text = wsl ? volume.label + ' ' + formatGiB(volume.freeBytes) + ' free' : 'Disk ' + formatGiB(volume.usedBytes) + ' used · ' + formatGiB(volume.freeBytes) + ' free';
      const title = volume.label + ': ' + formatGiB(volume.usedBytes) + ' used, ' + formatGiB(volume.freeBytes) + ' free of ' + formatGiB(volume.totalBytes) + (wsl ? '. WSL stores its disk file here, so builds in worktrees consume it.' : '.') + (volume.level === 'ok' ? '' : ' Running low.');
      right.push(item(volume.level === 'ok' ? '' : volume.level, text, title));
    }
    if (status.reclaimableBytes && status.reclaimableBytes >= 5 * 1024 * 1024 * 1024) {
      right.push(item('', '≈ ' + formatGiB(status.reclaimableBytes) + ' reclaimable', 'WSL’s disk file is ' + formatGiB(status.reclaimableBytes) + ' larger than the data inside it, because deleted files never shrink it. Compacting it returns that space to Windows: run fstrim in WSL, wsl --shutdown, then compact the .vhdx from an elevated PowerShell.'));
    }
    right.push(item(status.memory.level === 'ok' ? '' : status.memory.level, 'RAM ' + formatGiB(status.memory.freeBytes) + ' free', 'RAM: ' + formatGiB(status.memory.freeBytes) + ' available of ' + formatGiB(status.memory.totalBytes) + (wsl ? ' (the share Windows gives WSL)' : '')));
    bar.innerHTML = '<div class="sb-group">' + left.join('') + '</div><div class="sb-group">' + right.join('') + '</div>';
  } catch {
    bar.innerHTML = '<div class="sb-group"><span class="sb-item">Machine status unavailable</span></div>';
  }
}
void refreshStatusBar();
setInterval(() => void refreshStatusBar(), 15000);
setInterval(() => void refreshSlackStatus(), 5000);
const chartTip = document.createElement('div');
chartTip.className = 'chart-tip';
chartTip.hidden = true;
document.body.appendChild(chartTip);
document.addEventListener('mousemove', (event) => {
  const target = event.target && event.target.closest ? event.target.closest('[data-tip]') : null;
  if (!target) { chartTip.hidden = true; return; }
  chartTip.textContent = target.getAttribute('data-tip');
  chartTip.hidden = false;
  const margin = 12;
  chartTip.style.left = Math.min(window.innerWidth - chartTip.offsetWidth - margin, event.clientX + margin) + 'px';
  chartTip.style.top = Math.max(margin, event.clientY - chartTip.offsetHeight - margin) + 'px';
});
document.addEventListener('mouseleave', () => { chartTip.hidden = true; });
loadConfigInfo();
void refresh();
setInterval(() => void refresh(), 3000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
// END_CONSOLE_SCRIPT
</script>
</body>
</html>`
}
