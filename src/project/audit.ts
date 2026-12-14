import { existsSync, readdirSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest, Failure, hashField, identifier, nonempty, object, parseObservation, reason, requireData } from '../core/model.js'
import { inspect, plainPath, readJson, type Location } from './files.js'

// This is a deployment prerequisite, not a way to infer an OS identity.
// Neither the working copy nor process arguments select the owner's policy.
export function installedAuthority() {
  const installation = process.platform === 'win32'
    ? 'C:\\Program Files\\Development Skills' : '/opt/devskills'
  const here = fileURLToPath(import.meta.url)
  const expected = join(installation, 'dist', 'project', 'audit.js')
  const owner = join(installation, 'owner')
  // An extra guard for the audit process. Isolation from other processes must
  // still be enforced by the owner at deployment time.
  if (here !== expected || !existsSync(join(owner, 'target.json')) ||
      !process.permission || process.permission.has('fs.write', owner) ||
      process.permission.has('fs.write', join(owner, 'target.json')) ||
      process.permission.has('fs.write', join(owner, 'decisions')))
    throw new Failure(3, 'NO_AUTHORITY', 'Нужен независимый запуск владельца')
  plainPath(here)
  return owner
}

function overlaps(a: string, b: string) {
  const path = relative(a, b)
  return !isAbsolute(path) && !path.startsWith('..' + sep) && path !== '..'
}

function policy(owner: string, loc: Location) {
  for (const dir of [loc.root, loc.state]) {
    requireData(!overlaps(dir, owner) && !overlaps(owner, dir), 'Проверяемые данные пересекаются с данными владельца')
  }
  const target = object(readJson(join(owner, 'target.json')),
    ['schemaVersion', 'projectId', 'root', 'state', 'workId', 'baseline', 'current'], 'Задание владельца')
  if (!target.workId) throw new Failure(1, 'EMPTY_SCOPE', 'Не задана область приёмки')
  if (target.root !== loc.root || target.state !== loc.state)
    throw new Failure(1, 'WRONG_PROJECT', 'Владелец выбрал другой проект или каталог состояния')
  requireData(typeof target.current === 'number' && Number.isSafeInteger(target.current) &&
    target.current >= 0 && target.current <= 999999, 'Неверный номер решения')
  return {projectId: identifier(target.projectId), id: identifier(target.workId),
    baseline: hashField(target.baseline), current: target.current}
}

function decision(owner: string, current: number) {
  const dir = join(owner, 'decisions')
  plainPath(dir)
  if (!existsSync(dir) || current === 0)
    throw new Failure(1, 'NO_DECISION', 'Нет действующего решения владельца')
  const names = readdirSync(dir).sort()
  if (names.length !== current ||
    names.some((name, i) => name !== String(i + 1).padStart(6, '0') + '.json'))
    throw new Failure(1, 'DECISION_CONFLICT', 'Неполная или неоднозначная история решений')
  const last = object(readJson(join(dir, names[current - 1])),
    ['schemaVersion', 'sequence', 'decision', 'review', 'time', 'reviewer', 'observations'], 'Решение')
  requireData(last.sequence === current, 'Номер решения не совпадает с текущим')
  requireData(Number.isFinite(Date.parse(nonempty(last.time, 'time'))), 'Некорректная дата решения')
  const reviewer = nonempty(last.reviewer, 'reviewer')
  if (last.decision === 'revoked' || last.decision === 'rejected')
    throw new Failure(1, 'NOT_APPROVED', 'Владелец отозвал или отклонил решение')
  requireData(last.decision === 'accepted' && Array.isArray(last.observations), 'Некорректное решение')
  return {sequence: current, reviewer, time: last.time, review: hashField(last.review),
    observations: last.observations.map(parseObservation)}
}

// The executable supplies a protected directory. Tests use isolated data.
export function audit(loc: Location, owner: string) {
  const target = policy(owner, loc)
  const {data, issues} = inspect(loc, target.id)
  if (target.projectId !== data.projectId || target.baseline !== data.baseline)
    issues.push(reason('BASE_MISMATCH', target.id, 'Проект или исходные условия отличаются от утверждённых'))
  const latest = decision(owner, target.current)
  if (latest.review !== data.review)
    issues.push(reason('STALE_DECISION', target.id, 'Владелец проверял другой результат'))
  const actual = latest.observations
  if (actual.length !== data.criteria.length ||
      data.criteria.some(c => actual.filter(o => o.criterion === c.id && o.status === 'passed').length !== 1))
    issues.push(reason('OWNER_CHECK_FAILED', target.id, 'Нужна ровно одна успешная проверка владельца на каждый критерий'))
  if (digest(policy(owner, loc)) !== digest(target) ||
      digest(decision(owner, target.current)) !== digest(latest) ||
      inspect(loc, target.id).data.review !== data.review)
    throw new Failure(3, 'CHANGED_DURING_AUDIT', 'Состояние изменилось во время проверки')
  return {id: target.id, issues, data: {...data, decision: latest.sequence},
    exit: issues.length ? 1 : 0, result: issues.length ? 'blocked' : 'accepted'}
}
