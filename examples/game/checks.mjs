import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { start, collect } from './round.mjs'

// The same checks run from the terminal and from a Development Skills profile.
function check(id, test) {
  try {
    return {id, status:'passed', observed:test()}
  } catch (error) {
    if (!(error instanceof assert.AssertionError)) throw error
    return {id, status:'failed', observed:error.message}
  }
}

const cases = [
  check('rules', () => {
    const first = collect(start())
    assert.equal(first.score, 1)
    const last = collect(first)
    assert.equal(last.score, 2)
    assert.equal(collect(last).score, 2)
    return 'Scores after three collections: 1, 2, 2'
  }),
  check('transitions', () => {
    const first = collect(start())
    assert.equal(first.finished, false)
    assert.equal(collect(first).finished, true)
    assert.deepEqual(start(), {score:0, finished:false})
    return 'Active, finished, fresh round at zero'
  })
]

const [, , file, runId] = process.argv
if (file || runId) {
  assert.ok(file && runId, 'Expected report path and runId')
  writeFileSync(file, JSON.stringify({schemaVersion:1, runId, cases}), {flag:'wx'})
} else {
  console.table(cases)
}
if (cases.some(c => c.status !== 'passed')) process.exitCode = 1
