import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { version } from '../core/check.js'
import { digest, hashField, identifier, list, nonempty, object, requireData } from '../core/model.js'
import { location, plainPath, project, publish, readJson, task, type Location } from './files.js'

const levels = ['critical','high','medium','low']
const fields = ['title','severity','observed','impact','reproduction','expected']
const optional = ['work','task','workaround']

function observation(row:Record<string,unknown>) {
  const title = nonempty(row.title,'title').trim()
  requireData(title.length<=160 && !/[\x00-\x1f\x7f]/.test(title),'Заголовок должен занимать одну строку до 160 символов')
  const severity = nonempty(row.severity,'severity')
  requireData(levels.includes(severity),'Допустимые уровни — '+levels.join(', '))
  requireData(!('task' in row) || 'work' in row,'Укажите work для задачи')
  return {title,severity,observed:nonempty(row.observed,'observed').trim(),
    impact:nonempty(row.impact,'impact').trim(),reproduction:nonempty(row.reproduction,'reproduction').trim(),
    expected:nonempty(row.expected,'expected').trim(),
    ...('workaround' in row ? {workaround:nonempty(row.workaround,'workaround').trim()} : {}),
    ...('work' in row ? {work:identifier(row.work)} : {}),
    ...('task' in row ? {task:identifier(row.task)} : {})}
}

// Identity excludes time so retries and copies of one observation count once.
function readEntry(path:string,projectId:string,id:string) {
  const row = object(readJson(path),['schemaVersion','projectId','id','version','time',...fields],'Отзыв',optional)
  const time = nonempty(row.time,'time')
  requireData(Number.isFinite(Date.parse(time)),'Некорректная дата отзыва')
  const payload = {projectId,version:nonempty(row.version,'version'),...observation(row)}
  requireData(row.projectId===projectId && row.id===id && digest(payload)===id,'Чужой или изменённый отзыв '+id)
  return {id,time,...payload}
}

export function addFeedback(loc:Location,value:unknown) {
  const projectId = project(loc)
  const entry = observation(object(value,fields,'Отзыв',optional))
  if (entry.work) {
    const work = task(loc,entry.work)
    requireData(!entry.task || (work.tasks ?? [work]).some(t=>t.id===entry.task),'Неизвестная задача отзыва')
  }
  const payload = {projectId,version,...entry}
  const id = digest(payload)
  const path = join(loc.state,'feedback',id+'.json')
  try {
    publish(loc,path,{schemaVersion:1,id,time:new Date().toISOString(),...payload})
    return {projectId,id,duplicate:false}
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code!=='EEXIST') throw e
    readEntry(path,projectId,id)
    return {projectId,id,duplicate:true}
  }
}

export function feedbackSources(value:unknown) {
  return list(value,'проекты').map(item=>{
    const row = object(item,['root'],'Проект',['state'])
    return location(nonempty(row.root,'root'),'state' in row ? nonempty(row.state,'state') : undefined)
  })
}

type Entry = ReturnType<typeof readEntry>
const rank = (e:Entry)=>levels.indexOf(e.severity)

export function collectFeedback(sources:Location[],brief=false) {
  const projects = new Map<string,Set<string>>()
  const entries = new Map<string,Entry>()
  for (const loc of sources) {
    const projectId = project(loc)
    const roots = projects.get(projectId) ?? new Set<string>()
    roots.add(loc.root)
    projects.set(projectId,roots)
    const dir = join(loc.state,'feedback')
    plainPath(dir)
    if (!lstatSync(dir,{throwIfNoEntry:false})) continue
    for (const file of readdirSync(dir).sort()) {
      requireData(file.endsWith('.json'),'Неизвестный файл отзыва '+file)
      const id = hashField(file.slice(0,-5))
      const entry = readEntry(join(dir,file),projectId,id)
      const prior = entries.get(id)
      if (!prior || entry.time<prior.time) entries.set(id,entry)
    }
  }
  // Titles suggest a common issue, but never discard distinct evidence.
  const buckets = new Map<string,Entry[]>()
  for (const entry of entries.values()) {
    const key = entry.title.toLowerCase().replace(/\s+/g,' ')
    const bucket = buckets.get(key) ?? []
    bucket.push(entry)
    buckets.set(key,bucket)
  }
  const groups = [...buckets.values()].map(rows=>{
    rows.sort((a,b)=>rank(a)-rank(b) || a.id.localeCompare(b.id))
    const {title,severity} = rows[0]
    return {title,severity,count:rows.length,projects:new Set(rows.map(r=>r.projectId)).size,
      ...(!brief ? {entries:rows} : {})}
  }).sort((a,b)=>levels.indexOf(a.severity)-levels.indexOf(b.severity) ||
    b.projects-a.projects || b.count-a.count || a.title.localeCompare(b.title))
  return {projects:[...projects.keys()].sort().map(projectId=>({
    projectId,roots:[...projects.get(projectId)!].sort()
  })),total:entries.size,groups}
}
