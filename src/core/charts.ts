import type { Metrics } from './metrics'

export interface ChartRow {
  label: string
  value: number
  detail?: string
  /** A CSS color for this bar; wins over the chart's palette. */
  color?: string
}

export interface ChartOptions {
  label: string
  format: (value: number) => string
  width?: number
  height?: number
  /** Palette slot for every bar (default 0). */
  colorIndex?: number
  /** Give each bar its own palette slot, for charts whose bars are different categories. */
  categorical?: boolean
}

export interface UsageBucket {
  day?: string
  model?: string
  provider?: string
  stage?: string
  costUsd: number
  totalTokens: number
}

export interface LineSeries {
  label: string
  values: number[]
  colorIndex?: number
}

export interface LineChartOptions extends ChartOptions {
  labels: string[]
}

/** Validated categorical slots (dark steps); the light theme overrides the same variables. */
function seriesColor(index: number): string {
  return `var(--series-${(index % 8) + 1})`
}

function barColor(row: ChartRow, index: number, options: ChartOptions): string {
  return row.color ?? seriesColor(options.categorical ? index : (options.colorIndex ?? 0))
}

function usd(value: number): string {
  return `$${value.toFixed(2)}`
}

function tokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`
  return String(Math.round(value))
}

function topRows(rows: UsageBucket[], key: 'model' | 'stage', limit = 6): ChartRow[] {
  const sorted = [...rows].sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens)
  const shown: ChartRow[] = sorted.slice(0, limit).map((row) => ({
    label: key === 'model' && row.provider ? `${row.provider} · ${row.model ?? 'unknown'}` : (row[key] ?? 'unknown'),
    value: row.costUsd,
    detail: `${tokens(row.totalTokens)} tokens`,
  }))
  const rest = sorted.slice(limit)
  if (rest.length > 0) {
    shown.push({
      label: 'Other',
      value: rest.reduce((sum, row) => sum + row.costUsd, 0),
      color: 'var(--muted)',
      detail: `${tokens(rest.reduce((sum, row) => sum + row.totalTokens, 0))} tokens`,
    })
  }
  return shown
}

export interface DailyChartRow extends ChartRow {
  tokens: number
}

/** Daily rows with zero-filled days, oldest first. */
export function dailyRows(byDay: UsageBucket[], now: Date = new Date(), days = 14): DailyChartRow[] {
  const byKey = new Map(byDay.map((row) => [row.day, row]))
  const out: DailyChartRow[] = []
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset))
    const key = date.toISOString().slice(0, 10)
    const row = byKey.get(key)
    out.push({
      label: key.slice(5),
      value: row?.costUsd ?? 0,
      tokens: row?.totalTokens ?? 0,
      detail: `${tokens(row?.totalTokens ?? 0)} tokens`,
    })
  }
  return out
}

/** The four dashboard spend charts, built server-side so the page stays dependency-free. */
export function usageCharts(
  summary: {
    byDay: UsageBucket[]
    byModel: UsageBucket[]
    byStage: UsageBucket[]
    byDayModel?: (UsageBucket & { day: string; model: string })[]
  },
  now: Date = new Date(),
): { dailyCost: string; dailyTokens: string; byModel: string; byStage: string } {
  const days = dailyRows(summary.byDay, now)
  const labels = days.map((row) => row.label)
  const split = splitByModel(summary.byDayModel ?? [], labels)
  return {
    dailyCost: split
      ? stackedBarChartSvg(split.map((entry) => ({ ...entry, values: entry.cost })), labels, { label: 'Daily estimated cost', format: usd })
      : barChartSvg(days, { label: 'Daily estimated cost', format: usd, colorIndex: 3 }),
    dailyTokens: split
      ? stackedBarChartSvg(split.map((entry) => ({ ...entry, values: entry.tokens })), labels, { label: 'Daily tokens', format: tokens })
      : barChartSvg(
        days.map((row) => ({ label: row.label, value: row.tokens, detail: undefined })),
        { label: 'Daily tokens', format: tokens, colorIndex: 2 },
      ),
    byModel: hBarChartSvg(topRows(summary.byModel, 'model'), { label: 'Cost by model', format: usd, categorical: true }),
    byStage: hBarChartSvg(topRows(summary.byStage, 'stage'), { label: 'Cost by stage', format: usd, categorical: true }),
  }
}

/** The top models across the range, day by day; everything else is one "Other" series. */
function splitByModel(
  rows: (UsageBucket & { day: string; model: string })[],
  labels: string[],
): { label: string; provider?: string; colorIndex?: number; color?: string; cost: number[]; tokens: number[] }[] | undefined {
  if (rows.length === 0) return undefined
  const keys = (row: UsageBucket & { model: string }): string => `${row.provider ?? ''}\u0000${row.model}`
  const totals = new Map<string, number>()
  for (const row of rows) totals.set(keys(row), (totals.get(keys(row)) ?? 0) + row.costUsd)
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1])
  const top = ranked.slice(0, 5).map(([key]) => key)
  const byKey = new Map(top.map((key, index) => [key, index]))
  const series: { label: string; provider?: string; colorIndex?: number; color?: string; cost: number[]; tokens: number[] }[] = top.map((key, index) => {
    const row = rows.find((candidate) => keys(candidate) === key)!
    return {
      label: row.model,
      ...(row.provider ? { provider: row.provider } : {}),
      colorIndex: index,
      cost: labels.map((label) => sumFor(rows, keys, key, label, 'costUsd')),
      tokens: labels.map((label) => sumFor(rows, keys, key, label, 'totalTokens')),
    }
  })
  const rest = [...totals.entries()].filter(([key]) => !byKey.has(key))
  if (rest.length > 0) {
    const restKeys = new Set(rest.map(([key]) => key))
    series.push({
      label: 'Other',
      color: 'var(--muted)',
      cost: labels.map((label) => rows.filter((row) => restKeys.has(keys(row)) && row.day.slice(5) === label).reduce((sum, row) => sum + row.costUsd, 0)),
      tokens: labels.map((label) => rows.filter((row) => restKeys.has(keys(row)) && row.day.slice(5) === label).reduce((sum, row) => sum + row.totalTokens, 0)),
    })
  }
  return series.filter((entry) => entry.cost.some((value) => value > 0) || entry.tokens.some((value) => value > 0))
}

function sumFor(
  rows: (UsageBucket & { day: string; model: string })[],
  keys: (row: UsageBucket & { model: string }) => string,
  key: string,
  label: string,
  field: 'costUsd' | 'totalTokens',
): number {
  return rows
    .filter((row) => keys(row) === key && row.day.slice(5) === label)
    .reduce((sum, row) => sum + row[field], 0)
}

/** A stacked vertical bar chart with one legend entry per series. */
export function stackedBarChartSvg(
  series: { label: string; provider?: string; values: number[]; colorIndex?: number; color?: string }[],
  labels: string[],
  options: ChartOptions,
): string {
  const active = series.filter((entry) => entry.values.some((value) => value > 0))
  if (labels.length === 0 || active.length === 0) return empty(options.label)
  const width = options.width ?? 1000
  const height = options.height ?? 300
  const left = 66
  const right = 14
  const legendTop = 8
  const top = 46
  const bottom = 48
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const totals = labels.map((_, index) => active.reduce((sum, entry) => sum + Math.max(0, entry.values[index] ?? 0), 0))
  const max = Math.max(1, ...totals)
  const slot = plotWidth / labels.length
  const barWidth = Math.max(5, Math.min(64, slot * 0.62))
  const step = Math.max(1, Math.ceil(labels.length / 8))
  const legend = active.map((entry, index) => {
    const color = entry.color ?? seriesColor(entry.colorIndex ?? index)
    const x = left + (index % 4) * 235
    const y = legendTop + Math.floor(index / 4) * 16
    const label = entry.label.length > 30 ? `${entry.label.slice(0, 28)}…` : entry.label
    return `<rect x="${x}" y="${y}" width="10" height="10" rx="2" style="fill:${color}"></rect>`
      + `<text x="${x + 16}" y="${y + 9}" class="chart-legend">${esc(label)}</text>`
  }).join('')
  const bars = labels.map((label, index) => {
    const x = left + slot * index + (slot - barWidth) / 2
    let base = top + plotHeight
    let drawn = ''
    for (const [at, entry] of active.entries()) {
      const value = Math.max(0, entry.values[index] ?? 0)
      if (value <= 0) continue
      const barHeight = (value / max) * plotHeight
      base -= barHeight
      const color = entry.color ?? seriesColor(entry.colorIndex ?? at)
      const title = `${label} · ${entry.provider ? entry.provider + ' · ' : ''}${entry.label}: ${options.format(value)}`
      drawn += `<rect x="${x.toFixed(1)}" y="${base.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" class="chart-bar" style="fill:${color}" data-tip="${esc(title)}"><title>${esc(title)}</title></rect>`
    }
    const axis = index % step === 0 || index === labels.length - 1
      ? `<text x="${(left + slot * index + slot / 2).toFixed(1)}" y="${height - 8}" text-anchor="${index === 0 ? 'start' : index === labels.length - 1 ? 'end' : 'middle'}" class="chart-axis">${esc(label)}</text>`
      : ''
    return `<g>${drawn}${axis}</g>`
  }).join('')
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(options.label)}" class="chart chart-bar-svg">${axisTicks(max, options.format, top, plotHeight, left, right, width)}${legend}${bars}</svg>`
}

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function empty(label: string): string {
  return `<div class="chart-empty">No ${esc(label)} recorded yet.</div>`
}

function maxValue(rows: ChartRow[]): number {
  return Math.max(0, ...rows.map((row) => (Number.isFinite(row.value) ? row.value : 0)))
}

function axisTicks(
  max: number,
  format: (value: number) => string,
  top: number,
  plotHeight: number,
  left: number,
  right: number,
  width: number,
): string {
  return [0, 0.5, 1]
    .map((fraction) => {
      const y = top + plotHeight - plotHeight * fraction
      return `<line x1="${left}" y1="${y.toFixed(1)}" x2="${width - right}" y2="${y.toFixed(1)}" class="chart-grid"></line>`
        + `<text x="${left - 8}" y="${y.toFixed(1)}" text-anchor="end" dominant-baseline="middle" class="chart-axis">${esc(format(max * fraction))}</text>`
    })
    .join('')
}

/** A responsive vertical bar chart with labelled value axis and hover tooltips. */
export function barChartSvg(rows: ChartRow[], options: ChartOptions): string {
  const shown = rows.filter((row) => Number.isFinite(row.value))
  if (shown.length === 0) return empty(options.label)
  const width = options.width ?? 1000
  const height = options.height ?? 300
  const left = 66
  const right = 14
  const top = 18
  const bottom = 48
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const max = maxValue(shown) || 1
  const slot = plotWidth / shown.length
  const barWidth = Math.max(5, Math.min(64, slot * 0.62))
  const step = Math.max(1, Math.ceil(shown.length / 8))
  const bars = shown
    .map((row, index) => {
      const value = Math.max(0, row.value)
      const barHeight = (value / max) * plotHeight
      const x = left + slot * index + (slot - barWidth) / 2
      const y = top + plotHeight - barHeight
      const title = `${row.label}: ${options.format(value)}${row.detail ? ` · ${row.detail}` : ''}`
      const anchor = index === 0 ? 'start' : index === shown.length - 1 ? 'end' : 'middle'
      const label = index % step === 0 || index === shown.length - 1
        ? `<text x="${(left + slot * index + slot / 2).toFixed(1)}" y="${height - 8}" text-anchor="${anchor}" class="chart-axis">${esc(row.label)}</text>`
        : ''
      return `<g><title>${esc(title)}</title><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="3" class="chart-bar" style="fill:${barColor(row, index, options)}" data-tip="${esc(title)}"></rect>${label}</g>`
    })
    .join('')
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(options.label)}" class="chart chart-bar-svg">${axisTicks(max, options.format, top, plotHeight, left, right, width)}${bars}</svg>`
}

/** A compact horizontal bar chart with a label column and direct values. */
export function hBarChartSvg(rows: ChartRow[], options: ChartOptions): string {
  const shown = rows.filter((row) => Number.isFinite(row.value))
  if (shown.length === 0) return empty(options.label)
  const width = options.width ?? 1000
  const rowHeight = 36
  const top = 12
  const labelWidth = 300
  const valueWidth = 120
  const barWidth = Math.max(40, width - labelWidth - valueWidth - 24)
  const height = top + shown.length * rowHeight + 8
  const max = maxValue(shown) || 1
  const bars = shown
    .map((row, index) => {
      const y = top + index * rowHeight
      const value = Math.max(0, row.value)
      const length = (value / max) * barWidth
      const label = row.label.length > 34 ? `${row.label.slice(0, 32)}…` : row.label
      const title = `${row.label}: ${options.format(value)}${row.detail ? ` · ${row.detail}` : ''}`
      return `<g><title>${esc(title)}</title><text x="0" y="${y + 23}" class="chart-label">${esc(label)}</text>`
        + `<rect x="${labelWidth}" y="${y + 8}" width="${barWidth}" height="16" rx="3" class="chart-track"></rect>`
        + `<rect x="${labelWidth}" y="${y + 8}" width="${length.toFixed(1)}" height="16" rx="3" class="chart-bar" style="fill:${barColor(row, index, options)}" data-tip="${esc(title)}"></rect>`
        + `<text x="${(labelWidth + barWidth + 10).toFixed(1)}" y="${y + 22}" class="chart-value">${esc(options.format(value))}</text></g>`
    })
    .join('')
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(options.label)}" class="chart chart-hbar-svg">${bars}</svg>`
}

/** A line chart for same-unit series (counts per day), with a legend and hover points. */
export function lineChartSvg(series: LineSeries[], options: LineChartOptions): string {
  const labels = options.labels
  const active = series.filter((entry) => entry.values.length > 0)
  if (labels.length === 0 || active.length === 0) return empty(options.label)
  const width = options.width ?? 1000
  const height = options.height ?? 300
  const left = 66
  const right = 16
  const top = 44
  const bottom = 42
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const values = active.flatMap((entry) => entry.values.filter((value) => Number.isFinite(value)))
  const max = Math.max(1, ...values)
  const x = (index: number): number =>
    left + (labels.length === 1 ? plotWidth / 2 : (plotWidth * index) / (labels.length - 1))
  const y = (value: number): number => top + plotHeight - (Math.max(0, value) / max) * plotHeight
  const step = Math.max(1, Math.ceil(labels.length / 8))
  const xLabels = labels
    .map((label, index) =>
      index % step === 0 || index === labels.length - 1
        ? `<text x="${x(index).toFixed(1)}" y="${height - 8}" text-anchor="${index === 0 ? 'start' : index === labels.length - 1 ? 'end' : 'middle'}" class="chart-axis">${esc(label)}</text>`
        : '',
    )
    .join('')
  const legend = active
    .map((entry, index) => {
      const color = seriesColor(entry.colorIndex ?? index)
      const offset = left + index * 180
      return `<g><rect x="${offset}" y="10" width="10" height="10" rx="2" style="fill:${color}"></rect>`
        + `<text x="${offset + 16}" y="19" class="chart-legend">${esc(entry.label)}</text></g>`
    })
    .join('')
  const lines = active
    .map((entry, index) => {
      const color = seriesColor(entry.colorIndex ?? index)
      const points = entry.values.map((value, point) => `${x(point).toFixed(1)},${y(value).toFixed(1)}`).join(' ')
      const dots = entry.values
        .map((value, point) => {
          const title = `${labels[point]} · ${entry.label}: ${options.format(value)}`
          return `<g><circle cx="${x(point).toFixed(1)}" cy="${y(value).toFixed(1)}" r="3" style="fill:${color}"></circle>`
            + `<circle cx="${x(point).toFixed(1)}" cy="${y(value).toFixed(1)}" r="10" fill="transparent" style="pointer-events:all" data-tip="${esc(title)}"></circle></g>`
        })
        .join('')
      return `<polyline points="${points}" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" style="stroke:${color}"></polyline>${dots}`
    })
    .join('')
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(options.label)}" class="chart chart-line-svg">${axisTicks(max, options.format, top, plotHeight, left, right, width)}${legend}${lines}${xLabels}</svg>`
}

/** Delivery and quality charts for the dashboard. */
export function metricsCharts(metrics: Metrics): {
  throughput: string
  stageDurations: string
  repoThroughput: string
  quality: string
} {
  const labels = metrics.sessions.perDay.map((row) => row.day.slice(5))
  const completedByDay = new Map(metrics.completions.perDay.map((row) => [row.day, row.total]))
  const throughput = lineChartSvg(
    [
      { label: 'Sessions started', values: metrics.sessions.perDay.map((row) => row.total), colorIndex: 0 },
      { label: 'Issues completed', values: metrics.sessions.perDay.map((row) => completedByDay.get(row.day) ?? 0), colorIndex: 2 },
    ],
    { label: 'Sessions started and issues completed per day', labels, format: (value) => String(Math.round(value)) },
  )
  const stageDurations = hBarChartSvg(
    metrics.durations.map((row) => ({
      label: row.stage,
      value: row.medianMinutes,
      detail: `mean ${row.meanMinutes} min · ${row.count} runs`,
    })),
    { label: 'Median stage duration', format: (value) => `${value} min`, categorical: true },
  )
  const repoThroughput = hBarChartSvg(
    metrics.repos.map((row) => ({
      label: row.repo.split('/')[1] ?? row.repo,
      value: row.completed,
      detail: `${row.sessions} sessions · ${Math.round(row.failureRate * 100)}% failure`,
    })),
    { label: 'Issues completed by repository', format: String, categorical: true },
  )
  const quality = hBarChartSvg(
    [
      { label: 'Handed off', value: metrics.quality.handedOff, detail: 'stage completed', color: 'var(--ok)' },
      { label: 'Needs human', value: metrics.quality.needsHuman, detail: 'stopped for a person', color: 'var(--warn)' },
      { label: 'Failed', value: metrics.quality.failed, color: 'var(--bad)' },
      { label: 'Interrupted', value: metrics.quality.interrupted, color: 'var(--warn)' },
      { label: 'Declined', value: metrics.quality.declined, color: 'var(--muted)' },
      { label: 'Stopped', value: metrics.quality.stopped, color: 'var(--muted)' },
      { label: 'No handoff', value: metrics.quality.noHandoff, color: 'var(--bad)' },
    ].filter((row) => row.value > 0),
    { label: 'Session outcomes', format: String },
  )
  return { throughput, stageDurations, repoThroughput, quality }
}
