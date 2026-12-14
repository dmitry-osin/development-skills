import test from 'node:test'
import assert from 'node:assert/strict'
import { summarize } from '../src/save-all.mjs'

const group = (...statuses) => statuses.map((status, id) => ({ id, status }))

test('TASK-1 AC1: all saved', () => {
  assert.equal(summarize(group('saved')).outcome, 'saved')
  assert.equal(summarize(group('saved', 'saved')).outcome, 'saved')
})

test('TASK-1 AC2: mixed results retain document identity and outcome', () => {
  for (const other of ['cancelled', 'failed']) {
    for (const statuses of [['saved', other], [other, 'saved'], ['saved', other, 'saved']]) {
      const expected = group(...statuses)
      assert.deepEqual(summarize(group(...statuses)), { outcome: 'partial', documents: expected })
    }
  }
})

test('TASK-1 AC3: none saved, including an empty batch', () => {
  for (const docs of [[], group('failed'), group('cancelled'), group('cancelled', 'failed')]) {
    assert.equal(summarize(docs).outcome, 'none')
  }
})
