#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { Failure, identifier, nonempty, reason, requireData, type Reason } from '../core/model.js'
import { init, inspect, location, readJson, record, start } from '../project/files.js'
import { audit, installedAuthority } from '../project/audit.js'

const help = [
  'Development Skills • этап 1, ручная проверка',
  'devskills --root PATH [--state EXTERNAL_PATH] [--json] COMMAND',
  '  init [--apply PLAN_ID]   Просмотр или создание конфигурации',
  '  resume ID --start       Зафиксировать исходные файлы до правки',
  '  resume ID               Сравнить с исходной версией',
  '  record ID --input FILE  Записать наблюдение, заметку или блокировку (- для stdin)',
  '  verify ID               Только готовность к ревью',
  '  audit --required        Только в независимой установке владельца',
  'Коды: 0 успех операции, 1 условия не выполнены, 2 ввод, 3 окружение, 4 ошибка.',
].join('\n')

const args = process.argv.slice(2)
let command = 'cli'
let scope: {work?: string} = {}
function report(exit: number, result: string, data: unknown, reasons: Reason[] = []) {
  reasons.sort((a,b) => a.ref.localeCompare(b.ref) || a.code.localeCompare(b.code))
  const payload = {schemaVersion: 1, command, scope, result, reasons, data}
  if (args.includes('--json')) console.log(JSON.stringify(payload))
  else if (result === 'help') console.log(help)
  else {
    console.log(command, scope.work ?? '', result)
    for (const {code,ref,message} of reasons) console.log(code, ref, message)
    if (data) console.log(JSON.stringify(data, null, 2))
  }
  process.exitCode = exit
}

function main() {
  const {values, positionals} = parseArgs({args, allowPositionals: true, options: {
    root: {type: 'string'}, state: {type: 'string'}, json: {type: 'boolean'},
    help: {type: 'boolean', short: 'h'}, required: {type: 'boolean'},
    start: {type: 'boolean'}, input: {type: 'string'}, apply: {type: 'string'}
  }})
  if (values.help || args.length === 0) {
    requireData(!values.required && !values.apply && !values.start && !values.input,
      'Справка не выполняет действие')
    return report(0,'help',{help})
  }
  const [action,id] = positionals
  const options = new Map([
    ['init',['apply']], ['resume',['start']], ['record',['input']],
    ['verify',[]], ['audit',['required']]
  ])
  const allowed = options.get(action)
  requireData(allowed, 'Неизвестная команда. См. --help')
  command = action
  requireData(Object.keys(values).every(key => ['root','state','json',...allowed].includes(key)),
    'Параметр неприменим к этой команде')
  const single = action === 'init' || action === 'audit'
  requireData(positionals.length === (single ? 1 : 2), 'Проверьте число аргументов')
  if (action === 'audit') {
    requireData(values.required, 'Предусмотрен только audit --required')
    command = 'audit --required'
    const owner = installedAuthority()
    const loc = location(nonempty(values.root, '--root'), values.state)
    const result = audit(loc, owner)
    scope = {work: result.id}
    return report(result.exit, result.result, result.data, result.issues)
  }
  const loc = location(nonempty(values.root, '--root'), values.state)
  if (action === 'init') {
    const plan = init(loc, values.apply)
    return report(0, 'planId' in plan ? 'preview' : 'initialized', plan)
  }
  scope = {work: identifier(id)}
  if (values.start) return report(0, 'started', start(loc,id))
  if (action === 'record') {
    const file = nonempty(values.input, '--input')
    return report(0, 'recorded', record(loc,id,readJson(file === '-' ? 0 : file)))
  }
  const {issues,data} = inspect(loc,id)
  if (action === 'resume') return report(0, 'overview', data, issues)
  return issues.length ? report(1,'blocked',data,issues) : report(0,'ready_for_review',data)
}

try {
  main()
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code ?? ''
  const exit = error instanceof Failure ? error.exit :
    code.startsWith('ERR_PARSE_ARGS') || ['ENOENT','ENOTDIR','EISDIR'].includes(code) ? 2 :
    ['EACCES','EPERM','EROFS','EEXIST','EBUSY','ERR_ACCESS_DENIED'].includes(code) ? 3 : 4
  report(exit, exit === 1 ? 'blocked' : 'error', null,
    [reason(code || 'INTERNAL',scope.work ?? '',error instanceof Error ? error.message : 'Ошибка')])
}
