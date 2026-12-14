import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseAttempt } from '../core/attempt.js'
import { evaluate, type Programs } from '../core/check.js'
import { digest, Failure, identifier, nonempty, object, parseBaseline, parseEntry,
  parseWork, parseProfiles, validateLinks, reason, type Profile, type Work, unique, relativePath, requireData, type Baseline, type Manifest } from '../core/model.js'

function inside(parent: string, child: string) {
  const part = relative(parent, child)
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}

// Reject links, including junctions and dangling links, before touching managed paths.
export function plainPath(path: string) {
  let current = resolve(path)
  while (true) {
    const stat = lstatSync(current, {throwIfNoEntry: false})
    requireData(!stat?.isSymbolicLink(), 'Ссылка в пути: ' + current)
    const parent = dirname(current)
    if (parent === current) return
    current = parent
  }
}

// JSON.parse keeps the last value for duplicate keys. Reject ambiguous records,
// including escaped spellings of a key, before using that parsed value.
function rejectDuplicateKeys(text: string) {
  const stack: Set<string>[] = []
  for (const token of text.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/g)) {
    const part = token[0]
    if (part === '{') stack.push(new Set())
    else if (part === '}') stack.pop()
    else if (part.endsWith(':')) {
      const key = JSON.parse(part.slice(0,-1))
      const keys = stack.at(-1)!
      requireData(!keys.has(key),'Повтор ключа JSON')
      keys.add(key)
    }
  }
}

export function readJson(path: string | 0): unknown {
  if (path !== 0) {
    plainPath(path)
    requireData(lstatSync(path).isFile(), 'Ожидался файл: ' + path)
  }
  const bytes = readFileSync(path)
  try {
    const text = new TextDecoder('utf-8', {fatal:true}).decode(bytes)
    const result = JSON.parse(text)
    rejectDuplicateKeys(text)
    return result
  } catch {
    throw new Failure(2, 'INVALID_JSON', 'Некорректный JSON UTF-8: ' + (path || 'stdin'))
  }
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
  plainPath(state)
  requireData(!stateArg || (!inside(root, state) && !inside(state, root)),
    'Внешний каталог состояния и проект не должны пересекаться')
  return {root, state, external: stateArg !== undefined}
}

export type Location = ReturnType<typeof location>

function config(loc: Location) {
  const config = object(readJson(join(loc.state, 'project.json')),
    ['schemaVersion', 'projectId', 'root'], 'Конфигурация',['profiles'])
  requireData(config.root === (loc.external ? loc.root : '.'), 'Состояние принадлежит другому корню')
  return {projectId:identifier(config.projectId),
    profiles:config.profiles === undefined ? [] : parseProfiles(config.profiles)}
}

export function project(loc: Location) {
  return config(loc).projectId
}

export function init(loc: Location, apply?: string) {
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

function manifest(loc: Location) {
  const files: Manifest = []
  function scan(dir: string, prefix: string) {
    for (const name of readdirSync(dir).sort()) {
      if (!prefix && (name === '.git' || (!loc.external && name === '.devskills'))) continue
      const path = join(dir, name)
      const key = relativePath(prefix + name)
      const stat = lstatSync(path)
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
      result[p.id + '/' + c.id] = {program:c.program,binary,args:c.args,timeoutSeconds:c.timeoutSeconds,cwd:p.cwd}
    }
  }
  return result
}

function checkSection(loc: Location, work: Work) {
  const source = work.source
  if (!source?.section) return
  requireData(/\.(md|markdown)$/i.test(source.path),'Раздел ожидается в Markdown')
  const bytes = readFileSync(join(loc.root,source.path))
  const lines = new TextDecoder('utf-8',{fatal:true}).decode(bytes).split(/\r?\n/)
  let fence = ''
  let count = 0
  for (const line of lines) {
    if (fence) {
      if (line.trim().startsWith(fence) && !line.trim().split(fence[0]).join('')) fence = ''
      continue
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (opening) { fence = opening[1]; continue }
    const title = /^ {0,3}#{1,6}\s+(.+)$/.exec(line)?.[1].replace(/\s+#+\s*$/,'').trim()
    if (title === source.section) count++
  }
  requireData(count === 1,'Не найден однозначный заголовок ' + source.section)
}

function inputs(work: Work, profiles: Profile[], files: Manifest) {
  validateLinks(work,profiles)
  for (const p of profiles) {
    for (const path of p.inputs)
      requireData(files.some(([f]) => f === path || f.startsWith(path + '/')),'Нет входа ' + path)
  }
  if (work.source)
    requireData(files.some(([f]) => f === work.source?.path),'Нет документа требования')
}

function task(loc: Location, id: string) {
  const work = parseWork(readJson(join(loc.state, 'work', identifier(id) + '.json')))
  requireData(work.id === id, 'ID задания отличается от имени файла')
  requireData(loc.external || work.paths.every(p => !/^\.devskills(\/|$)/i.test(p)),
    'Нельзя проверять служебные записи как результат задания')
  return work
}

function basePath(loc: Location, id: string) {
  return join(loc.state, 'baselines', identifier(id) + '.json')
}

export function start(loc: Location, id: string) {
  const {projectId,profiles} = config(loc)
  const work = task(loc, id)
  const file = basePath(loc, id)
  plainPath(file)
  if (existsSync(file)) throw new Failure(3, 'ALREADY_STARTED', 'Исходная версия уже зафиксирована')
  const files = manifest(loc)
  inputs(work,profiles,files)
  checkSection(loc,work)
  programs(loc,profiles)
  const base: Baseline = {schemaVersion: 1, projectId, work, ...(profiles.length ? {profiles} : {}), files}
  create(file, base)
  return {projectId, baseline: digest(base), work}
}

function records(loc: Location, base: Baseline) {
  const dir = join(loc.state, 'records', base.work.id)
  plainPath(dir)
  if (!existsSync(dir)) return []
  return readdirSync(dir).sort().map(file => {
    const row = object(readJson(join(dir, file)),
      ['schemaVersion','id','projectId','workId','time','entry'], 'Протокол')
    requireData(file === identifier(row.id) + '.json' && row.projectId === base.projectId &&
      row.workId === base.work.id, 'Несовпадение ID протокола')
    requireData(Number.isFinite(Date.parse(nonempty(row.time, 'time'))), 'Некорректная дата')
    return parseEntry(row.entry, base.work)
  })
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

export function inspect(loc: Location, id: string, focus?: string, running = false) {
  const {projectId,profiles} = config(loc)
  const base = parseBaseline(readJson(basePath(loc, id)))
  requireData(base.projectId === projectId && base.work.id === id, 'Чужая исходная версия')
  const work = task(loc, id)
  const files = manifest(loc)
  inputs(base.work,base.profiles ?? [],base.files)
  inputs(work,profiles,files)
  // A changed source is already blocked by evaluate. Keep its diff available.
  if (work.source && new Map(files).get(work.source.path) === new Map(base.files).get(work.source.path))
    checkSection(loc,work)
  const attempts = readHistory(join(loc.state,'runs',id),base.work,false,running)
  const result = evaluate(base,work,files,records(loc,base),profiles,programs(loc,profiles),attempts,focus)
  return {...result,plan:base.work}
}

export function workIds(loc: Location) {
  const ids = new Set<string>()
  for (const sub of ['baselines','records','runs']) {
    const dir = join(loc.state,sub)
    plainPath(dir)
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir))
      ids.add(identifier(sub === 'baselines' ? name.replace(/\.json$/,'') : name))
  }
  return unique([...ids].sort())
}

// A shared task keeps the same dependencies in every requirement. Check the
// approved definitions, even when the working file now omits the shared task.
export function relatedScopes(loc: Location, id: string, data: ReturnType<typeof inspect>['data']) {
  const links: {id:string,tasks:string[]}[] = []
  if (!data.tasks) return links
  for (const other of workIds(loc)) {
    if (other === id) continue
    const base = parseBaseline(readJson(basePath(loc,other)))
    const tasks = []
    for (const t of base.work.tasks ?? []) {
      if (!data.scope.includes(t.id)) continue
      const own = data.tasks.find(v => v.id === t.id)
      requireData(own && digest([...(own.dependsOn ?? [])].sort()) === digest([...(t.dependsOn ?? [])].sort()),
        'Несогласованные зависимости ' + t.id)
      tasks.push(t.id)
    }
    if (tasks.length) links.push({id:other,tasks:tasks.sort()})
  }
  return links
}

export function resolveSelection(loc: Location, id: string, focus?: string) {
  if (focus !== undefined) return {work:id,task:identifier(focus)}
  const ids = workIds(loc)
  if (ids.includes(id)) return {work:id}
  // For a task shared by several requirements, verify also checks the other links.
  for (const work of ids) {
    const plan = parseBaseline(readJson(basePath(loc,work))).work
    if (plan.tasks?.some(t => t.id === id)) return {work,task:id}
  }
  throw new Failure(2,'UNKNOWN_ID','Нет начатой работы или задачи ' + id)
}

export function verify(loc: Location, id:string, focus?:string) {
  const result = inspect(loc,id,focus)
  const related = relatedScopes(loc,id,result.data)
  for (const link of related) {
    for (const task of link.tasks) {
      for (const issue of inspect(loc,link.id,task).issues)
        result.issues.push(reason(issue.code,link.id + '/' + issue.ref,issue.message))
    }
  }
  return {...result,data:{...result.data,related}}
}

export function record(loc: Location, id: string, input: unknown) {
  const entry = parseEntry(input, task(loc, id))
  const {data, issues} = inspect(loc, id)
  if (issues.some(e => e.code === 'SCOPE_CHANGED'))
    throw new Failure(1, 'SCOPE_CHANGED', 'Условия изменены')
  if ('snapshot' in entry && entry.snapshot !== data.snapshot)
    throw new Failure(1, 'STALE', 'Снимок изменился. Повторите наблюдение')
  // One manual result per snapshot and criterion. Retrying identical input is
  // idempotent. Conflicting observations remain visible and block the review.
  const uuid = entry.kind === 'manual' ? digest([data.projectId, id, entry]) : randomUUID()
  const path = join(loc.state, 'records', id, uuid + '.json')
  if (entry.kind === 'manual' && existsSync(path)) {
    const row = readJson(path) as {entry: unknown}
    requireData(digest(parseEntry(row.entry, task(loc,id))) === digest(entry), 'Конфликт наблюдения')
    return {recordId: uuid}
  }
  create(path, {
    schemaVersion: 1, id: uuid, projectId: data.projectId, workId: id,
    time: new Date().toISOString(), entry
  })
  return {recordId: uuid}
}
