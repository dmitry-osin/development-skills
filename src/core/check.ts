import { digest, reason, type Baseline, type Entry, type Manifest, type Reason, type Work } from './model.js'

export const version = '0.2.0-dev.1'
export const environment = [process.platform, process.arch, process.version, version].join('/')

function changes(before: Manifest, after: Manifest) {
  const from = new Map(before)
  const to = new Map(after)
  return [...new Set([...from.keys(), ...to.keys()])].sort()
    .filter(path => from.get(path) !== to.get(path))
    .map(path => ({ path, kind: !to.has(path) ? 'deleted' : !from.has(path) ? 'added' : 'modified' }))
}

export function evaluate(base: Baseline, work: Work, files: Manifest, entries: Entry[]) {
  const issues: Reason[] = []
  const baseline = digest(base)
  const snapshot = digest([baseline, work, files, environment])
  const diff = changes(base.files, files)
  if (digest(base.work) !== digest(work))
    issues.push(reason('SCOPE_CHANGED', work.id, 'Условия изменились после начала работы'))
  if (!diff.length) issues.push(reason('NO_CHANGE', work.id, 'Изменений относительно исходной версии нет'))
  for (const {path} of diff) {
    if (!base.work.paths.some(p => path === p || path.startsWith(p + '/')))
      issues.push(reason('OUT_OF_SCOPE', path, 'Изменение вне указанных путей'))
  }
  for (const item of entries) {
    if (item.kind === 'blocker') issues.push(reason('BLOCKER', work.id, item.text))
  }
  const outcomes = base.work.criteria.map(({id}) => {
    const observations = entries.flatMap(e =>
      e.kind === 'manual' && e.observation.criterion === id ? [e] : [])
    const current = observations.filter(o => o.snapshot === snapshot)
    if (!current.length) issues.push(observations.length
      ? reason('STALE', id, 'Наблюдение относится к другой версии')
      : reason('MISSING_OBSERVATION', id, 'Нет наблюдения'))
    if (current.length > 1)
      issues.push(reason('DUPLICATE', id, 'Несколько наблюдений для одной версии критерия'))
    if (current.some(o => o.observation.status === 'failed'))
      issues.push(reason('FAILED', id, 'Зафиксировано невыполнение критерия'))
    return {id, observations: current.map(o => o.observation)}
  })
  // Notes are deliberately excluded. Any new evidence or blocker requires another review.
  const review = digest([snapshot, entries.filter(e => e.kind !== 'note')])
  return {issues, data: {projectId: base.projectId, goal: base.work.goal, baseline, snapshot, review, environment,
    diff, outcomes, criteria: base.work.criteria}}
}
