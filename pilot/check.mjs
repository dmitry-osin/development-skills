import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { run } from 'node:test'
import { fileURLToPath } from 'node:url'
import { blockers, testProblems } from './policy.mjs'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const [mode, id, ...extra] = process.argv.slice(2)
if (extra.length || !(mode === 'audit' && !id || mode === 'verify' && /^TASK-\d+$/.test(id))) {
  throw Error('node check.mjs audit | node check.mjs verify TASK-1')
}

function backlog(...args) {
  const output = execFileSync(process.execPath, ['node_modules/backlog.md/cli.js', 'task', ...args, '--json'],
    { encoding: 'utf8' })
  const data = JSON.parse(output)
  if (data.schemaVersion !== 1) throw Error('Неизвестная версия JSON Backlog.md')
  return data
}

const suite = 'test/save-all.test.mjs'
function snapshot(task) {
  // Scope is deliberately limited to the self-contained exercise.
  const hash = createHash('sha256')
  hash.update(JSON.stringify([task.id, task.title, task.description, task.dependencies,
    task.acceptanceCriteria.map(c => c.text), task.definitionOfDone.map(c => c.text)]))
  for (const path of ['src/save-all.mjs', suite, 'check.mjs', 'policy.mjs', 'package-lock.json']) {
    hash.update(JSON.stringify([path, readFileSync(path, 'utf8').replaceAll('\r\n', '\n')]))
  }
  return hash.digest('hex')
}

async function checkModel(task) {
  const before = snapshot(task)
  const results = []
  for await (const { type, data } of run({ files: [suite] })) {
    if (type !== 'test:pass' && type !== 'test:fail') continue
    const passed = type === 'test:pass' && data.skip === undefined && data.todo === undefined
    results.push({ name: data.name, passed })
    console.log(passed ? 'PASS' : 'FAIL', data.name)
    if (data.details?.error) console.error(data.details.error.message)
  }
  const issues = testProblems(task.acceptanceCriteria, results)
  if (snapshot(backlog('view', task.id).task) !== before) issues.push('снимок изменился во время проверки')
  if (!issues.length) console.log('Снимок для ревью', before)
  return { digest: before, issues }
}

const { tasks } = backlog('list')
if (!tasks.length || (id && !tasks.some(t => t.id === id))) throw Error('Карточка не найдена')
const selected = tasks.filter(t => t.status === 'Done' || t.id === id)
for (const item of tasks) console.log(item.id, item.status, item.labels.join(', '), item.title)
for (const item of selected) {
  const { task } = backlog('view', item.id)
  const { digest, issues } = task.id === 'TASK-1' ? await checkModel(task) : { issues: [] }
  issues.push(...blockers(task, tasks, digest))
  if (issues.length) {
    process.exitCode = 1
    console.error(task.id, 'Отклонено:', issues.join(', '))
  } else console.log(task.id, 'Локальные условия выполнены')
}
if (!selected.length) console.log('Закрытых карточек нет. Приёмка не проводилась.')
console.log('Проверено карточек:', selected.length, 'из', tasks.length, '· Статусы не изменены.')
