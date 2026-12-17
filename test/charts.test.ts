import { describe, expect, it } from 'vitest'
import { barChartSvg, dailyRows, hBarChartSvg, lineChartSvg, metricsCharts, usageCharts } from '../src/core/charts'
import type { Metrics } from '../src/core/metrics'

const metrics: Metrics = {
  at: '2026-11-18T12:00:00.000Z',
  days: 14,
  sessions: {
    total: 2,
    live: 0,
    perDay: [
      { day: '2026-11-17', total: 1, byRepo: { 'o/r': 1 } },
      { day: '2026-11-18', total: 1, byRepo: { 'o/r': 1 } },
    ],
  },
  completions: {
    total: 1,
    perDay: [
      { day: '2026-11-17', total: 0, byRepo: {} },
      { day: '2026-11-18', total: 1, byRepo: { 'o/r': 1 } },
    ],
  },
  cycle: { count: 1, meanHours: 5, medianHours: 5 },
  stage: { count: 2, meanMinutes: 10, medianMinutes: 10 },
  durations: [{ stage: 'Test', count: 2, meanMinutes: 10, medianMinutes: 10 }],
  quality: {
    total: 2,
    handedOff: 2,
    needsHuman: 0,
    failed: 0,
    interrupted: 0,
    declined: 0,
    stopped: 0,
    noHandoff: 0,
    failureRate: 0,
  },
  queue: { count: 0, meanMinutes: 0, medianMinutes: 0 },
  handoff: { count: 0, meanSeconds: 0, medianSeconds: 0 },
  repos: [{ repo: 'o/r', sessions: 2, completed: 1, medianStageMinutes: 10, failureRate: 0 }],
  history: [],
  scorecard: [],
}

describe('usage charts', () => {
  it('renders an accessible vertical bar chart and escapes labels', () => {
    const svg = barChartSvg(
      [
        { label: '11-16 <x>', value: 2, detail: '1k tokens' },
        { label: '11-17', value: 0, detail: '0 tokens' },
      ],
      { label: 'Daily cost', format: (value) => `$${value.toFixed(2)}` },
    )
    expect(svg).toContain('<svg')
    expect(svg).toContain('viewBox=')
    expect(svg).toContain('role="img"')
    expect(svg).toContain('aria-label="Daily cost"')
    expect(svg).toContain('11-16 &lt;x&gt;')
    expect(svg).toContain('<rect')
    expect(svg).toContain('<title>11-16 &lt;x&gt;: $2.00 · 1k tokens</title>')
  })

  it('renders an empty state instead of an empty SVG', () => {
    expect(barChartSvg([], { label: 'Daily cost', format: String })).toContain('chart-empty')
    expect(hBarChartSvg([], { label: 'By model', format: String })).toContain('chart-empty')
  })

  it('zero-fills the last fourteen UTC days, oldest first', () => {
    const rows = dailyRows(
      [{ day: '2026-11-16', costUsd: 1.5, totalTokens: 1200 }],
      new Date('2026-11-17T12:00:00Z'),
    )
    expect(rows).toHaveLength(14)
    expect(rows[0].label).toBe('11-04')
    expect(rows.at(-2)).toMatchObject({ label: '11-16', value: 1.5, tokens: 1200 })
    expect(rows.at(-1)).toMatchObject({ label: '11-17', value: 0, tokens: 0 })
  })

  it('keeps the top six models and folds the rest into Other', () => {
    const charts = usageCharts({
      byDay: [],
      byModel: Array.from({ length: 8 }, (_, index) => ({
        model: `m${index}`,
        costUsd: 10 - index,
        totalTokens: 1000,
      })),
      byStage: [{ stage: 'Test', costUsd: 1, totalTokens: 1000 }],
    })
    expect(charts.byModel).toContain('Other')
    expect(charts.byModel).not.toContain('m7')
    expect(charts.byStage).toContain('Cost by stage')
  })

  it('splits the daily cost and token bars by model', () => {
    const charts = usageCharts({
      byDay: [],
      byModel: [],
      byStage: [],
      byDayModel: [
        { day: '2026-11-16', model: 'm1', provider: 'p', costUsd: 3, totalTokens: 300 },
        { day: '2026-11-16', model: 'm2', provider: 'p', costUsd: 1, totalTokens: 100 },
        { day: '2026-11-17', model: 'm1', provider: 'p', costUsd: 2, totalTokens: 200 },
      ],
    }, new Date('2026-11-17T12:00:00Z'))
    expect(charts.dailyCost).toContain('chart-bar-svg')
    expect(charts.dailyCost).toContain('p · m1')
    expect(charts.dailyCost).toContain('p · m2')
    expect(charts.dailyCost).toContain('11-16 · p · m1: $3.00')
    expect((charts.dailyCost.match(/<rect/g) ?? []).length).toBeGreaterThanOrEqual(4) // axis? bars + legend
    expect(charts.dailyTokens).toContain('11-17 · p · m1: 200')
  })
})

describe('metric charts', () => {
  it('renders a two-series line chart with a legend, axes and hover tips', () => {
    const svg = lineChartSvg(
      [
        { label: 'Sessions', values: [1, 3, 2] },
        { label: 'Completed', values: [0, 1, 2], colorIndex: 2 },
      ],
      { label: 'Per day', labels: ['11-16', '11-17', '11-18'], format: String },
    )
    expect(svg).toContain('chart-line-svg')
    expect(svg).toContain('Sessions')
    expect(svg).toContain('var(--series-3)')
    expect(svg).toContain('data-tip="11-17 · Sessions: 3"')
    expect(svg).toContain('class="chart-grid"')
    expect(svg).toContain('<polyline')
  })

  it('builds the four delivery charts', () => {
    const charts = metricsCharts(metrics)
    expect(charts.throughput).toContain('Issues completed')
    expect(charts.stageDurations).toContain('Test')
    expect(charts.stageDurations).toContain('mean 10 min')
    expect(charts.repoThroughput).toContain('r')
    expect(charts.quality).toContain('Handed off')
  })
})

describe('bar colors', () => {
  const rows = [
    { label: 'a', value: 3 },
    { label: 'b', value: 2, color: 'var(--bad)' },
    { label: 'c', value: 1 },
  ]
  const fills = (svg: string): string[] => [...svg.matchAll(/class="chart-bar" style="fill:([^"]+)"/g)].map((m) => m[1]!)

  it('gives categorical bars their own slot and lets a row override it', () => {
    expect(fills(hBarChartSvg(rows, { label: 'x', format: String, categorical: true }))).toEqual([
      'var(--series-1)',
      'var(--bad)',
      'var(--series-3)',
    ])
  })

  it('uses one chosen slot for a single-measure chart', () => {
    expect(new Set(fills(barChartSvg(rows.slice(0, 1).concat(rows.slice(2)), { label: 'x', format: String, colorIndex: 3 })))).toEqual(
      new Set(['var(--series-4)']),
    )
  })
})

