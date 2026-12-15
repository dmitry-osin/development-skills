import { createHash } from 'node:crypto'

export class Failure extends Error {
  constructor(public exit: number, public code: string, message: string, public path?:string) {
    super(message)
  }
}

export function failureOf(error:unknown) {
  if (error instanceof Failure) return error
  const {code='',path}=error as NodeJS.ErrnoException
  const exit=code.startsWith('ERR_PARSE_ARGS') || ['ENOENT','ENOTDIR','EISDIR'].includes(code) ? 2 :
    ['EACCES','EPERM','EROFS','EEXIST','EBUSY','ERR_ACCESS_DENIED'].includes(code) ? 3 : 4
  return new Failure(exit,code || 'INTERNAL',error instanceof Error ? error.message : 'Ошибка',path)
}

export function isConflict(issue:Reason) {
  return ['HANDOFF_CONFLICT','RUN_CONFLICT','RECORD_CONFLICT'].includes(issue.code)
}

export function verdictExit(issues:Reason[]) {
  return issues.some(i=>i.code==='RECORD_CONFLICT') ? 3 : issues.length ? 1 : 0
}

export function requireData(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Failure(2, 'INVALID_DATA', message)
}

export function object(value: unknown, fields: string[], label: string, optional: string[] = []) {
  requireData(value !== null && typeof value === 'object' && !Array.isArray(value),
    label + ': требуется объект')
  const obj = value as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    requireData(fields.includes(key) || optional.includes(key), label + ': неподдерживаемое поле ' + key)
  }
  for (const key of fields) requireData(Object.hasOwn(obj, key), label + ': отсутствует ' + key)
  if (fields.includes('schemaVersion')) requireData(obj.schemaVersion === 1, label + ': неизвестная версия')
  return obj
}

export function nonempty(value: unknown, label: string) {
  requireData(typeof value === 'string' && value.trim(), label + ': требуется непустой текст')
  return value
}

export function identifier(value: unknown) {
  const id = nonempty(value, 'ID')
  requireData(/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(id) &&
    !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(id), 'Недопустимый ID')
  return id
}

export function relativePath(value: unknown) {
  const path = nonempty(value, 'paths')
  requireData(!/[\\:\x00-\x1f*?"<>|]/.test(path) &&
    !path.split('/').some(p => !p || /[. ]$/.test(p) || /^\.git$/i.test(p)),
    'Ожидается относительный путь с разделителем /')
  return path
}

export function list(value: unknown, label: string, empty = false): unknown[] {
  requireData(Array.isArray(value) && (empty || value.length), 'Ожидается список ' + label)
  return value
}

export function unique(keys: string[]) {
  requireData(new Set(keys.map(k => k.toUpperCase())).size === keys.length, 'Повтор ID или связи')
  return keys
}

export type Check = {
  type: 'manual' | 'command' | 'cases'
  task?: string
  profile?: string
  check?: string
  case?: string
  procedure?: string
  artifact?: string
}

function parseCheck(value: unknown, multi: boolean): Check {
  const keys = multi ? ['task','profile','check'] : []
  const c = object(value, ['type', ...keys], 'Проверка', ['case','procedure','artifact'])
  const link = multi ? {task: identifier(c.task), profile: identifier(c.profile), check: identifier(c.check)} : {}
  if (c.type === 'manual') {
    requireData(!('case' in c) && (multi || !('artifact' in c)), 'Неожиданное поле ручного сценария')
    return {...link, type: c.type, procedure: nonempty(c.procedure, 'procedure'),
      ...('artifact' in c ? {artifact: relativePath(c.artifact)} : {})}
  }
  requireData(multi && !('procedure' in c) && !('artifact' in c), 'Нужна задача для автоматической проверки')
  if (c.type === 'cases') return {...link, type: c.type, case: identifier(c.case)}
  requireData(c.type === 'command' && !('case' in c), 'Неизвестный тип проверки')
  return {...link, type: c.type}
}

export type Task = {id: string, dependsOn?: string[]}

export function closure(tasks: Task[], focus?: string|Map<string,string[]>) {
  const all = new Map(tasks.map(t => [t.id, t]))
  const paths = new Map<string,string[]>()
  function visit(id: string, path: string[]) {
    const task = all.get(id)
    requireData(task, 'Неизвестная задача ' + id)
    requireData(!path.includes(id), 'Цикл ' + [...path,id].join(' → '))
    if (paths.has(id)) return
    const next = [...path,id]
    for (const dep of task.dependsOn ?? []) visit(dep,next)
    paths.set(id,next)
  }
  if (focus instanceof Map) {
    // Keep the path from the selected root, even if only its dependency
    // occurs in this requirement. Still validate that requirement's graph.
    for (const [id,path] of focus) visit(id,path.slice(0,-1))
  } else for (const id of focus===undefined ? all.keys() : [focus]) visit(id,[])
  requireData(paths.size,'Нет задач в области проверки')
  return paths
}

type Expectation = {id:string,expected:string}

function texts(value:unknown,label:string) {
  return list(value,label).map(text=>nonempty(text,label))
}

function parseQuestion(value:unknown,criteria:Expectation[],draft:boolean) {
  if (!draft && value && typeof value==='object' && 'decision' in value)
    throw new Failure(2,'INVALID_DATA','После старта оформите decision в новом черновике. В goal укажите прежний ID, revision и ID вопроса.')
  const q = object(value,['id','criterion','input','outcomes','impact','question'],
    'Вопрос',draft ? ['decision'] : [])
  const criterion = criteria.find(c=>c.id===q.criterion)
  requireData(criterion,'Вопрос ссылается на неизвестный критерий')
  const outcomes = unique(texts(q.outcomes,'outcomes').map(s=>s.trim()))
  requireData(outcomes.length>=2,'Нужны разные исходы для одного входа')
  const d = 'decision' in q ? object(q.decision,['previousExpected','expected','reason'],'Уточнение') : undefined
  if (d) requireData(d.expected===criterion.expected,'Решение относится к другой версии критерия')
  return {id:identifier(q.id),criterion:criterion.id,input:nonempty(q.input,'input'),outcomes,
    impact:nonempty(q.impact,'impact'),question:nonempty(q.question,'question'),
    ...(d ? {decision:{previousExpected:nonempty(d.previousExpected,'previousExpected'),
      expected:criterion.expected,reason:nonempty(d.reason,'reason')}} : {})}
}

function details(w:Record<string,unknown>,criteria:Expectation[],paths:string[]) {
  const f = 'feature' in w ? object(w.feature,['user','invariants','failure','recovery'],'Функция') : undefined
  const questions = 'questions' in w ? list(w.questions,'questions',true).map(q=>parseQuestion(q,criteria,true)) : undefined
  if (questions) unique(questions.map(q=>q.id))
  const fileMap = 'fileMap' in w ? list(w.fileMap,'fileMap').map(v=>{
    const item = object(v,['path','kind','owner','dependsOn','criterion'],'Файл')
    const path = relativePath(item.path)
    requireData(paths.some(p=>path===p || path.startsWith(p+'/')),'Файл вне разрешённых путей ' + path)
    requireData(item.kind==='new' || item.kind==='existing','Укажите new или existing')
    requireData(criteria.some(c=>c.id===item.criterion),'Нет критерия для ' + path)
    const dependsOn = unique(list(item.dependsOn,'dependsOn',true).map(relativePath))
    requireData(!dependsOn.includes(path),'Файл зависит от себя')
    return {path,kind:item.kind,owner:nonempty(item.owner,'owner'),dependsOn,criterion:identifier(item.criterion)}
  }) : undefined
  if (fileMap) unique(fileMap.map(f=>f.path))
  const a = 'adr' in w ? object(w.adr,['choice','alternatives','reason'],'ADR') : undefined
  return {
    ...(f ? {feature:{user:nonempty(f.user,'user'),invariants:texts(f.invariants,'invariants'),
      failure:nonempty(f.failure,'failure'),recovery:nonempty(f.recovery,'recovery')}} : {}),
    ...(questions ? {questions} : {}),...(fileMap ? {fileMap} : {}),
    ...(a ? {adr:{choice:nonempty(a.choice,'choice'),alternatives:texts(a.alternatives,'alternatives'),
      reason:nonempty(a.reason,'reason')}} : {})
  }
}

export function parseWork(value: unknown) {
  const w = object(value, ['schemaVersion','id','goal','paths','criteria'], 'Задание', ['tasks','source','risks','card','feature','questions','fileMap','adr'])
  const paths = unique(list(w.paths,'paths').map(relativePath))
  const tasks = 'tasks' in w ? list(w.tasks,'tasks').map(value => {
    const t = object(value,['id'],'Задача',['dependsOn','kind'])
    requireData(!('kind' in t) || t.kind==='verification','Допустимый вид задачи — verification')
    return {id: identifier(t.id), ...('kind' in t ? {kind:'verification' as const} : {}), ...('dependsOn' in t ?
      {dependsOn: unique(list(t.dependsOn,'dependsOn',true).map(identifier))} : {})}
  }) : undefined
  const source = 'source' in w ? object(w.source,['path'],'Источник',['section','imported']) : undefined
  const imported = source && 'imported' in source ? object(source.imported,['format','key'],'Связь импорта') : undefined
  requireData(!imported || (!('section' in source!) && (imported.format==='speckit' || imported.format==='openspec')),
    'Некорректная связь импорта')
  const used = new Set<string>()
  const types = new Map<string,string>()
  const spellings = new Map<string,string>()
  const criteria = list(w.criteria,'criteria').map(item => {
    const c = object(item,['id','expected','checks'],'Критерий')
    const checks = list(c.checks,'checks').map(v => parseCheck(v,!!tasks))
    unique(checks.map(ch => [ch.task,ch.profile,ch.check,ch.case].join('/')))
    for (const ch of checks) {
      if (!ch.task) continue
      requireData(tasks?.some(t => t.id === ch.task), 'Неизвестная задача ' + ch.task)
      used.add(ch.task)
      const key = ch.profile + '/' + ch.check
      requireData(!types.has(key) || types.get(key) === ch.type, 'Несовместимые типы проверки')
      types.set(key,ch.type)
      if (ch.case) {
        const name=key+'/'+ch.case.toUpperCase()
        const prior=spellings.get(name)
        requireData(!prior || prior===ch.case,'Разный регистр случаев '+key+': '+prior+' и '+ch.case)
        spellings.set(name,ch.case)
      }
    }
    return {id:identifier(c.id), expected:nonempty(c.expected,'expected'), checks}
  })
  unique(criteria.map(c => c.id))
  if (tasks) {
    unique([identifier(w.id), ...tasks.map(t => t.id)])
    closure(tasks)
    requireData(tasks.every(t => used.has(t.id)), 'Есть задача без критерия')
  }
  return {schemaVersion:1, id:identifier(w.id), goal:nonempty(w.goal,'goal'), paths,
    ...(source ? {source:{path:relativePath(source.path),
      ...(imported ? {imported:{format:nonempty(imported.format,'format'),key:nonempty(imported.key,'key')}} : {}),
      ...('section' in source ? {section:nonempty(source.section,'section')} : {})}} : {}),
    ...(tasks ? {tasks} : {}),
    ...('card' in w ? {card:nonempty(w.card,'card')} : {}),
    ...('risks' in w ? {risks:list(w.risks,'risks').map(r => nonempty(r,'risk'))} : {}),
    ...details(w,criteria,paths),criteria}
}

export type Work = ReturnType<typeof parseWork>

export function obligations(work: Work) {
  return work.criteria.flatMap(c => c.checks.map(ch => ({
    ...ch, task:ch.task ?? work.id, criterion:c.id,
    key:[c.id,ch.task,ch.profile,ch.check,ch.case].filter(Boolean).join('/')
  })))
}

export function parseProfiles(input: unknown) {
  const profiles = list(input,'profiles').map(value => {
    const p = object(value,['id','cwd','inputs'],'Профиль',['checks','os','arch','guards'])
    const checks = ('checks' in p ? list(p.checks,'checks') : []).map(value => {
      const c = object(value,['id','program','args','timeoutSeconds'],'Команда',['format'])
      requireData(!('format' in c) || c.format==='tap13','Неизвестный формат отчёта')
      const args = list(c.args,'args',true).map(a => {
        requireData(typeof a === 'string' && !a.includes('\0'),'Недопустимый аргумент')
        return a
      })
      requireData(typeof c.timeoutSeconds === 'number' && Number.isSafeInteger(c.timeoutSeconds) &&
        c.timeoutSeconds > 0 && c.timeoutSeconds <= 86400, 'Недопустимый timeoutSeconds')
      return {id:identifier(c.id),program:nonempty(c.program,'program'),args,timeoutSeconds:c.timeoutSeconds,
          ...(c.format==='tap13' ? {format:'tap13' as const} : {})}
    })
    unique(checks.map(c => c.id))
    return {id:identifier(p.id), cwd:p.cwd === '.' ? '.' : relativePath(p.cwd),
      inputs:unique(list(p.inputs,'inputs').map(relativePath)),
      ...('guards' in p ? {guards:unique(list(p.guards,'guards').map(relativePath))} : {}),
      ...('os' in p ? {os:identifier(p.os)} : {}), ...('arch' in p ? {arch:identifier(p.arch)} : {}),
      ...(checks.length ? {checks} : {})}
  })
  unique(profiles.map(p => p.id))
  return profiles
}

export type Profile = ReturnType<typeof parseProfiles>[number]

export function validateLinks(work: Work, profiles: Profile[]) {
  for (const ch of obligations(work)) {
    if (!ch.profile) continue
    const p = profiles.find(p => p.id === ch.profile)
    requireData(p,'Неизвестный профиль ' + ch.profile)
    const cmd = p.checks?.find(c => c.id === ch.check)
    if (ch.type === 'manual') {
      requireData(!cmd,'Конфликт ручной и автоматической проверки')
      continue
    }
    requireData(cmd,'Нет команды ' + ch.check)
    requireData(!cmd.format || ch.type==='cases','TAP требует именованных случаев')
    for (const arg of ['{runId}','{report}'])
      requireData(cmd.args.filter(a => a === arg).length === (ch.type === 'cases' ? 1 : 0),
        'Неверный аргумент ' + arg)
  }
}

export type Manifest = [string, string][]
export type GitState = {available:false} | {available:true,head:string|null,branch:string|null,
  index:string,staged:string[],unstaged:string[],untracked:string[],conflicts:string[],lineEndings:string[]}

export function parseGit(value:unknown): GitState {
  if ((value as {available?:unknown} | null)?.available === false) {
    object(value,['available'],'Git')
    return {available:false}
  }
  const g = object(value,['available','head','branch','index','staged','unstaged','untracked','conflicts','lineEndings'],'Git')
  requireData(g.available === true,'Некорректное состояние Git')
  const paths = (v:unknown) => list(v,'Git',true).map(relativePath)
  return {available:true,head:g.head === null ? null : nonempty(g.head,'HEAD'),
    branch:g.branch === null ? null : nonempty(g.branch,'branch'),index:hashField(g.index),
    staged:paths(g.staged),unstaged:paths(g.unstaged),untracked:paths(g.untracked),conflicts:paths(g.conflicts),lineEndings:paths(g.lineEndings)}
}

// Opt-in, literal project-relative directories. Never interpret glob patterns.
export function excludedDirs(value:unknown) {
  if (value===undefined) return []
  return unique(list(value,'excludeDirs',true).map(v=>{
    const dir = relativePath(v)
    requireData(!/^\.devskills(\/|$)/i.test(dir),'Нельзя исключить служебные записи')
    return dir
  })).sort()
}

export type Baseline = {schemaVersion: 1, projectId: string, work: Work, profiles?: Profile[], excludeDirs?: string[],
  files: Manifest,sourceHash?:string,git?:GitState}

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function hashField(value: unknown) {
  requireData(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'Неверный SHA-256')
  return value
}

export function parseManifest(value:unknown): Manifest {
  const files = list(value,'files',true).map((pair): [string, string] => {
    requireData(Array.isArray(pair) && pair.length === 2, 'Неверное описание файла')
    return [relativePath(pair[0]), hashField(pair[1])]
  })
  requireData(new Set(files.map(([path]) => path)).size === files.length, 'Повтор файла')
  return files
}

export function parseBaseline(value: unknown): Baseline {
  const b = object(value, ['schemaVersion', 'projectId', 'work', 'files'], 'Исходная версия',
    ['profiles','sourceHash','git','excludeDirs'])
  return { schemaVersion: 1, projectId: identifier(b.projectId), work: parseWork(b.work),
    ...(b.excludeDirs !== undefined ? {excludeDirs:excludedDirs(b.excludeDirs)} : {}),
    ...(b.profiles !== undefined ? {profiles:parseProfiles(b.profiles)} : {}), files:parseManifest(b.files),
    ...('sourceHash' in b ? {sourceHash:hashField(b.sourceHash)} : {}),
    ...('git' in b ? {git:parseGit(b.git)} : {}) }
}

export function parseObservation(value: unknown) {
  const o = object(value, ['criterion','status','observed'], 'Наблюдение',['key','artifact'])
  requireData(o.status === 'passed' || o.status === 'failed', 'Ожидалось passed или failed')
  return {criterion:identifier(o.criterion), status:o.status, observed:nonempty(o.observed,'observed'),
    ...('key' in o ? {key:nonempty(o.key,'key')} : {}),
    ...('artifact' in o ? {artifact:hashField(o.artifact)} : {})}
}

export function parseEntry(value: unknown, work: Work) {
  const kind = (value as {kind?: unknown} | null)?.kind
  if (kind === 'note' || kind === 'blocker') {
    const item = object(value, ['kind', 'text'], 'Запись')
    return { kind, text: nonempty(item.text, 'text') } as const
  }
  if (kind==='question') {
    const row = object(value,['kind','snapshot','item'],'Вопрос ревью')
    const item = parseQuestion(row.item,work.criteria,false)
    return {kind,snapshot:hashField(row.snapshot),item} as const
  }
  if (kind === 'manual') {
    const item = object(value, ['kind','snapshot','observation'], 'Запись',['afterFailure'])
    const observation = parseObservation(item.observation)
    requireData(obligations(work).some(o => o.type === 'manual' && o.criterion === observation.criterion &&
      o.key === (observation.key ?? observation.criterion)), 'Неизвестная ручная проверка')
    requireData(!('afterFailure' in item) || observation.status==='passed','Связь с отказом допустима только для успеха')
    return {kind, snapshot:hashField(item.snapshot), observation,
      ...('afterFailure' in item ? {afterFailure:identifier(item.afterFailure)} : {})} as const
  }
  const task = identifier((value as {task?:unknown} | null)?.task)
  requireData((work.tasks ?? [work]).some(t => t.id === task),'Неизвестная задача')
  const fields = ['kind','task']
  if (kind === 'claim') {
    const {status} = object(value,[...fields,'status'],'Заявление')
    requireData(status === 'done' || status === 'archived' || status === 'cancelled','Неверный статус')
    return {kind, task, status} as const
  }
  if (kind === 'debt') {
    const d = object(value,[...fields,'id','owner','reason','risk','condition'],'Долг',['due','trigger'])
    const due = d.due === undefined ? undefined : nonempty(d.due,'due')
    requireData(due ? /^\d{4}-\d\d-\d\d$/.test(due) && Number.isFinite(Date.parse(due)) &&
      new Date(due).toISOString().startsWith(due) : 'trigger' in d,'Нужна дата или событие')
    return {kind,task,id:identifier(d.id),owner:nonempty(d.owner,'owner'),reason:nonempty(d.reason,'reason'),
      risk:nonempty(d.risk,'risk'),condition:nonempty(d.condition,'condition'),due,
      ...('trigger' in d ? {trigger:nonempty(d.trigger,'trigger')} : {})} as const
  }
  if (kind === 'review') {
    const r = object(value,[...fields,'snapshot','reviewer','scope','findings'],'Ревью')
    const findings = list(r.findings,'findings',true).map(v => {
      const f = object(v,['location','impact','reproduction','check'],'Замечание')
      return {location:nonempty(f.location,'location'),impact:nonempty(f.impact,'impact'),
        reproduction:nonempty(f.reproduction,'reproduction'),check:nonempty(f.check,'check')}
    })
    return {kind,task,snapshot:hashField(r.snapshot),reviewer:nonempty(r.reviewer,'reviewer'),
      scope:nonempty(r.scope,'scope'),findings} as const
  }
  requireData(kind === 'defect','Недопустимый тип записи')
  const d = object(value,[...fields,'id','key','before','observed','impact','reproduction','condition'],'Дефект')
  requireData(obligations(work).some(o => o.task === task && o.key === d.key),'Нет связи с критерием')
  return {kind,task,id:identifier(d.id),key:nonempty(d.key,'key'),before:hashField(d.before),
    observed:nonempty(d.observed,'observed'),impact:nonempty(d.impact,'impact'),
    reproduction:nonempty(d.reproduction,'reproduction'),condition:nonempty(d.condition,'condition')} as const
}

export type Entry = ReturnType<typeof parseEntry>
export type Reason = {code: string, ref: string, message: string}
export function reason(code: string, ref: string, message: string): Reason {
  return { code, ref, message }
}
