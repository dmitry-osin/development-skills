import { changes } from './check.js'
import { digest, identifier, list, nonempty, object, parseGit, parseManifest,
  hashField, requireData, unique, type Work, type Manifest, type GitState } from './model.js'

export function handoffInput(input:unknown,work:Work) {
  const h = object(input,['kind','snapshot','parents','completed','remaining','obstacles','next'],
    'Передача',['task','reconciliation'])
  requireData(h.kind==='handoff','Ожидается передача')
  const parents = unique(list(h.parents,'parents',true).map(hashField)).sort()
  const task = h.task === undefined ? undefined : identifier(h.task)
  requireData(!task || (work.tasks ?? [work]).some(t=>t.id===task),'Неизвестная задача передачи')
  requireData(parents.length < 2 || h.reconciliation!==undefined,'Нужно объяснить сверку продолжений')
  return {kind:'handoff' as const,snapshot:hashField(h.snapshot),parents,
    ...(task ? {task} : {}),completed:nonempty(h.completed,'completed'),
    remaining:nonempty(h.remaining,'remaining'),next:nonempty(h.next,'next'),
    obstacles:list(h.obstacles,'obstacles',true).map(s=>nonempty(s,'obstacle')),
    ...(h.reconciliation===undefined?{}:{reconciliation:nonempty(h.reconciliation,'reconciliation')})}
}

export function parseContext(input:unknown) {
  const c = object(input,['files','runs','review'],'Контекст',['git'])
  return {files:parseManifest(c.files),runs:unique(list(c.runs,'runs',true).map(identifier)),
    review:hashField(c.review),...(c.git ? {git:parseGit(c.git)} : {})}
}

export type Transfer = {id:string,time:string,author:string,entry:ReturnType<typeof handoffInput>,
  context:ReturnType<typeof parseContext>}

export function heads(rows:Transfer[]) {
  const tips = new Set(rows.map(r=>r.id))
  const ids = new Set(tips)
  for (const row of rows) {
    for (const parent of row.entry.parents) {
      requireData(ids.has(parent) && parent!==row.id,'Потеряна предыдущая передача ' + parent)
      tips.delete(parent)
    }
  }
  // IDs hash the complete record including its parents. A cycle cannot be
  // constructed by reordering records or by editing timestamps.
  requireData(!rows.length || tips.size,'Нет доступной вершины истории')
  return [...tips].sort()
}

export function continuation(rows:Transfer[], files:Manifest, git:GitState|undefined,
    data:{snapshot:string,review:string,attempts:{runId:string}[]}) {
  const ids = heads(rows)
  const versions = rows.filter(r=>ids.includes(r.id)).map(({id,entry,author,time,context})=>({
    id,author,time,...entry,runs:context.runs,git:context.git,
    since:changes(context.files,files),gitChanged:digest(context.git ?? null)!==digest(git ?? null),
    snapshotChanged:entry.snapshot!==data.snapshot,reviewChanged:context.review!==data.review,
    missingRuns:context.runs.filter(id=>!data.attempts.some(a=>a.runId===id))
  }))
  const last = versions.length===1 ? versions[0] : undefined
  const status = !versions.length ? 'missing' : !last ? 'conflict' :
    last.snapshotChanged || last.reviewChanged || last.missingRuns.length ? 'changed' :
    last.gitChanged ? 'git_changed' : 'current'
  return {status,heads:ids,versions,next:last?.next}
}
