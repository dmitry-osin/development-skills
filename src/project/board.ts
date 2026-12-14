import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { closure, digest, Failure, hashField, identifier, list, nonempty, object, requireData, unique } from '../core/model.js'
import { inspect, plainPath, project, publish, readJson, task, workIds, type Location } from './files.js'

type Card = {id:string,title:string,status:string,archived:boolean,dependencies:string[],labels:string[]}

function card(value:unknown):Card {
  const c = value as Card
  requireData(c && typeof c.archived==='boolean','Некорректная карточка Backlog.md')
  return {id:identifier(c.id),title:nonempty(c.title,'title'),status:nonempty(c.status,'status'),archived:c.archived,
    dependencies:unique(list(c.dependencies,'dependencies',true).map(identifier)).sort(),
    labels:list(c.labels,'labels',true).map(label=>nonempty(label,'label'))}
}

function adapter(root:string,cli:string) {
  plainPath(cli)
  const part = relative(root,cli)
  requireData(isAbsolute(cli) && (part.startsWith('..'+sep) || isAbsolute(part)),
    'Укажите абсолютный путь к установленному CLI вне проверяемого проекта')
  const folder = join(root,'backlog')
  plainPath(folder)
  for (const sub of ['tasks','archive/tasks']) {
    const dir = join(folder,sub)
    plainPath(dir)
    if (existsSync(dir)) for (const name of readdirSync(dir)) plainPath(join(dir,name))
  }
  const config = join(folder,'config.yml')
  plainPath(config)
  requireData(existsSync(config) && !existsSync(join(root,'backlog.config.yml')) &&
    !existsSync(join(root,'.backlog')),'Нужна однозначная доска backlog/config.yml')
  function run(...args:string[]) {
    const cmd = spawnSync(process.execPath,[cli,...args],{cwd:root,windowsHide:true,timeout:30000,
      env:{SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP},
      encoding:'utf8',maxBuffer:16*1024*1024})
    if (cmd.status!==0) throw new Failure(3,'BOARD_UNAVAILABLE','Backlog.md — '+(cmd.error?.message ||
      cmd.stderr?.slice(0,300) || 'нет ответа CLI'))
    return cmd.stdout.trim()
  }
  function json(kind:string,...args:string[]) {
    let row
    try { row = JSON.parse(run('task',...args,'--json')) }
    catch (e) {
      if (e instanceof Failure) throw e
      throw new Failure(3,'BOARD_FORMAT','Недопустимый ответ CLI')
    }
    requireData(row?.schemaVersion===1 && row.kind===kind,'Неизвестный формат Backlog.md')
    return row
  }
  const version = run('--version')
  requireData(version==='1.57.4','Проверена только Backlog.md 1.57.4')
  for (const [key,value] of Object.entries({autoCommit:false,remoteOperations:false,checkActiveBranches:false,filesystemOnly:true}))
    requireData(run('config','get',key)===String(value),'Для локального адаптера требуется '+key+'='+value)
  const statuses = run('config','get','statuses').split(',').map(s=>s.trim())
  const configHash = ()=>digest(readFileSync(config))
  function read() {
    const active = list(json('task-list','list').tasks,'tasks',true).map(card)
    const archive = join(folder,'archive','tasks')
    plainPath(archive)
    const archived:Card[] = []
    for (const name of existsSync(archive)?readdirSync(archive).sort():[]) {
      if (!name.endsWith('.md')) continue
      const id = /^([a-z]+-\d+) - /i.exec(name)?.[1].toUpperCase()
      requireData(id,'Неизвестный ID в архиве '+name)
      const row = card(json('task-view','view',id).task)
      requireData(row.archived && row.id===id,'Неоднозначная архивная карточка '+id)
      archived.push(row)
    }
    const cards = [...active,...archived].sort((a,b)=>a.id.localeCompare(b.id))
    unique(cards.map(c=>c.id))
    return cards
  }
  return {version,run,read,statuses,configHash}
}

// The board projects an existing local graph. External statuses never feed acceptance.
export function board(loc:Location,id:string,cli:string,input:unknown,apply?:string) {
  requireData(!loc.external,'Внешний режим не изменяет исходный проект. Используйте локальную копию доски')
  const projectId = project(loc)
  const work = task(loc,id)
  if (workIds(loc).includes(id)) {
    const current = inspect(loc,id)
    requireData(!current.issues.some(r=>['SCOPE_CHANGED','SOURCE_CHANGED'].includes(r.code)),
      'Исходные условия изменились')
  }
  const tasks = work.tasks ?? [{id,dependsOn:[]}]
  const mapping = object(input,['schemaVersion','items'],'Сопоставление')
  const items = list(mapping.items,'items').map(v=>{
    const row = object(v,['task','title','status'],'Карточка')
    const title = nonempty(row.title,'title')
    requireData(!/^\s*-|[\r\n]/.test(title),'Некорректный заголовок')
    return {task:identifier(row.task),title,status:nonempty(row.status,'status')}
  })
  unique(items.map(i=>i.task))
  requireData(items.length===tasks.length && tasks.every(t=>items.some(i=>i.task===t.id)),
    'Сопоставьте каждую задачу ровно один раз')
  const api = adapter(loc.root,cli)
  const config = api.configHash()
  const cards = api.read()
  const ordered = [...closure(tasks).keys()].map(key=>{
    const item = items.find(row=>row.task===key)!
    requireData(api.statuses.includes(item.status),'Неизвестный статус '+item.status)
    const label = 'ds-'+digest([projectId,key]).slice(0,24)
    const dependsOn = tasks.find(t=>t.id===key)!.dependsOn ?? []
    return {...item,label,dependsOn}
  })
  function match(rows:Card[]) {
    const ids = new Map<string,string>()
    return ordered.map(item=>{
      const found = rows.filter(c=>c.labels.includes(item.label))
      requireData(found.length<=1,'Дубликат метки '+item.label)
      const current = found[0]
      const binding = join(loc.state,'board',item.label+'.json')
      plainPath(binding)
      const bound = existsSync(binding)
      if (bound) {
        const link = object(readJson(binding),['schemaVersion','card','task'],'Связь с доской')
        requireData(current && current.id===link.card && item.task===link.task,'Потеряна связь '+item.task)
      }
      if (current) {
        requireData(current.title===item.title && ![...ids.values()].includes(current.id),
          'Конфликт сопоставления '+item.task)
        const deps = item.dependsOn.map(d=>ids.get(d)).sort()
        requireData(digest(current.dependencies)===digest(deps),'Не совпадают зависимости '+item.task)
        ids.set(item.task,current.id)
      }
      return {...item,bound,current}
    })
  }
  const before = match(cards)
  const planId = digest([loc,projectId,cli,digest(readFileSync(cli)),api.version,config,work,before,cards])
  if (apply===undefined) return {planId,items:before,version:api.version}
  requireData(planId===apply,'Устаревший план доски')
  const lock = join(loc.state,'board','.applying')
  if (existsSync(lock)) {
    const row = object(readJson(lock),['planId','pid'],'Блокировка доски')
    hashField(row.planId)
    requireData(typeof row.pid==='number' && Number.isSafeInteger(row.pid) && row.pid>0,'Неверный PID')
    let stopped = false
    try { process.kill(row.pid,0) }
    catch (e) { stopped = (e as NodeJS.ErrnoException).code==='ESRCH' }
    if (!stopped) throw new Failure(3,'BOARD_BUSY','Предыдущее применение ещё выполняется')
    unlinkSync(lock)
  }
  publish(loc,lock,{planId,pid:process.pid})
  try {
    let rows = api.read()
    requireData(digest(rows)===digest(cards),'Доска изменилась')
    const ids = new Map<string,string>()
    for (const item of before) {
      if (!item.current) {
        requireData(config===api.configHash(),'Конфигурация доски изменилась')
        const deps = item.dependsOn.map(d=>ids.get(d)!)
        api.run('task','create',item.title,'--status',item.status,'--labels',item.label,
          ...deps.flatMap(d=>['--depends-on',d]),'--plain')
        rows = api.read()
      }
      const current = match(rows).find(c=>c.task===item.task)!.current
      requireData(current,'Карточка не появилась после создания')
      ids.set(item.task,current.id)
      if (!item.bound) publish(loc,join(loc.state,'board',item.label+'.json'),
        {schemaVersion:1,task:item.task,card:current.id})
    }
    return {items:match(rows),version:api.version}
  } finally { unlinkSync(lock) }
}
