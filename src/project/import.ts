import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { digest, identifier, list, nonempty, object, parseWork, relativePath, requireData, unique, type Work } from '../core/model.js'
import { requirements } from '../core/spec.js'
import { plainPath, project, publish, task, workIds, type Location } from './files.js'

export function importSpec(loc:Location,input:unknown,apply?:string) {
  const projectId = project(loc)
  const spec = object(input,['schemaVersion','format','source','paths','select'],'Импорт')
  const path = relativePath(spec.source)
  requireData(!/^\.devskills(\/|$)/i.test(path) && /\.md$/i.test(path),'Ожидается документ проекта')
  const format = nonempty(spec.format,'format')
  const source = join(loc.root,path)
  plainPath(source)
  const doc = existsSync(source) ? new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(source)) : ''
  const entries = requirements(doc,format)
  const selection = list(spec.select,'select').map(v=>{
    const row = object(v,['key','id','procedure'],'Требование')
    return {key:nonempty(row.key,'key'),id:identifier(row.id),procedure:nonempty(row.procedure,'procedure')}
  })
  unique(selection.map(r=>r.id))
  unique(selection.map(r=>r.key))
  const dir = join(loc.state,'work')
  plainPath(dir)
  const started = workIds(loc)
  const current = new Map<string,Work>()
  const issues:{key:string,id:string,code:string,before?:string,after?:string}[] = []
  const changes:Work[] = []
  for (const name of existsSync(dir)?readdirSync(dir):[]) {
    requireData(name.endsWith('.json'),'Неизвестный файл задания')
    const work = task(loc,identifier(name.slice(0,-5)))
    requireData(!current.has(work.id.toUpperCase()),'Конфликт имён работ')
    current.set(work.id.toUpperCase(),work)
    if (work.source?.path!==path || !work.source.imported) continue
    const {key,format:original} = work.source.imported
    const selected = selection.find(s=>s.key===key)
    if (format!==original || (selected && selected.id!==work.id)) {
      issues.push({key,id:work.id,code:'SELECTION_CHANGED'})
    } else if (!selected && entries.get(key)!==work.criteria[0].expected) {
      issues.push({key,id:work.id,code:entries.has(key)?'CONFLICT':'REMOVED',
        before:work.criteria[0].expected,after:entries.get(key)})
    }
  }
  for (const {key,id,procedure} of selection) {
    const old = current.get(id.toUpperCase())
    const expected = entries.get(key)
    if (!expected) {
      issues.push({key,id,code:old?'REMOVED':'MISSING'})
      continue
    }
    if (/\[NEEDS CLARIFICATION\b/i.test(expected)) {
      issues.push({key,id,code:'OPEN_QUESTION'})
      continue
    }
    const work = parseWork({schemaVersion:1,id,goal:key,paths:spec.paths,source:{path,imported:{format,key}},
      criteria:[{id:'AC-1',expected,checks:[{type:'manual',procedure}]}]})
    requireData(loc.external || work.paths.every(p=>!/^\.devskills(\/|$)/i.test(p)),'Неверный путь работы')
    if (old) {
      if (digest(old)!==digest(work)) issues.push({id,key,code:'CONFLICT',before:old.criteria[0].expected,after:expected})
    } else if (started.includes(id)) issues.push({id,key,code:'LOST_WORK'})
    else changes.push(work)
  }
  const planId = digest([loc,projectId,spec,doc,changes,issues])
  if (apply!==undefined) {
    requireData(planId===apply && !issues.length,'Устаревший план или конфликт импорта')
    for (const work of changes) publish(loc,join(dir,work.id+'.json'),work)
  }
  return {changes,issues,...(apply===undefined && !issues.length ? {planId} : {})}
}
