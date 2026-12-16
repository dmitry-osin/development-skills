import { existsSync, readdirSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assess } from '../core/attempt.js'
import { missingContribution } from '../core/evidence.js'
import { digest, list, unique, Failure, hashField, identifier, nonempty, object, parseObservation, reason, requireData, verdictExit } from '../core/model.js'
import { inspect, readHistory, relatedScopes, projectRead, workIds, plainPath, readJson, totals, verify, type Location } from './files.js'

// This is a deployment prerequisite, not a way to infer an OS identity.
// Neither the working copy nor process arguments select the owner's policy.
export function installedAuthority() {
  const installation = process.platform === 'win32'
    ? 'C:\\Program Files\\Development Skills' : '/opt/devskills'
  const here = fileURLToPath(import.meta.url)
  const expected = join(installation, 'dist', 'project', 'audit.js')
  const owner = join(installation, 'owner')
  // An extra guard for the audit process. Isolation from other processes must
  // still be enforced by the owner at deployment time.
  if (here !== expected || !existsSync(join(owner, 'target.json')) ||
      !process.permission || process.permission.has('fs.write', owner) ||
      process.permission.has('fs.write', join(owner, 'target.json')) ||
      process.permission.has('fs.write', join(owner, 'related')) ||
      process.permission.has('fs.write', join(owner, 'runs')) ||
      process.permission.has('fs.write', join(owner, 'decisions')))
    throw new Failure(3, 'NO_AUTHORITY', 'Нужен независимый запуск владельца')
  plainPath(here)
  return owner
}

function overlaps(a: string, b: string) {
  const path = relative(a, b)
  return !isAbsolute(path) && !path.startsWith('..' + sep) && path !== '..'
}

function policy(owner: string, loc: Location) {
  for (const dir of [loc.root, loc.state]) {
    requireData(!overlaps(dir, owner) && !overlaps(owner, dir), 'Проверяемые данные пересекаются с данными владельца')
  }
  const target = object(readJson(join(owner, 'target.json')),
    ['schemaVersion', 'projectId', 'root', 'state', 'workId', 'baseline', 'current'], 'Задание владельца',['task','blockers','related','parallel'])
  if (!target.workId) throw new Failure(1, 'EMPTY_SCOPE', 'Не задана область приёмки')
  if (target.root !== loc.root || target.state !== loc.state)
    throw new Failure(1, 'WRONG_PROJECT', 'Владелец выбрал другой проект или каталог состояния')
  requireData(typeof target.current === 'number' && Number.isSafeInteger(target.current) &&
    target.current >= 0 && target.current <= 999999, 'Неверный номер решения')
  return {projectId: identifier(target.projectId), id: identifier(target.workId),
    parallel:target.parallel===undefined ? undefined : hashField(target.parallel),
    task:target.task === undefined ? undefined : identifier(target.task),
    related:target.related === undefined ? [] : unique(list(target.related,'related',true).map(identifier)).sort(),
    blockers:target.blockers === undefined ? [] : unique(list(target.blockers,'blockers',true).map(hashField)),
    baseline: hashField(target.baseline), current: target.current}
}

function decision(owner: string, current: number) {
  const dir = join(owner, 'decisions')
  plainPath(dir)
  if (!existsSync(dir) || current === 0)
    throw new Failure(1, 'NO_DECISION', 'Нет действующего решения владельца')
  const names = readdirSync(dir).sort()
  if (names.length !== current ||
    names.some((name, i) => name !== String(i + 1).padStart(6, '0') + '.json'))
    throw new Failure(1, 'DECISION_CONFLICT', 'Неполная или неоднозначная история решений')
  const last = object(readJson(join(dir, names[current - 1])),
    ['schemaVersion', 'sequence', 'decision', 'review', 'time', 'reviewer', 'observations'], 'Решение',['tasks','runs','assessment','rationale','resolved','changedChecks'])
  requireData(last.sequence === current, 'Номер решения не совпадает с текущим')
  requireData(Number.isFinite(Date.parse(nonempty(last.time, 'time'))), 'Некорректная дата решения')
  const reviewer = nonempty(last.reviewer, 'reviewer')
  if (last.decision === 'revoked' || last.decision === 'rejected')
    throw new Failure(1, 'NOT_APPROVED', 'Владелец отозвал или отклонил решение')
  requireData(last.decision === 'accepted' && Array.isArray(last.observations), 'Некорректное решение')
  return {sequence: current, reviewer, time: last.time, review: hashField(last.review),
    observations: last.observations.map(parseObservation),
    tasks:last.tasks === undefined ? [] : unique(list(last.tasks,'tasks').map(identifier)).sort(),
    runs:last.runs === undefined ? [] : list(last.runs,'runs',true).map(hashField),
    assessment:last.assessment === undefined ? undefined : nonempty(last.assessment,'assessment'),
    changedChecks:last.changedChecks === undefined ? undefined : hashField(last.changedChecks),
    rationale:last.rationale === undefined ? undefined : nonempty(last.rationale,'rationale'),
    resolved:last.resolved === undefined ? [] : list(last.resolved,'resolved',true).map(v => {
      const row = object(v,['hash','reason'],'Решение по блокировке')
      return {hash:hashField(row.hash),reason:nonempty(row.reason,'reason')}
    })}
}

function evaluateOwner(loc: Location, owner: string) {
  const target = policy(owner, loc)
  const {data,issues,plan} = inspect(loc,target.id,target.task)
  const latest = decision(owner,target.current)
  const repeats = readHistory(join(owner,'runs',target.id),plan,true)
  const add = (code:string,message:string) => issues.push(reason(code,target.id,message))
  if (target.projectId !== data.projectId || target.baseline !== data.baseline)
    add('BASE_MISMATCH','Проект или исходные условия отличаются от утверждённых')
  if (target.parallel!==data.parallel?.id)
    add('PARALLEL_SCOPE','Владелец не подтвердил точный состав параллельной группы')
  if (data.parallel?.foreign.length)
    add('PARALLEL_DELIVERY','Для приёмки нужна копия без изменений соседних работ')
  if (latest.review !== data.review)
    add('STALE_DECISION','Владелец проверял другой результат')
  if (plan.tasks && (digest(latest.tasks) !== digest(data.scope) || !latest.assessment))
    add('INCOMPLETE_SCOPE','Нужен вывод владельца по всем задачам и зависимостям')
  if (data.changedChecks.length && latest.changedChecks !== data.checkReview)
    add('CHECK_CHANGED','Владелец не рассмотрел изменения проверок')
  if ((data.risks.length || data.changedChecks.length) && !latest.rationale)
    add('RISK_REVIEW','Не обоснована приёмка риска')
  const manual = data.outcomes.filter(o => o.type === 'manual')
  const actual = latest.observations
  if (actual.length !== manual.length || manual.some(o => actual.filter(a =>
      (a.key ?? a.criterion) === o.key && o.criterion === a.criterion && a.status === 'passed' &&
      (!o.artifact || a.artifact === o.observations[0]?.artifact)).length !== 1))
    add('OWNER_CHECK_FAILED','Нужно наблюдение владельца по каждому ручному сценарию')

  if (digest(latest.runs) !== digest(repeats.map(digest)) ||
      repeats.some(r => data.attempts.some(a => r.runId === a.runId)))
    add('RUN_CONFLICT','Повтор использует локальную попытку или не совпадает с историей решения')
  for (const o of data.outcomes) {
    if (o.type === 'manual') continue
    const history = repeats.filter(a => a.profile === o.profile && a.check === o.check)
    const cmd = data.programs[o.profile + '/' + o.check]
    const status = assess(history,data.snapshot,data.environment,digest(cmd ?? null))
    if (status !== 'passed' || history.at(-1)?.review !== data.review)
      issues.push(reason('REPEAT_REQUIRED',o.key,'Нужен независимый повтор по текущей версии — ' + status))
  }

  const known = data.blockers.map(b => b.hash).sort()
  if (digest(known) !== digest(target.blockers.sort()) ||
      digest(known) !== digest(latest.resolved.map(r => r.hash).sort())) {
    add('BLOCKER_CONFLICT','Список препятствий и решения владельца расходятся')
  } else {
    for (let i = issues.length - 1; i >= 0; i--)
      if (issues[i].code === 'BLOCKER' && known.includes(issues[i].ref)) issues.splice(i,1)
  }
  return {target,latest,repeats,issues,data}
}

function evaluateScope(loc: Location, owner: string) {
  const main = evaluateOwner(loc,owner)
  const links = relatedScopes(loc,main.target.id,main.data)
  const related = []
  if (digest(links.map(l => l.id)) !== digest(main.target.related)) {
    main.issues.push(reason('RELATED_SCOPE',main.target.id,'Изменился состав связанных требований'))
  } else {
    for (const link of links) {
      const other = evaluateOwner(loc,join(owner,'related',link.id))
      if (other.target.id !== link.id || !link.tasks.every(t => other.data.scope.includes(t)))
        main.issues.push(reason('RELATED_SCOPE',link.id,'Решение не охватывает общие задачи'))
      // The owner may have reviewed a wider scope. Its overall assessment
      // cannot supply missing evidence for a specific shared task.
      if (!other.target.task) for (const task of link.tasks)
        if (other.data.unattributed.includes(task))
          main.issues.push(missingContribution(link.id+'/'+task))
      for (const issue of other.issues)
        main.issues.push(reason(issue.code,link.id + '/' + issue.ref,issue.message))
      related.push({...other,selected:link.tasks})
    }
  }
  return {...main,related}
}

// The executable supplies a protected directory. Tests use isolated data.
export function audit(loc: Location, owner: string) {
  const first = evaluateScope(loc,owner)
  if (digest(first) !== digest(evaluateScope(loc,owner)))
    throw new Failure(3,'CHANGED_DURING_AUDIT','Состояние изменилось во время проверки')
  const {target,latest,issues,data} = first
  const scope = target.task ? {task:target.task,parent:target.id} :
    data.tasks ? {requirement:target.id} : {work:target.id}
  const rows=first.related.flatMap(r=>r.data.outcomes.filter(o=>r.selected.includes(o.task)))
  const incomplete=issues.some(i=>i.code==='RELATED_SCOPE')
  return {id:target.id,scope,issues,data:{...data,...totals([...data.outcomes,...rows]),...(incomplete?{incomplete}:{}),decision:latest.sequence,
    related:first.related.map(r => ({work:r.target.id,scope:r.data.scope,decision:r.latest.sequence}))},
    exit:verdictExit(issues),result:issues.length ? 'blocked' : 'accepted'}
}

export function diagnose(loc: Location) {
  const issues = []
  const claims = []
  const diagnostics = []
  // A single diagnostic invocation shares one tree and one set of parsed bases.
  // Never reuse them in the two independent reads of the required audit.
  const ids = workIds(loc)
  const view = projectRead(loc)
  const all = new Map(ids.map(id=>[id,inspect(loc,id,undefined,false,view)]))
  const bases = new Map([...all].map(([id,row])=>[id,row.base]))
  const rows=[]
  for (const [id,{data}] of all) {
    for (const task of new Set(data.claims.map(c => c.task))) {
      const check = verify(loc,id,task,false,view,bases)
      issues.push(...check.issues)
      diagnostics.push({work:id,task,issues:check.issues})
      rows.push(...check.data.outcomes)
      claims.push({work:id,task,summary:check.data.summary,byWork:check.data.byWork,parallel:check.data.parallel})
    }
  }
  if (!claims.length) issues.push(reason('EMPTY_SCOPE','','Нет заявлений о завершении'))
  const {summary,byWork}=totals(rows)
  return {issues,claims,summary,byWork,diagnostics}
}
