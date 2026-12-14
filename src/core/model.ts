import { createHash } from 'node:crypto'

export class Failure extends Error {
  constructor(public exit: number, public code: string, message: string) {
    super(message)
  }
}

export function requireData(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Failure(2, 'INVALID_DATA', message)
}

export function object(value: unknown, fields: string[], label: string) {
  requireData(value !== null && typeof value === 'object' && !Array.isArray(value),
    label + ': требуется объект')
  const obj = value as Record<string, unknown>
  for (const key of Object.keys(obj)) {
    requireData(fields.includes(key), label + ': неподдерживаемое поле ' + key)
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

export function parseWork(value: unknown) {
  const w = object(value, ['schemaVersion', 'id', 'goal', 'paths', 'criteria'], 'Задание')
  requireData(Array.isArray(w.paths) && w.paths.length, 'Не заданы пути')
  const paths = w.paths.map(relativePath)
  requireData(new Set(paths).size === paths.length, 'Повтор пути')
  requireData(Array.isArray(w.criteria) && w.criteria.length, 'Нет критериев')
  const criteria = w.criteria.map(item => {
    const c = object(item, ['id', 'expected', 'checks'], 'Критерий')
    requireData(Array.isArray(c.checks) && c.checks.length === 1, 'Нужна одна проверка на критерий')
    const check = object(c.checks[0], ['type', 'procedure'], 'Проверка')
    requireData(check.type === 'manual', 'Этап 1 поддерживает только ручные проверки')
    return { id: identifier(c.id), expected: nonempty(c.expected, 'expected'),
      checks: [{ type: 'manual', procedure: nonempty(check.procedure, 'procedure') }] }
  })
  requireData(new Set(criteria.map(c => c.id.toUpperCase())).size === criteria.length, 'Повтор ID критерия')
  return { schemaVersion: 1, id: identifier(w.id), goal: nonempty(w.goal, 'goal'), paths, criteria }
}

export type Work = ReturnType<typeof parseWork>
export type Manifest = [string, string][]
export type Baseline = {schemaVersion: 1, projectId: string, work: Work, files: Manifest}

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function hashField(value: unknown) {
  requireData(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'Неверный SHA-256')
  return value
}

export function parseBaseline(value: unknown): Baseline {
  const b = object(value, ['schemaVersion', 'projectId', 'work', 'files'], 'Исходная версия')
  requireData(Array.isArray(b.files), 'Нет списка исходных файлов')
  const files = b.files.map((pair): [string, string] => {
    requireData(Array.isArray(pair) && pair.length === 2, 'Неверное описание файла')
    return [relativePath(pair[0]), hashField(pair[1])]
  })
  requireData(new Set(files.map(([path]) => path)).size === files.length, 'Повтор файла')
  return { schemaVersion: 1, projectId: identifier(b.projectId), work: parseWork(b.work), files }
}

export function parseObservation(value: unknown) {
  const o = object(value, ['criterion', 'status', 'observed'], 'Наблюдение')
  requireData(o.status === 'passed' || o.status === 'failed', 'Ожидалось passed или failed')
  return {criterion: identifier(o.criterion), status: o.status, observed: nonempty(o.observed, 'observed')}
}

export function parseEntry(value: unknown, work: Work) {
  const kind = (value as {kind?: unknown} | null)?.kind
  if (kind === 'note' || kind === 'blocker') {
    const item = object(value, ['kind', 'text'], 'Запись')
    return { kind, text: nonempty(item.text, 'text') } as const
  }
  const item = object(value, ['kind', 'snapshot', 'observation'], 'Запись')
  requireData(kind === 'manual', 'Допустимы только manual, note и blocker')
  const observation = parseObservation(item.observation)
  requireData(work.criteria.some(c => c.id === observation.criterion), 'Неизвестный критерий')
  return {kind, snapshot: hashField(item.snapshot), observation} as const
}

export type Entry = ReturnType<typeof parseEntry>
export type Reason = {code: string, ref: string, message: string}
export function reason(code: string, ref: string, message: string): Reason {
  return { code, ref, message }
}
