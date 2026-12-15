import type { Attempt } from './attempt.js'
import { obligations, reason, requireData, type Entry, type Reason, type Work } from './model.js'

type Manual=Extract<Entry,{kind:'manual'}>
type Link=ReturnType<typeof obligations>[number]
export type Failures=Map<string,Manual>

export function manualKey(row:Manual) {
  return row.observation.key ?? row.observation.criterion
}

// A causal link survives clock changes, file sorting and replay of an old pass.
export function manualBefore(row:Manual, failures:Failures) {
  if (!row.afterFailure) return
  const prior=failures.get(row.afterFailure)
  requireData(prior && prior.snapshot!==row.snapshot && manualKey(prior)===manualKey(row),
    'Нужен recordId отказа той же проверки на другой версии')
  return prior.snapshot
}

// history is in contiguous journal sequence, already filtered by profile
// and command. Only the matching case can supply the failure.
export function failedBefore(link:Link, history:Attempt[]) {
  const last=history.at(-1)
  if (last?.status!=='passed') return []
  return history.slice(0,-1).filter(a=>a.snapshot!==last.snapshot && a.environment===last.environment &&
    a.command===last.command && a.status==='failed' && (link.case ?
      a.report?.cases.some(c=>c.id===link.case && c.status==='failed') :
      a.exitCode!==null && a.exitCode!==0)).map(a=>a.snapshot)
}

export function missingContribution(task:string) {
  return reason('TASK_EVIDENCE_REQUIRED',task,
    'Для отдельной сдачи нужна собственная правка по карте или отказ на базе и успех после правки')
}

export function contribution(plan:Work,scope:string[],partial:boolean,changed:string[],
    proven:Set<string>,issues:Reason[]) {
  const unattributed:string[]=[]
  if (!plan.tasks || plan.tasks.length<2) return unattributed
  const links=obligations(plan)
  const mapped=(plan.fileMap ?? []).filter(f=>changed.includes(f.path))
    .map(f=>new Set(links.filter(o=>o.criterion===f.criterion).map(o=>o.task)))
  for(const task of plan.tasks) {
    if (!scope.includes(task.id) || task.kind==='verification') continue
    const own=mapped.filter(tasks=>tasks.has(task.id))
    if (own.some(tasks=>tasks.size===1)) continue
    if (plan.fileMap && !own.length) {
      issues.push(reason('NO_TASK_CHANGE',task.id,'Нет изменения, связанного с задачей по карте файлов'))
      continue
    }
    // A check reused by several tasks cannot establish which task changed.
    if (links.some(o=>o.task===task.id && proven.has(o.key) && !links.some(p=>
      p.task!==task.id && p.profile===o.profile && p.check===o.check && p.case===o.case))) continue
    unattributed.push(task.id)
    if(partial) issues.push(missingContribution(task.id))
  }
  return unattributed
}
