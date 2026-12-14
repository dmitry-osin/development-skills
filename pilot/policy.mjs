// Pure rules, shared by the CLI and the counterexamples in test/policy.test.mjs.
export function blockers(task, tasks, snapshot) {
  const issues = []
  if (!['Review', 'Done'].includes(task.status)) issues.push('статус ' + task.status)
  for (const [label, items] of [['AC', task.acceptanceCriteria], ['DoD', task.definitionOfDone]]) {
    if (!items?.length || items.some(item => item.checked !== true)) issues.push(label + ' не заполнены')
  }
  for (const id of task.dependencies) {
    if (!tasks.some(t => t.id === id && t.status === 'Done')) issues.push('зависимость ' + id)
  }
  for (const other of tasks) {
    if (other.status !== 'Done' && other.labels.includes('blocks-' + task.id)) {
      issues.push('блокирует ' + other.id)
    }
  }
  if (!snapshot) issues.push('нет набора проверок для ' + task.id)
  else if (!task.finalSummary?.split(/\r?\n/).includes('Reviewed ' + snapshot)) {
    issues.push('нет записи ревью для текущего снимка')
  }
  return issues
}

export function testProblems(criteria, results) {
  const issues = []
  for (const result of results) {
    if (!result.passed) issues.push('тест не пройден: ' + result.name)
  }
  for (const { index } of criteria) {
    if (!results.some(r => r.passed && r.name.startsWith('TASK-1 AC' + index + ':'))) {
      issues.push('нет успешного теста AC' + index)
    }
  }
  return issues
}
