import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, unlinkSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { continuation, handoffInput, heads, parseContext, progressAt, type Transfer } from '../core/handoff.js'
import { requirements } from '../core/spec.js'
import { gitState } from './git.js'
import { JournalIndex, slot } from './journal.js'
import { projectStats } from './statistics.js'
import { checkNames, taskDefinition } from './selection.js'
import { parseAttempt } from '../core/attempt.js'
import { manualBefore, manualKey, type Failures } from '../core/evidence.js'
import { evaluate, summarize, version, type Programs } from '../core/check.js'
import { skillState } from './skills.js'
import { plainPath, readJson } from './json.js'
export { plainPath, readJson }
import { groupFor, partition, protectedInput } from '../core/parallel.js'
import { digest, excludedDirs, Failure, failureOf, hashField, identifier, nonempty, object, parseBaseline, parseEntry,
  parseWork, parseProfiles, validateLinks, reason, type Profile, type Work, unique, relativePath, requireData, type Baseline, type Manifest } from '../core/model.js'

function inside(parent: string, child: string) {
  const part = relative(parent, child)
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

export function create(path: string, data: unknown) {
  plainPath(path)
  mkdirSync(dirname(path), {recursive: true})
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n', {flag: 'wx', mode: 0o600})
}

export function location(rootArg: string, stateArg?: string) {
  const root = realpathSync.native(resolve(nonempty(rootArg, '--root')))
  requireData(lstatSync(root).isDirectory(), 'Корень должен быть каталогом')
  const state = stateArg === undefined ? join(root, '.devskills') : resolve(nonempty(stateArg, '--state'))
  plainPath(state,stateArg===undefined ? '' : '. Для --state укажите физический путь без ссылок в родительских каталогах')
  requireData(!stateArg || (!inside(root, state) && !inside(state, root)),
    'Внешний каталог состояния и проект не должны пересекаться')
  return {root, state, external: stateArg !== undefined}
}

export type Location = ReturnType<typeof location>

export function config(loc: Location) {
  const path = join(loc.state, 'project.json')
  let input:unknown
  try { input=readJson(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error
    throw new Failure(2,'ENOENT','Нет конфигурации '+path+
      '. Проверьте --root проекта и --state внешнего каталога с project.json. Для feedback collect используйте --input FILE с массивом объектов root и state.',path)
  }
  const config = object(input,
    ['schemaVersion', 'projectId', 'root'], 'Конфигурация',['profiles','excludeDirs'])
  requireData(config.root === (loc.external ? loc.root : '.'), 'Состояние принадлежит другому корню')
  return {projectId:identifier(config.projectId),excludeDirs:excludedDirs(config.excludeDirs),
    profiles:config.profiles === undefined ? [] : parseProfiles(config.profiles)}
}

export function project(loc: Location) {
  return config(loc).projectId
}

export function init(loc: Location, apply?: string): Location & {changes:string[],projectId?:string,planId?:string} {
  const path = join(loc.state, 'project.json')
  plainPath(path)
  if (existsSync(path)) return { ...loc, projectId: project(loc), changes: [] }
  if (existsSync(loc.state)) {
    requireData(lstatSync(loc.state).isDirectory() && !readdirSync(loc.state).length,
      'Каталог состояния занят. Выберите пустой --state вне проекта')
  }
  const planId = digest(['init', loc.root, loc.state, 1])
  if (apply === undefined) return {...loc, changes: [path], planId}
  requireData(apply === planId, 'Устаревший план подключения')
  const projectId = randomUUID()
  create(path, {schemaVersion: 1, projectId, root: loc.external ? loc.root : '.'})
  return {...loc, changes: [path], projectId}
}

export function manifest(loc: Location, excludeDirs:string[] = []) {
  const skip = new Set(excludeDirs)
  const files: Manifest = []
  function scan(dir: string, prefix: string) {
    for (const name of readdirSync(dir).sort()) {
      if (name === '.git' || (!prefix && !loc.external && name === '.devskills')) continue
      const path = join(dir, name)
      const key = relativePath(prefix + name)
      const stat = lstatSync(path)
      if (skip.has(key)) {
        requireData(stat.isDirectory(),'Исключать можно только обычные каталоги: '+key)
        continue
      }
      if (stat.isDirectory()) scan(path, key + '/')
      else {
        requireData(stat.isFile(), 'Недопустимый тип файла или ссылка: ' + key)
        files.push([key, createHash('sha256').update(readFileSync(path)).digest('hex')])
      }
    }
  }
  scan(loc.root, '')
  return files
}

function programs(loc: Location, profiles: Profile[]) {
  const result: Programs = {}
  for (const p of profiles) {
    const dir = join(loc.root,p.cwd)
    plainPath(dir)
    requireData(lstatSync(dir).isDirectory(),'Нет каталога команды')
    for (const c of p.checks ?? []) {
      const program = c.program === 'node' ? process.execPath :
        isAbsolute(c.program) ? c.program : join(dir,relativePath(c.program))
      plainPath(program)
      const binary = lstatSync(program,{throwIfNoEntry:false})?.isFile()
        ? createHash('sha256').update(readFileSync(program)).digest('hex') : null
      result[p.id + '/' + c.id] = {program:c.program,binary,args:c.args,timeoutSeconds:c.timeoutSeconds,cwd:p.cwd,
        ...(c.format ? {format:c.format} : {})}
    }
  }
  return result
}

export function readDocument(path:string) {
  const bytes=readFileSync(path)
  try {return new TextDecoder('utf-8',{fatal:true}).decode(bytes)}
  catch {throw new Failure(2,'INVALID_DATA','Документ должен быть в UTF-8: '+path,path)}
}

function sectionHash(loc: Location, work: Work, documents?:Map<string,string>) {
  const source = work.source
  if (!source || (!source.imported && !source.section)) return
  let text=documents?.get(source.path)
  if (text===undefined) {
    text=readDocument(join(loc.root,source.path))
    documents?.set(source.path,text)
  }
  if (source.imported) {
    const {format,key} = source.imported
    const expected = requirements(text,format).get(key)
    requireData(expected && work.criteria[0].expected===expected,'Изменилось требование '+key)
    return digest([key,expected])
  }
  requireData(/\.(md|markdown)$/i.test(source.path),'Раздел ожидается в Markdown')
  const lines = text.split(/\r?\n/)
  let fence = ''
  let start = -1
  let level = 0
  let end = lines.length
  for (const [i,line] of lines.entries()) {
    if (fence) {
      if (line.trim().startsWith(fence) && !line.trim().split(fence[0]).join('')) fence = ''
      continue
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (opening) { fence = opening[1]; continue }
    const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(line)
    if (!heading) continue
    const n = heading[1].length
    if (level && n <= level && end === lines.length) end = i
    if (heading[2]?.replace(/\s+#+\s*$/,'').trim() === source.section) {
      requireData(start === -1,'Неоднозначный заголовок ' + source.section)
      start = i
      level = n
    }
  }
  requireData(start !== -1,'Не найден заголовок ' + source.section)
  return digest(lines.slice(start,end).join('\n').trimEnd())
}

// Use the very same overlap test for recommendations and for the start gate.
function overlapsInput(loc:Location, profiles:Profile[], work?:Work) {
  const required = [...(work?.paths ?? []), ...(work?.source?[work.source.path]:[]),
    ...(work?.fileMap ?? []).flatMap(f=>[f.path,...f.dependsOn]),
    ...(work?.criteria ?? []).flatMap(c=>c.checks.flatMap(ch=>ch.artifact ? [ch.artifact] : [])),
    ...profiles.flatMap(p=>[...p.inputs,...(p.guards ?? [])])]
    .map(path=>resolve(loc.root,path).toLowerCase())
  const commands = profiles.flatMap(p=>[resolve(loc.root,p.cwd),
    ...(p.checks ?? []).flatMap(c=>[c.program,...c.args].map(a=>resolve(loc.root,p.cwd,a)))])
    .map(path=>path.toLowerCase())
  return (dir:string)=>{
    const path = resolve(loc.root,dir).toLowerCase()
    return required.some(p=>inside(path,p) || inside(p,path)) || commands.some(p=>inside(path,p))
  }
}

export function protectedDirectories(loc:Location, settings:ReturnType<typeof config>, dirs:string[]) {
  const protectedDirs=new Set(dirs.filter(overlapsInput(loc,settings.profiles)))
  const check=(work:Work,profiles:Profile[])=>{
    for (const dir of dirs.filter(overlapsInput(loc,profiles,work))) protectedDirs.add(dir)
  }
  for (const {id,started} of inventory(loc,(_id,_path,error)=>{throw error})) {
    check(task(loc,id),[])
    if (started) {
      const base=parseBaseline(readJson(basePath(loc,id)))
      requireData(base.projectId===settings.projectId && base.work.id===id,'Чужая исходная версия')
      check(base.work,base.profiles ?? [])
    }
  }
  return protectedDirs
}

function inputs(loc:Location, work: Work, profiles: Profile[], files: Manifest, excludeDirs:string[] = []) {
  if (excludeDirs.length) {
    const overlaps=overlapsInput(loc,profiles,work)
    for (const dir of excludeDirs)
      requireData(!overlaps(dir),'Исключение перекрывает путь работы или проверки: '+dir)
  }
  validateLinks(work,profiles)
  for (const p of profiles) {
    for (const path of p.inputs)
      requireData(files.some(([f]) => f === path || f.startsWith(path + '/')),'Нет входа ' + path)
  }
  if (work.source)
    requireData(files.some(([f]) => f === work.source?.path),'Нет документа требования')
}

function validateMap(work:Work,files:Manifest) {
  if (!work.fileMap) return
  const existing = new Map(files)
  for (const file of work.fileMap) {
    requireData(existing.has(file.path)===(file.kind==='existing'),'Неверный исходный статус ' + file.path)
    for (const dep of file.dependsOn)
      requireData(existing.has(dep) || work.fileMap.some(f=>f.path===dep),'Неизвестная зависимость ' + dep)
  }
}

function atPath<T>(path:string,read:()=>T) {
  try {return read()} catch (error) {
    const failure=failureOf(error)
    failure.path ??= path
    throw failure
  }
}

export function task(loc: Location, id: string) {
  const path=join(loc.state,'work',identifier(id)+'.json')
  const work = atPath(path,()=>parseWork(readJson(path)))
  requireData(work.id === id, 'ID задания отличается от имени файла')
  requireData(loc.external || work.paths.every(p => !/^\.devskills(\/|$)/i.test(p)),
    'Нельзя проверять служебные записи как результат задания')
  return work
}

function basePath(loc: Location, id: string) {
  return join(loc.state, 'baselines', identifier(id) + '.json')
}

export function start(loc: Location, id: string) {
  const {projectId,profiles,excludeDirs} = config(loc)
  const work = task(loc, id)
  const file = basePath(loc, id)
  plainPath(file)
  if (existsSync(file)) throw new Failure(3, 'ALREADY_STARTED', 'Исходная версия уже зафиксирована')
  const check=checkNames(loc.state)
  check(id)
  for (const task of work.tasks ?? []) check(task.id)
  const files = manifest(loc,excludeDirs)
  inputs(loc,work,profiles,files,excludeDirs)
  validateMap(work,files)
  const sourceHash = sectionHash(loc,work)
  const git = gitState(loc)
  programs(loc,profiles)
  // The owner pins this digest before edits. Serialize in the same field
  // order as later reads, including optional exclusions.
  const base = parseBaseline({schemaVersion: 1, projectId, work, ...(profiles.length ? {profiles} : {}), files,
    ...(excludeDirs.length ? {excludeDirs} : {}),
    ...(sourceHash ? {sourceHash} : {}), ...(git ? {git} : {})})
  create(file, base)
  return {projectId, baseline: digest(base), work,git,sourceHash}
}

function records(loc: Location, base: Baseline) {
  const dir = join(loc.state, 'records', base.work.id)
  plainPath(dir)
  const transfers:Transfer[] = []
  const journal = new JournalIndex()
  const failures:Failures=new Map()
  const entries = []
  const history = []
  if (existsSync(dir)) for (const file of readdirSync(dir).sort()) {
    const row = object(readJson(join(dir, file)),
      ['schemaVersion','id','projectId','workId','time','entry'], 'Протокол',['author','snapshot','context'])
    requireData(file === identifier(row.id) + '.json' && row.projectId === base.projectId &&
      row.workId === base.work.id, 'Несовпадение ID протокола')
    requireData(Number.isFinite(Date.parse(nonempty(row.time, 'time'))), 'Некорректная дата')
    const id = identifier(row.id)
    const time = nonempty(row.time,'time')
    const author = row.author===undefined ? 'unknown' : nonempty(row.author,'author')
    const snapshot = row.snapshot===undefined ? undefined : hashField(row.snapshot)
    if ((row.entry as {kind?:unknown} | null)?.kind==='handoff') {
      const entry = handoffInput(row.entry,base.work)
      const context = parseContext(row.context)
      const payload = {projectId:base.projectId,workId:base.work.id,time,author,snapshot,entry,context}
      requireData(snapshot===entry.snapshot && digest(payload)===id,'Изменена передача ' + id)
      transfers.push({id,time,author,entry,context})
      history.push({id,time,author,snapshot,entry,runs:context.runs})
    } else {
      requireData(!('context' in row),'Неожиданный контекст')
      const entry = parseEntry(row.entry,base.work)
      if (entry.kind==='manual' && entry.observation.status==='failed') failures.set(id,entry)
      if (journal.include(entry,author,id)) entries.push(entry)
      history.push({id,time,author,snapshot,entry})
    }
  }
  history.sort((a,b)=>a.time.localeCompare(b.time) || a.id.localeCompare(b.id))
  return {entries,history,transfers,journal,failures}
}

export function readHistory(dir: string, work: Work, repeat = false, running = false) {
  plainPath(dir)
  if (!existsSync(dir)) return []
  const rows = readdirSync(dir).filter(n => !running || n !== ".running").sort().map((name,i) => {
    if (name !== sequence(i+1))
      throw new Failure(3,'RUN_CONFLICT','Незавершённая попытка или нарушен порядок запусков')
    const a = parseAttempt(readJson(join(dir,name)),work)
    requireData(a.mode === (repeat ? 'repeat' : 'local'),'Неверный источник попытки')
    return a
  })
  unique(rows.map(a => a.runId))
  return rows
}

export function sequence(index: number) {
  return String(index).padStart(6,'0') + '.json'
}

function members(loc:Location,ids:string[]) {
  const {projectId,profiles,excludeDirs}=config(loc)
  return unique(ids.map(identifier)).sort().map(id=>{
    const b=parseBaseline(readJson(basePath(loc,id)))
    requireData(b.work.id===id && b.projectId===projectId &&
      digest(b.work)===digest(task(loc,id)) && digest(b.profiles ?? [])===digest(profiles) &&
      digest(b.excludeDirs ?? [])===digest(excludeDirs),'Изменены условия параллельной работы '+id)
    return b
  })
}

function activeGroup(loc:Location,base:Baseline,files:Manifest) {
  const path=join(loc.state,'parallel.json')
  plainPath(path)
  if (!existsSync(path)) return
  const row=object(readJson(path),['schemaVersion','projectId','members'],'Параллельные работы')
  requireData(row.projectId===base.projectId && Array.isArray(row.members),'Чужая группа работ')
  const ids=row.members.map(m=>identifier(object(m,['work','baseline'],'Участник').work))
  if (!ids.includes(base.work.id)) return
  const bases=members(loc,ids)
  const group=groupFor(bases)
  requireData(digest(group)===digest(row) && bases.some(b=>digest(b)===digest(base)),
    'Изменён состав параллельных работ или исходные версии')
  return partition(loc.root,base,bases,files,digest(group))
}

function installedSkills(loc:Location,base:Baseline,files:Manifest,kit=skillState(loc,base.projectId)) {
  const issues=kit.resources.filter(r=>r.status!=='current' || r.version!==version).map(r=>
    reason('SKILL_MISMATCH',r.path,r.status==='current' ? 'Обновите версию в реестре через update' :
      'Состояние навыка — '+r.status+'. См. doctor и update'))
  const managed:string[]=[]
  if (kit.status==='current') {
    const original=new Map(base.files)
    const actual=new Map(files)
    const protectedPath=protectedInput(loc.root,base)
    for (const {path,desired} of kit.resources) {
      if (original.has(path) && actual.get(path)===desired &&
          original.get(path)!==desired && !protectedPath(path)) managed.push(path)
    }
  }
  return {issues,managed}
}

export function parallel(loc:Location,ids:string[],clear:boolean,apply?:string) {
  const path=join(loc.state,'parallel.json')
  plainPath(path)
  const saved=existsSync(path) ? readJson(path) : undefined
  requireData(clear ? !ids.length && saved!==undefined : ids.length>=2,
    'Укажите две или более начатые работы либо --clear для существующей группы')
  const files=manifest(loc,config(loc).excludeDirs)
  const bases=clear ? [] : members(loc,ids)
  const group=clear ? undefined : groupFor(bases)
  requireData(clear || saved===undefined || digest(saved)===digest(group),
    'Уже есть другая группа. Для отключения просмотрите parallel --clear')
  const works=bases.map(b=>{
    const part=partition(loc.root,b,bases,files,digest(group))
    const {managed,issues}=installedSkills(loc,b,files)
    return {work:b.work.id,paths:b.work.paths,foreign:part.foreign,issues,
      skillChanges:part.diff.filter(d=>managed.includes(d.path)),
      unexpected:part.diff.filter(d=>!managed.includes(d.path) && !b.work.paths.some(p=>d.path===p || d.path.startsWith(p+'/')))}
  })
  const planId=digest([loc,saved,group,files,works])
  const result={path,group:group ? digest(group) : null,works,previous:saved,planId}
  if (apply===undefined) return result
  requireData(apply===planId,'Устаревший план параллельной работы')
  if (clear) unlinkSync(path)
  else if (saved===undefined) publish(loc,path,group)
  return result
}

// One read operation, never shared across invocations or owner audit passes.
export function projectRead(loc:Location) {
  const settings=config(loc)
  let tree:Manifest|undefined, commands:Programs|undefined
  let kit:ReturnType<typeof skillState>|undefined
  return {settings,documents:new Map<string,string>(),
    files:()=>tree ??= manifest(loc,settings.excludeDirs),
    skills:()=>kit ??= skillState(loc,settings.projectId),
    programs:()=>commands ??= programs(loc,settings.profiles)}
}

// Only an addressed status request can project the stored journal from this failure.
// All other callers, including related work and owner checks, still fail closed.
export class ExclusionsChanged extends Failure {
  constructor(readonly base:Baseline,readonly current:string[],path:string) {
    super(2,'INVALID_DATA','Изменились исключения project.json относительно исходной версии',path)
  }
}

export function storedHistory(loc:Location,error:ExclusionsChanged,brief=false) {
  const {base,current}=error
  const {projectId,work,files,excludeDirs=[]}=base
  inputs(loc,work,base.profiles ?? [],files,excludeDirs)
  validateMap(work,files)
  requireData(!files.some(([path])=>excludeDirs.some(dir=>path===dir || path.startsWith(dir+'/'))),
    'В базе есть исключённые пути')
  const {history,transfers,failures,journal}=records(loc,base)
  journal.requireConsistent()
  for (const {entry,id,snapshot} of history) {
    if ('snapshot' in entry && snapshot!==undefined)
      requireData(snapshot===entry.snapshot,'Снимок записи не совпадает с содержимым')
    if (entry.kind==='manual') {
      manualBefore(entry,failures)
      // Old UUIDs carry no checksum. For content-addressed observations check the stored ID.
      if (/^[0-9a-f]{64}$/i.test(id))
        requireData(id===digest([projectId,work.id,entry]),'Изменено ручное наблюдение '+id)
    }
  }
  const attempts=readHistory(join(loc.state,'runs',work.id),work)
  const tips=heads(transfers)
  const tip=tips.length===1 ? transfers.find(t=>t.id===tips[0]) : undefined
  return {historyOnly:true,projectId,id:work.id,goal:work.goal,baseline:digest(base),revision:digest(work),
    excludeDirs,currentExcludeDirs:current,recordCount:history.length,runCount:attempts.length,
    heads:tips,next:tip?.entry.next,latestRecord:history.at(-1)?.time,
    ...(!brief?{history,attempts}:{})}
}

export function inspect(loc: Location, id: string, focus?: string|Map<string,string[]>, running = false, view=projectRead(loc)) {
  const {projectId,profiles,excludeDirs} = view.settings
  const path=basePath(loc,id)
  const base = atPath(path,()=>parseBaseline(readJson(path)))
  requireData(base.projectId === projectId && base.work.id === id, 'Чужая исходная версия')
  const work = task(loc, id)
  if (digest(base.excludeDirs ?? [])!==digest(excludeDirs))
    throw new ExclusionsChanged(base,excludeDirs,path)
  const files = view.files()
  inputs(loc,base.work,base.profiles ?? [],base.files,excludeDirs)
  validateMap(base.work,base.files)
  inputs(loc,work,profiles,files,excludeDirs)
  let sourceHash: string | undefined
  try { sourceHash = sectionHash(loc,work,view.documents) }
  catch (e) {
    if (!(e instanceof Failure) || !work.source ||
        new Map(files).get(work.source.path) === new Map(base.files).get(work.source.path)) throw e
    // Keep the diff and show SOURCE_CHANGED for a missing or ambiguous heading.
  }
  const runs=join(loc.state,'runs',id)
  const attempts = atPath(runs,()=>readHistory(runs,base.work,false,running))
  const {entries,history,transfers,journal,failures} = atPath(join(loc.state,'records',id),()=>records(loc,base))
  const part=activeGroup(loc,base,files)
  const {managed,issues}=installedSkills(loc,base,files,view.skills())
  const result = evaluate(base,work,files,entries,failures,profiles,view.programs(),attempts,focus,sourceHash,part,managed)
  result.issues.push(...issues,...journal.conflicts)
  const tips = heads(transfers)
  if (tips.length>1) result.issues.push(reason('HANDOFF_CONFLICT',id,'Продолжения требуют сверки'))
  return {...result,plan:base.work,base,files,runFiles:part?.files ?? files,entries,history,transfers,tips,journal,failures}
}

type Unavailable = (id:string,path:string,error:unknown)=>void

// A direct lookup only needs the selected name. Dependency checks and
// audits still request the complete, strict inventory through workIds().
function inventory(loc:Location,unavailable?:Unavailable,selected?:string) {
  const found=new Map<string,{id:string,started:boolean,path:string}>()
  const ambiguous=new Set<string>()
  const dirs=['baselines','records','runs']
  if (unavailable) dirs.push('work')
  for (const sub of dirs) {
    const dir = join(loc.state,sub)
    plainPath(dir)
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir).sort()) {
      const file=sub==='work' || sub==='baselines'
      if (selected && name.toUpperCase()!==(selected+(file?'.json':'')).toUpperCase()) continue
      const path=join(dir,name)
      let id:string
      try {
        requireData(!file || name.endsWith('.json'),'Ожидался файл задания или базы JSON')
        id=identifier(file ? name.slice(0,-5) : name)
      } catch (error) {
        if (!unavailable) throw error
        unavailable(name,path,error)
        continue
      }
      const key=id.toUpperCase()
      const prior=found.get(key)
      if (prior && prior.id!==id) {
        const error=new Failure(3,'CASE_CONFLICT','Конфликт регистра с '+prior.path)
        if (!unavailable) throw error
        unavailable(id,path,error)
        ambiguous.add(key)
      } else if (!prior) found.set(key,{id,started:sub!=='work',path})
    }
  }
  for (const key of ambiguous) found.delete(key)
  return [...found.values()].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)
}

export function workIds(loc: Location) {
  return inventory(loc).map(row=>row.id)
}

// A shared task keeps the same dependencies in every requirement. Check the
// approved definitions, even when the working file now omits the shared task.
export function relatedScopes(loc: Location, id: string, data: ReturnType<typeof inspect>['data'], bases?: Map<string,Baseline>) {
  const links: {id:string,tasks:string[]}[] = []
  if (!data.tasks) return links
  for (const other of bases?.keys() ?? workIds(loc)) {
    if (other === id) continue
    const path=basePath(loc,other)
    const base = bases?.get(other) ?? atPath(path,()=>parseBaseline(readJson(path)))
    const tasks = []
    for (const t of base.work.tasks ?? []) {
      const own = data.tasks.find(v => v.id.toUpperCase() === t.id.toUpperCase())
      if (!own || !data.scope.includes(own.id)) continue
      requireData(taskDefinition(own)===taskDefinition(t),'Несогласованные определения задачи ' + t.id)
      tasks.push(t.id)
    }
    if (tasks.length) links.push({id:other,tasks:tasks.sort()})
  }
  return links
}

export function resolveSelection(loc: Location, id: string, focus?: string) {
  if (focus !== undefined) return {work:id,task:identifier(focus)}
  checkNames(loc.state)(id)
  if (inventory(loc,undefined,id).some(row=>row.id===id)) return {work:id}
  const ids = workIds(loc)
  // For a task shared by several requirements, verify also checks the other links.
  for (const work of ids) {
    const plan = parseBaseline(readJson(basePath(loc,work))).work
    if (plan.tasks?.some(t => t.id === id)) return {work,task:id}
  }
  throw new Failure(2,'UNKNOWN_ID','Нет начатой работы или задачи ' + id)
}

type Outcome=ReturnType<typeof inspect>['data']['outcomes'][number]

// Local keys can recur in other requirements. Overlapping claims can also
// reach the same obligation by several dependency paths.
export function totals(rows:Outcome[]) {
  const groups=new Map<string,Map<string,Outcome>>()
  for (const row of rows) {
    const group=groups.get(row.work) ?? new Map<string,Outcome>()
    group.set(row.key,row)
    groups.set(row.work,group)
  }
  const byWork=[...groups].map(([work,group])=>({work,summary:summarize([...group.values()])}))
  const outcomes=[...groups.values()].flatMap(group=>[...group.values()])
  return {summary:summarize(outcomes),byWork,outcomes}
}

export function verify(loc: Location, id:string, focus?:string, reading=false, view=projectRead(loc), bases?:Map<string,Baseline>) {
  const reviewSummary={total:0,current:0,findings:0}
  function read(work:string,selection?:string|Map<string,string[]>) {
    const row=inspect(loc,work,selection,reading,view)
    for (const review of row.data.reviews) {
      if (!row.paths.has(review.task)) continue
      reviewSummary.total++
      if (review.current) reviewSummary.current++
      reviewSummary.findings+=review.findings.length
    }
    if (reading && existsSync(join(loc.state,'runs',work,'.running')))
      row.issues.push(reason('RUN_CONFLICT',work,'Проверка выполняется или была прервана'))
    return row
  }
  const result=read(id,focus)
  const outcomes=[...result.data.outcomes]
  const blockers=result.data.blockers.map(b=>({...b,work:id}))
  try {
    const related=relatedScopes(loc,id,result.data,bases)
    for (const link of related) {
      const selected=new Map(link.tasks.map(task=>[task,result.paths.get(task)!]))
      const other=read(link.id,selected)
      outcomes.push(...other.data.outcomes)
      blockers.push(...other.data.blockers.map(b=>({...b,work:link.id})))
      for (const issue of other.issues)
        result.issues.push(reason(issue.code,link.id + '/' + issue.ref,issue.message))
    }
    return {...result,data:{...result.data,...totals(outcomes),blockers,related,reviewSummary}}
  } catch (error) {
    const {exit,code,message,path}=failureOf(error)
    throw new Failure(exit,code,'Неполная область связанных требований для '+id+'. '+message,path)
  }
}

// A byte change still invalidates evidence. Explain only exact, reversible
// line-ending conversions relative to one unambiguous handoff.
function checkoutEol(loc:Location,previous:Manifest,files:Manifest) {
  const hashes = new Map(previous)
  const lf:string[] = [], crlf:string[] = []
  for (const [path,hash] of files) {
    const expected = hashes.get(path)
    if (!expected || expected===hash) continue
    const file = join(loc.root,path)
    plainPath(file)
    const bytes = readFileSync(file)
    if (bytes.includes(0) || !bytes.includes(10)) continue
    const text = bytes.toString('latin1')
    const normalized = text.replaceAll('\r\n','\n')
    if (normalized.includes('\r')) continue
    const matches = (value:string)=>createHash('sha256').update(value,'latin1').digest('hex')===expected
    if (matches(normalized)) lf.push(path)
    else if (matches(normalized.replaceAll('\n','\r\n'))) crlf.push(path)
  }
  return lf.length || crlf.length ? {lf,crlf} : undefined
}

export function overview(loc: Location,id:string,focus?:string,git=gitState(loc),view?:ReturnType<typeof projectRead>) {
  const {data,issues,files,base,entries,history,transfers,workReview} = verify(loc,id,focus,true,view)
  const handoff = continuation(transfers,files,git,{...data,review:workReview})
  const tip = handoff.heads.length===1 && transfers.find(t=>t.id===handoff.heads[0])
  // Related works have independent handoffs. Do not mix their snapshots into one count.
  const atHandoff=tip && !data.related.length && !issues.some(i=>i.code==='RECORD_CONFLICT') ?
    progressAt(tip,base,data.snapshot,data.scope,entries,data.attempts,history) : null
  const eol = tip && !view ? checkoutEol(loc,tip.context.files,files) : undefined
  if (issues.some(i=>i.code==='RUN_CONFLICT' || i.code==='RECORD_CONFLICT' || i.code==='SKILL_MISMATCH') &&
      (handoff.status==='current' || handoff.status==='git_changed'))
    handoff.status = 'changed'
  const own=data.outcomes.filter(o=>o.work===id)
  const lastRun = data.attempts.filter(a=>own.some(o=>o.profile===a.profile && o.check===a.check)).at(-1)
  const lastManual = history.filter(({entry})=>entry.kind==='manual' && own.some(o=>o.key===manualKey(entry))).at(-1)
  const lastCheck = !lastRun || (lastManual && lastManual.time>lastRun.time) ? lastManual : lastRun
  const lastCheckCurrent=lastCheck && ('entry' in lastCheck && lastCheck.entry.kind==='manual' ?
    lastCheck.entry.snapshot : lastCheck.snapshot)===data.snapshot
  return {issues,data:{...data,id,task:focus,git:git ?? null,initialGit:base.git ?? null,handoff,atHandoff,lastCheck,lastCheckCurrent,history,checkoutEol:eol}}
}

export function draft(loc:Location,id:string) {
  if (!existsSync(join(loc.state,'work',identifier(id)+'.json')) || inventory(loc,undefined,id).length) return
  return readDraft(loc,id,checkNames(loc.state),projectRead(loc))
}

function readDraft(loc:Location,id:string,check:(id:string)=>void,view:ReturnType<typeof projectRead>) {
  check(id)
  const work = task(loc,id)
  for (const t of work.tasks ?? []) check(t.id)
  const {profiles,excludeDirs} = view.settings
  const files = view.files()
  inputs(loc,work,profiles,files,excludeDirs)
  validateMap(work,files)
  const sourceHash = sectionHash(loc,work,view.documents)
  const questions = (work.questions ?? []).filter(q=>!q.decision)
  return {...work,started:false,revision:digest(work),sourceHash,openQuestions:questions.map(q=>q.id)}
}

export function checkStamp(last:ReturnType<typeof overview>['data']['lastCheck']) {
  if (!last) return null
  if (!('entry' in last)) return {time:last.time,kind:'run',status:last.status}
  if (last.entry.kind!=='manual') return null
  return {time:last.time,kind:'manual',status:last.entry.observation.status}
}

export function status(loc:Location,git=gitState(loc)) {
  const view=projectRead(loc)
  const {projectId}=view.settings
  const stats=projectStats(projectId)
  const check=checkNames(loc.state)
  const dir = join(loc.state,'work')
  const errors:{id:string,path:string,code:string,message:string,exit:number}[]=[]
  function unavailable(id:string,path:string,error:unknown) {
    const failure=failureOf(error)
    if (failure.exit===4) throw error
    const {code,message,exit}=failure
    errors.push({id,path:failure.path ?? path,code,message,exit})
  }
  function summary(id:string,started:boolean) {
    if (!started) {
      const work = readDraft(loc,id,check,view)
      stats.draft()
      return {id,goal:work.goal,card:work.card,started:false}
    }
    check(id)
    const row=overview(loc,id,undefined,git,view)
    const {issues,data}=row
    const tip=data.handoff.versions.length===1 ? data.handoff.versions[0] : undefined
    stats.add(row)
    return {id,goal:data.goal,card:data.card,started:true,summary:data.summary,byWork:data.byWork,claims:data.claims,unattributed:data.unattributed,
      handoff:data.handoff.status,atHandoff:data.atHandoff,reviewSummary:data.reviewSummary,
      lastCheck:checkStamp(data.lastCheck),lastCheckCurrent:data.lastCheckCurrent,
      changedCount:data.diff.length,sinceCount:tip?.since.length,snapshotChanged:tip?.snapshotChanged,
      next:data.handoff.next,debts:data.debts,skillChanges:data.skillChanges,parallel:data.parallel,issues}
  }
  const works = []
  for (const {id,started} of inventory(loc,unavailable)) {
    try {works.push(summary(id,started))}
    catch (error) {unavailable(id,join(dir,id+'.json'),error)}
  }
  return {projectId,works,stats:stats.result(!errors.length),...(errors.length ? {incomplete:true,errors} : {})}
}

// Publish complete records in one filesystem operation. The exclusive
// fallback also preserves existing records on volumes without hard links.
export function publish(loc:Location,path:string,value:unknown) {
  plainPath(path)
  mkdirSync(dirname(path),{recursive:true})
  const tmp = join(loc.state,'.record-'+randomUUID()+'.tmp')
  create(tmp,value)
  try {
    linkSync(tmp,path)
  } catch (e) {
    if (!['EPERM','ENOTSUP','EXDEV','ENOSYS','ERR_ACCESS_DENIED'].includes((e as NodeJS.ErrnoException).code ?? ''))
      throw e
    create(path,value)
  } finally { unlinkSync(tmp) }
}

export function record(loc: Location, id: string, input: unknown, author='unknown') {
  nonempty(author,'author')
  const {data,issues,plan,files,tips,journal,base,failures} = inspect(loc,id)
  journal.requireConsistent()
  const transfer = (input as {kind?:unknown} | null)?.kind==='handoff'
  const entry = transfer ? handoffInput(input,plan) : parseEntry(input,plan)
  if (entry.kind==='manual') manualBefore(entry,failures)
  if (issues.some(e => e.code === 'SCOPE_CHANGED' || e.code === 'SOURCE_CHANGED'))
    throw new Failure(1, 'SCOPE_CHANGED', 'Условия изменены')
  if ('snapshot' in entry && entry.snapshot !== data.snapshot)
    throw new Failure(1, 'STALE', 'Снимок изменился. Повторите наблюдение')
  if (entry.kind==='question') requireData(!data.questions.some(q=>q.id.toUpperCase()===entry.item.id.toUpperCase()),
    'Повтор ID вопроса')
  const row = {projectId:data.projectId,workId:id,time:new Date().toISOString(),author,snapshot:data.snapshot,entry}
  if (entry.kind==='handoff') {
    if (digest(tips)!==digest(entry.parents))
      throw new Failure(3,'HANDOFF_CONFLICT','Состав передач изменился. Повторите resume и сверьте продолжения')
    const git = gitState(loc)
    const context = {files,runs:data.attempts.map(a=>a.runId),review:data.review,...(git?{git}:{})}
    const recordId = digest({...row,context})
    publish(loc,join(loc.state,'records',id,recordId+'.json'),{schemaVersion:1,id:recordId,...row,context})
    return {recordId}
  }
  if (tips.length>1) throw new Failure(3,'HANDOFF_CONFLICT','Сначала сверьте продолжения')
  if (entry.kind==='defect' || entry.kind==='debt') {
    const previous=journal.previous(entry,author)
    if (previous) return {recordId:previous}
    const recordId=slot(entry)
    try {
      publish(loc,join(loc.state,'records',id,recordId+'.json'),{schemaVersion:1,id:recordId,...row})
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code!=='EEXIST') throw error
      // Another process published after inspect(). Validate the winner using
      // the same rules as a sequential retry, including old UUID records.
      const current=records(loc,base).journal
      current.requireConsistent()
      if (current.previous(entry,author)!==recordId) throw error
    }
    return {recordId}
  }
  // One manual result per snapshot and criterion. Retrying identical input is
  // idempotent. Conflicting observations remain visible and block the review.
  const uuid = entry.kind === 'manual' ? digest([data.projectId, id, entry]) : randomUUID()
  const path = join(loc.state, 'records', id, uuid + '.json')
  if (entry.kind === 'manual' && existsSync(path)) {
    const row = readJson(path) as {entry: unknown}
    requireData(digest(parseEntry(row.entry, task(loc,id))) === digest(entry), 'Конфликт наблюдения')
    return {recordId: uuid}
  }
  publish(loc,path, {
    schemaVersion: 1, id: uuid, ...row
  })
  return {recordId: uuid}
}
