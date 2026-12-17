import { describe, expect, it } from 'vitest'
import { baseModel, sameModelReviews } from '../src/core/readiness'
import { parseWorkerConfig, type WorkerState } from '../src/core/worker'

const state = (name: string, displayName: string, role: 'issues' | 'manager', driver?: 'person'): WorkerState => ({ name, displayName, project: 'Widgets', role, ...(driver ? { driver } : {}), status: 'running', pid: 1, active: [], parked: [], blocked: {}, updatedAt: '' })
const config = (model: string, stages: Record<string, { profile?: string; model?: string }> = {}) => parseWorkerConfig({ version: 1, project: 'Widgets', repos: ['o/r'], profile: 'ollama', model, stages })

describe('who reviews with which model', () => {
  it('reads one model through its variant marks', () => {
    expect(baseModel('deepseek-v4.1-flash:cloud[1m]')).toBe(baseModel('deepseek-v4.1-flash[1m]'))
  })

  it("names a model that reviews work it wrote: a Contributor's review stages and the Team Manager's review", () => {
    const alice = { state: state('acme', 'Alice', 'issues'), config: config('deepseek-v4.1-flash:cloud[1m]', { Prepare: { profile: 'claude', model: 'sonnet' }, Implement: { model: 'deepseek-v4.1-flash:cloud[1m]' }, 'Implementation review': { model: 'deepseek-v4.1-flash:cloud[1m]' } }), pipelines: [], hasOwnPipelines: false }
    const ray = { state: state('acme-manager', 'Ray', 'manager'), config: config('deepseek-v4.1-flash[1m]'), pipelines: [], hasOwnPipelines: false }
    expect(sameModelReviews([alice], ray)).toEqual(["deepseek-v4.1-flash reviews work it wrote (Alice): Implementation review (Alice), the Team Manager's review (Ray)."])
  })

  it('says nothing when reviews run on another model, or a person reviews', () => {
    const alice = { state: state('acme', 'Alice', 'issues'), config: config('deepseek', { 'Implementation review': { model: 'sonnet' } }), pipelines: [], hasOwnPipelines: false }
    const ray = { state: state('acme-manager', 'Ray', 'manager', 'person'), config: config('deepseek'), pipelines: [], hasOwnPipelines: false }
    expect(sameModelReviews([alice], ray)).toEqual([])
  })

  it("reads the Team Manager's review step model when its pipeline sets one", () => {
    const alice = { state: state('acme', 'Alice', 'issues'), config: config('deepseek', { 'Implementation review': { model: 'sonnet' } }), pipelines: [], hasOwnPipelines: false }
    const review = { id: 'human-review', name: 'Review', enabled: true, maxInstances: 3, nodes: [{ id: 's', type: 'step', kind: 'review', name: 'Review', prompt: 'x', model: 'sonnet' }], edges: [] }
    const ray = { state: state('acme-manager', 'Ray', 'manager'), config: config('deepseek'), pipelines: [review as never], hasOwnPipelines: true }
    expect(sameModelReviews([alice], ray)).toEqual([])
  })
})
