import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { evaluate } from '../core/check.js'
import { digest, Failure, identifier, nonempty, object, parseBaseline, parseEntry,
  parseWork, relativePath, requireData, type Baseline, type Manifest } from '../core/model.js'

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

export function readJson(path: string | 0): unknown {
  if (path !== 0) {
    plainPath(path)
    requireData(lstatSync(path).isFile(), 'Ожидался файл: ' + path)
  }
  const bytes = readFileSync(path)
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Failure(2, 'INVALID_JSON', 'Некорректный JSON UTF-8: ' + (path || 'stdin'))
  }
}

function create(path: string, data: unknown) {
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

export function project(loc: Location) {
  const config = object(readJson(join(loc.state, 'project.json')),
    ['schemaVersion', 'projectId', 'root'], 'Конфигурация')
  requireData(config.root === (loc.external ? loc.root : '.'), 'Состояние принадлежит другому корню')
  return identifier(config.projectId)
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
  const projectId = project(loc)
  const work = task(loc, id)
  const file = basePath(loc, id)
  plainPath(file)
  if (existsSync(file)) throw new Failure(3, 'ALREADY_STARTED', 'Исходная версия уже зафиксирована')
  const base: Baseline = {schemaVersion: 1, projectId, work, files: manifest(loc)}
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

export function inspect(loc: Location, id: string) {
  const projectId = project(loc)
  const base = parseBaseline(readJson(basePath(loc, id)))
  requireData(base.projectId === projectId && base.work.id === id, 'Чужая исходная версия')
  const work = task(loc, id)
  return evaluate(base, work, manifest(loc), records(loc, base))
}

export function record(loc: Location, id: string, input: unknown) {
  const entry = parseEntry(input, task(loc, id))
  const {data, issues} = inspect(loc, id)
  if (issues.some(e => e.code === 'SCOPE_CHANGED'))
    throw new Failure(1, 'SCOPE_CHANGED', 'Условия изменены')
  if (entry.kind === 'manual' && entry.snapshot !== data.snapshot)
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
