import { assess, type Attempt } from './attempt.js'
import { contribution, failedBefore, manualBefore, manualKey, type Failures } from './evidence.js'
import type { Partition } from './parallel.js'
import { closure, digest, obligations, requireData, type Profile, reason, type Baseline, type Entry, type Manifest, type Reason, type Work } from './model.js'
import { version } from './kit.js'

export { version }
export const environment = [process.platform, process.arch, process.version, version].join('/')

export function changes(before: Manifest, after: Manifest) {
  const from = new Map(before)
  const to = new Map(after)
  return [...new Set([...from.keys(), ...to.keys()])].sort()
    .filter(path => from.get(path) !== to.get(path))
    .map(path => ({ path, kind: !to.has(path) ? 'deleted' : !from.has(path) ? 'added' : 'modified' }))
}

export type Programs = Record<string,{program:string, binary:string | null, args:string[], format?:string,
  timeoutSeconds:number, cwd:string}>

export function compatible(p: Profile, runtime=environment) {
  const [os,arch]=runtime.split('/')
  return (!p.os || p.os === (os === 'win32' ? 'windows' : os)) && (!p.arch || p.arch === arch)
}

export function summarize(outcomes:{status:string}[]) {
  const counts:Record<string,number>={}
  for (const o of outcomes) counts[o.status]=(counts[o.status] ?? 0)+1
  return {total:outcomes.length,passed:counts.passed ?? 0,counts}
}

export function reviewEvidence(entries:Entry[]) {
  return entries.filter(e => e.kind !== 'note' && (e.kind !== 'claim' || e.status === 'cancelled'))
}

export function manualAt(entries:Entry[],key:string,snapshot:string,artifact:string|undefined,files:Manifest) {
  const observations=entries.filter(e=>e.kind==='manual').filter(e=>manualKey(e)===key)
  const rows=observations.filter(e=>e.snapshot===snapshot)
  const linked=rows.filter(e=>e.afterFailure)
  // Only an explicit regression can supersede an earlier pass on identical bytes.
  const fresh=linked.length===1 && (rows.length===1 ||
    (rows.length===2 && rows.every(e=>e.observation.status==='passed')))
  const current=(fresh?linked:rows).map(e=>e.observation)
  const status=!current.length ? (observations.length ? 'stale' : 'pending') :
    current.length>1 ? 'error' : current[0].status!=='passed' ? 'failed' :
    artifact && !files.some(([p,h])=>p===artifact && h===current[0].artifact) ? 'error' : 'passed'
  return {current,status,regression:fresh ? linked[0] : undefined}
}

export function evaluate(base: Baseline, work: Work, files: Manifest, entries: Entry[], failures:Failures, profiles: Profile[],
    programs: Programs, attempts: Attempt[], focus?: string|Map<string,string[]>, sourceHash?:string, part?:Partition, managed: string[] = []) {
  const issues: Reason[] = []
  const baseline = digest(base)
  const snapshotOf=(tree:Manifest)=>digest([baseline,work,profiles,tree,programs,environment,...(part?[part.id]:[])])
  const snapshot = snapshotOf(part?.files ?? files)
  const allChanges = changes(base.files, files)
  // Keep the full manifest in the snapshot and every change in the audit.
  // Only a verified replacement of an existing copy gets separate attribution.
  const skillChanges=allChanges.filter(d=>d.kind==='modified' && managed.includes(d.path))
  const diff=(part?.diff ?? allChanges).filter(d=>!skillChanges.some(c=>c.path===d.path))
  const plan = base.work
  const revision = digest(plan)
  const paths = closure(plan.tasks ?? [plan],focus)
  const tasks = [...paths.keys()]
  const scope = tasks.slice().sort()
  const profileChanged = digest(base.profiles ?? []) !== digest(profiles)
  if (revision !== digest(work) || profileChanged)
    issues.push(reason('SCOPE_CHANGED',work.id,'Условия или профили изменились после начала работы'))
  const changed=diff.map(d=>d.path).filter(path=>path!==plan.source?.path &&
    plan.paths.some(p=>path===p || path.startsWith(p+'/')))
  if (!changed.length && (!focus || !plan.tasks?.every(t=>!paths.has(t.id) || t.kind==='verification')))
    issues.push(reason('NO_CHANGE', work.id, 'Нет собственных изменений в пределах работы'))
  for (const {path} of diff) {
    if (!plan.paths.some(p => path === p || path.startsWith(p + '/')))
      issues.push(reason('OUT_OF_SCOPE',path,'Изменение вне указанных путей'))
    if (path === plan.source?.path && (!base.sourceHash || base.sourceHash !== sourceHash))
      issues.push(reason('SOURCE_CHANGED',path,'Изменился исходный документ требования'))
  }
  const claims = entries.filter(e => e.kind === 'claim')
  const debts = entries.filter(e => e.kind === 'debt').map(d =>
    ({...d, overdue:!!d.due && d.due < new Date().toISOString().slice(0,10)}))
  const reviews = entries.filter(e => e.kind === 'review')
    .map(e=>({...e,current:e.snapshot===snapshot}))
  const defects = entries.filter(e => e.kind === 'defect')
  requireData(new Set(defects.map(d => d.id)).size === defects.length,'Повтор ID дефекта')
  const links = obligations(plan).filter(o => paths.has(o.task))
  const questions = [...(plan.questions ?? []),...entries.filter(e=>e.kind==='question').map(e=>e.item)]
  if (new Set(questions.map(q=>q.id.toUpperCase())).size!==questions.length)
    issues.push(reason('QUESTION_CONFLICT',plan.id,'Конфликт ID вопросов'))
  const relevant = (criterion:string) => links.some(o=>o.criterion===criterion)
  for (const q of questions)
    if (!q.decision && relevant(q.criterion))
      issues.push(reason('OPEN_QUESTION',q.criterion+'/'+q.id,
        q.question+' При изменении условий укажите в goal нового черновика '+plan.id+', revision '+revision+' и '+q.id+'.'))
  const mapped = plan.fileMap ?? []
  if (mapped.length) {
    for (const {path} of diff) if (!mapped.some(f=>f.path===path) && path!==plan.source?.path)
      issues.push(reason('UNPLANNED_FILE',path,'Изменение не указано в карте файлов'))
    const actual = new Map(files)
    for (const f of mapped.filter(f=>relevant(f.criterion))) {
      if (!actual.has(f.path)) issues.push(reason('MISSING_FILE',f.path,'Файл из плана отсутствует'))
      for (const path of f.dependsOn) if (!actual.has(path))
        issues.push(reason('MISSING_DEPENDENCY',path,'Файл нужен для ' + f.path))
    }
  }
  const recovered=new Map<string,string[]>()
  const outcomes = links.map(o => {
    const ref = o.key
    const path = paths.get(o.task)!.join(' → ')
    const problem = (code:string, text:string) => issues.push(reason(code,ref,path + ' — ' + text))
    const profile = profiles.find(p => p.id === o.profile)
    const {current,status:manualStatus,regression}=manualAt(entries,o.key,snapshot,o.artifact,files)
    const history = attempts.filter(a => a.profile === o.profile && a.check === o.check)
    const latest = history.at(-1)
    const reported = o.case ? latest?.report?.cases.find(c=>c.id===o.case) : undefined
    let status: string=manualStatus
    if (o.profile && (!profile || !compatible(profile))) {
      status = 'unavailable'
      problem('UNAVAILABLE','Нет совместимой среды')
    } else if (o.type !== 'manual') {
      const cmd = programs[o.profile + '/' + o.check]
      status = assess(history,snapshot,environment,digest(cmd ?? null))
      if (status !== 'passed') {
        const detail = latest?.detail ?? 'Проверка не запускалась'
        if (status==='stale') {
          const previous=latest?.environment
          const change=previous && previous!==environment && /^[\w.+/-]{1,160}$/.test(previous)
            ? 'Изменилась среда запуска '+previous+' → '+environment
            : 'Изменился снимок, команда или среда'
          problem('STALE',change+'. Повторите проверку')
        }
        else if (reported?.status==='passed')
          problem(status.toUpperCase(), 'Случай '+o.case+' прошёл, весь запуск не засчитан ('+status+'). '+detail)
        else problem(status.toUpperCase(), reported ? reported.id+' — '+reported.observed : detail)
      }
    } else if (!current.length) {
      problem(status==='stale' ? 'STALE' : 'MISSING_OBSERVATION','Нет актуального наблюдения')
    } else if (current.length !== 1) {
      if (current.some(c => c.status === 'failed')) problem('FAILED','Зафиксировано невыполнение критерия')
      problem('DUPLICATE','Несколько наблюдений для одной версии критерия')
    } else if (status==='failed') {
      problem('FAILED','Зафиксировано невыполнение критерия')
    } else if (status==='error') {
      problem('MISSING_ARTIFACT','Недоступен обязательный артефакт')
    }
    if(status==='passed') {
      if(o.type!=='manual') recovered.set(o.key,failedBefore(o,history))
      else if(regression) recovered.set(o.key,[manualBefore(regression,failures)!])
    }
    return {...o,work:plan.id,id:o.criterion,status,path,observations:current,runId:latest?.runId,
      ...(reported && status!=='stale' && profile && compatible(profile) ? {caseResult:reported} : {})}
  })
  const blockers: {hash:string,entry:Entry}[] = []
  for (const e of entries) {
    if (e.task && !paths.has(e.task)) continue
    const ref = e.task ? paths.get(e.task)!.join(' → ') : work.id
    if (e.kind === 'claim' && e.status === 'cancelled')
      issues.push(reason('CANCELLED',ref,'Задача отменена'))
    if (e.kind === 'blocker' || (e.kind === 'review' && e.findings.length) || e.kind === 'defect') {
      const hash = digest(e)
      blockers.push({hash,entry:e})
      if (e.kind === 'defect') {
        if (!recovered.get(e.key)?.includes(e.before))
          issues.push(reason('REGRESSION_REQUIRED',ref,e.id + ' — нужны воспроизведение до и успех после правки'))
      }
      issues.push(reason('BLOCKER',hash,ref + ' — ' + (e.kind === 'blocker' ? e.text :
        e.kind === 'defect' ? e.id : 'Есть замечания ревью')))
    }
  }
  const summary=summarize(outcomes)
  // A project may identify its own test tree. With no mapping treat all
  // inputs of an automatic profile as potential changes to its verifier.
  const guards = profiles.flatMap(p => [...(p.guards ?? (p.checks ? p.inputs : [])),
    ...(p.checks ?? []).flatMap(c => [c.program,...c.args].map(a => p.cwd === '.' ? a : p.cwd + '/' + a))])
  const changedChecks = diff.filter(({path}) => guards.some(g => g === path || path.startsWith(g + '/')))
  const proven=new Set<string>()
  if (recovered.size && plan.tasks && !changedChecks.length) {
    const original=snapshotOf(base.files)
    for (const [key,failed] of recovered) if(failed.includes(original)) proven.add(key)
  }
  const unattributed=contribution(plan,scope,!!focus,changed,proven,issues)
  const evidence = reviewEvidence(entries)
  const scoped = evidence.filter(e=>e.kind!=='question' || relevant(e.item.criterion))
  const review = digest([snapshot,scope,scoped,attempts])
  const workReview = focus ? digest([snapshot,(plan.tasks ?? [plan]).map(t=>t.id).sort(),evidence,attempts]) : review
  return {issues,workReview,paths,data:{projectId:base.projectId,goal:plan.goal,baseline,snapshot,review,environment,scope,
    revision,feature:plan.feature,questions,fileMap:plan.fileMap,adr:plan.adr,
    paths:plan.paths,card:plan.card,sourceHash,diff:allChanges,skillChanges,outcomes,summary,criteria:plan.criteria,profiles,programs,attempts,claims,debts,reviews,blockers,unattributed,
    parallel:part && {id:part.id,peers:part.peers,foreign:part.foreign},
    changedChecks,checkReview:digest([snapshot,changedChecks]),risks:plan.risks ?? [],tasks:plan.tasks,source:plan.source}}
}
