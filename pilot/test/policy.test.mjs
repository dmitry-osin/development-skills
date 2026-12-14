import test from 'node:test'
import assert from 'node:assert/strict'
import { blockers, testProblems } from '../policy.mjs'

const ac = [{ checked: true, index: 1 }]
const valid = { id: 'TASK-1', status: 'Done', acceptanceCriteria: ac, definitionOfDone: ac,
  dependencies: [], finalSummary: 'Reviewed abc' }

test('a current review and completed checks are accepted', () => {
  assert.deepEqual(blockers(valid, [], 'abc'), [])
  assert.deepEqual(testProblems(ac, [{ name: 'TASK-1 AC1: demo', passed: true }]), [])
})

test('Done alone cannot replace criteria and review', () => {
  const task = { ...valid, acceptanceCriteria: [{ checked: false }], definitionOfDone: [], finalSummary: null }
  assert.equal(blockers(task, [], 'abc').length, 3)
})

test('stale reviews and unconfigured checks block acceptance', () => {
  assert.equal(blockers(valid, [], 'changed').length, 1)
  assert.equal(blockers(valid, [], undefined).length, 1)
})

test('missing dependencies and open blockers count, unrelated debt does not', () => {
  const tasks = [{ id: 'TASK-3', labels: ['debt'], status: 'To Do' },
    { id: 'TASK-4', labels: ['blocks-TASK-1'], status: 'Review' }]
  assert.deepEqual(blockers({ ...valid, dependencies: ['TASK-2'] }, tasks, 'abc'),
    ['зависимость TASK-2', 'блокирует TASK-4'])
})

test('missing, failed or skipped cases cannot satisfy a criterion', () => {
  for (const results of [[], [{ name: 'TASK-1 AC1: demo', passed: false }],
    [{ name: 'TASK-1 AC10: demo', passed: true }]]) {
    assert.ok(testProblems(ac, results).length)
  }
})
