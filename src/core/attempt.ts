import { hashField, identifier, list, nonempty, object, obligations, requireData, unique, type Work } from './model.js'

const states = ['passed','failed','skipped','unavailable','timeout','cancelled','crashed','error'] as const
export type Status = typeof states[number]

export function parseReport(value: unknown, runId: string) {
  const report = object(value,['schemaVersion','runId','cases'],'Отчёт')
  requireData(report.runId === runId,'Чужой runId')
  const cases = list(report.cases,'cases').map(v => {
    const row = object(v,['id','status','observed'],'Случай')
    requireData(row.status === 'passed' || row.status === 'failed' || row.status === 'skipped' ||
      row.status === 'unavailable','Неизвестный исход случая')
    return {id:identifier(row.id),status:row.status,observed:nonempty(row.observed,'observed')}
  })
  unique(cases.map(c => c.id))
  return {schemaVersion:1,runId,cases}
}

export function expected(work: Work, profile: string, check: string) {
  const links = obligations(work).filter(o => o.profile === profile && o.check === check && o.type !== 'manual')
  requireData(links.length,'Нет обязательной автоматической проверки')
  return [...new Set(links.flatMap(o => o.case ? [o.case] : []))].sort()
}

export function verdict(report: ReturnType<typeof parseReport>, ids: string[]): Status {
  if (!ids.every(id => report.cases.some(c => c.id === id))) return 'error'
  for (const status of ['failed','skipped','unavailable'] as const)
    if (report.cases.some(c => c.status === status)) return status
  return 'passed'
}

export function parseAttempt(input: unknown, work: Work) {
  const a = object(input,['schemaVersion','runId','work','profile','check','snapshot','environment',
    'command','time','status','detail','exitCode','mode'], 'Попытка', ['report','analysis','review'])
  const profile = identifier(a.profile)
  const check = identifier(a.check)
  const ids = expected(work,profile,check)
  const runId = identifier(a.runId)
  requireData(a.work === work.id && (a.mode === 'local' || a.mode === 'repeat'), 'Чужая попытка')
  requireData(states.some(s => s === a.status),'Недопустимый статус')
  requireData(a.exitCode === null || Number.isInteger(a.exitCode),'Неверный код завершения')
  const report = a.report === undefined ? undefined : parseReport(a.report,runId)
  requireData(!report || ids.length,'Отчёт не относится к команде')
  if (a.status === 'passed') {
    requireData(a.exitCode === 0 && (!ids.length || (report && verdict(report,ids) === 'passed')),
      'Попытка не подтверждает обязательные случаи')
  }
  const time = nonempty(a.time,'time')
  requireData(Number.isFinite(Date.parse(time)),'Дата попытки')
  return {schemaVersion:1,work:work.id,runId,profile,check,time,mode:a.mode,
    snapshot:hashField(a.snapshot),environment:nonempty(a.environment,'environment'),
    command:hashField(a.command),exitCode:a.exitCode,status:a.status as Status,detail:nonempty(a.detail,'detail'),
    ...(a.mode === 'repeat' ? {review:hashField(a.review)} : {}),
    ...(report ? {report} : {}), ...('analysis' in a ? {analysis:nonempty(a.analysis,'analysis')} : {})}
}

export type Attempt = ReturnType<typeof parseAttempt>

export function assess(history: Attempt[], snapshot: string, environment: string, command: string) {
  const last = history.at(-1)
  if (!last) return 'pending'
  if (last.snapshot !== snapshot || last.environment !== environment || last.command !== command) return 'stale'
  if (last.status !== 'passed') return last.status
  let unstable = false
  let recovered = false
  for (const a of history) {
    if (a.snapshot !== snapshot || a.environment !== environment || a.command !== command) continue
    if (a.status === 'failed' || a.status === 'crashed' || a.status === 'timeout' || a.status === 'error') {
      unstable = true
      recovered = false
    } else if (a.status === 'passed') {
      if (recovered && a.analysis) unstable = false
      recovered = true
    } else recovered = false
  }
  return unstable ? 'unstable' : 'passed'
}
