#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { digest, Failure, identifier, nonempty, reason, requireData, type Reason } from '../core/model.js'
import { init, resolveSelection, verify, location, readJson, record, start } from '../project/files.js'
import { runCheck } from '../project/run.js'
import { audit, diagnose, installedAuthority } from '../project/audit.js'

const help = [
  'Development Skills • этап 2, проверки по задачам',
  'devskills --root PATH [--state EXTERNAL_PATH] [--json] COMMAND',
  '  init [--apply PLAN_ID]   Просмотр или создание конфигурации',
  '  resume ID --start       Зафиксировать исходные файлы до правки',
  '  resume ID               Сравнить с исходной версией',
  '  record ID --input FILE  Записать наблюдение, ревью, дефект, долг или статус (- для stdin)',
  '  run ID --profile P --check C [--task T] [--repeat] [--analysis TEXT] [--apply PLAN_ID]',
  '                         Просмотр или выполнение одной программы',
  '  verify ID [--task T]    Только готовность к ревью',
  '  audit --done            Диагностика локальных заявлений',
  '  audit --required        Только в независимой установке владельца',
  'Коды: 0 успех операции, 1 условия не выполнены, 2 ввод, 3 окружение, 4 ошибка.',
].join('\n')

const args = process.argv.slice(2)
let command = 'cli'
let scope: {work?:string,task?:string,requirement?:string} = {}
function report(exit: number, result: string, data: unknown, reasons: Reason[] = []) {
  reasons.sort((a,b) => a.ref.localeCompare(b.ref) || a.code.localeCompare(b.code))
  const payload = {schemaVersion: 1, command, scope, result, reasons, data}
  if (args.includes('--json')) console.log(JSON.stringify(payload))
  else if (result === 'help') console.log(help)
  else {
    console.log(command, scope.task ?? scope.requirement ?? scope.work ?? '', result)
    for (const {code,ref,message} of reasons) console.log(code, ref, message)
    if (data) console.log(JSON.stringify(data, null, 2))
  }
  process.exitCode = exit
}

async function main() {
  const {values, positionals} = parseArgs({args, allowPositionals: true, options: {
    root: {type: 'string'}, state: {type: 'string'}, json: {type: 'boolean'},
    help: {type: 'boolean', short: 'h'}, required: {type: 'boolean'},
    done:{type:'boolean'},task:{type:'string'},check:{type:'string'},profile:{type:'string'},
    repeat:{type:'boolean'},analysis:{type:'string'},
    start: {type: 'boolean'}, input: {type: 'string'}, apply: {type: 'string'}
  }})
  if (values.help || args.length === 0) {
    requireData(Object.keys(values).every(k => ['root','state','help','json'].includes(k)),
      'Справка не выполняет действие')
    return report(0,'help',{help})
  }
  const [action,id] = positionals
  const options = new Map([
    ['init',['apply']], ['resume',['start']], ['record',['input']],
    ['verify',['task']], ['audit',['required','done']],
    ['run',['profile','check','task','repeat','analysis','apply']]
  ])
  const allowed = options.get(action)
  requireData(allowed, 'Неизвестная команда. См. --help')
  command = action
  requireData(Object.keys(values).every(key => ['root','state','json',...allowed].includes(key)),
    'Параметр неприменим к этой команде')
  const single = action === 'init' || action === 'audit'
  requireData(positionals.length === (single ? 1 : 2), 'Проверьте число аргументов')
  if (action === 'audit') {
    requireData(!!values.required !== !!values.done, 'Выберите --required или --done')
    if (values.done) {
      command = 'audit --done'
      const {issues,claims} = diagnose(location(nonempty(values.root,'--root'),values.state))
      return report(issues.length ? 1 : 0,issues.length ? 'blocked' : 'diagnostic_only',{claims},issues)
    }
    command = 'audit --required'
    const owner = installedAuthority()
    const loc = location(nonempty(values.root, '--root'), values.state)
    const result = audit(loc, owner)
    scope = result.scope
    return report(result.exit, result.result, result.data, result.issues)
  }
  const loc = location(nonempty(values.root, '--root'), values.state)
  if (action === 'init') {
    const plan = init(loc, values.apply)
    return report(0, 'planId' in plan ? 'preview' : 'initialized', plan)
  }
  scope = {work:identifier(id),task:values.task}
  if (action === 'run') {
    const attempt = await runCheck(loc,id,values)
    if ('planId' in attempt) return report(0,'preview',attempt)
    const ok = attempt.status === 'passed'
    return report(ok ? 0 : ['error','unavailable'].includes(attempt.status) ? 3 : 1,
      attempt.status,{attempt,hash:digest(attempt)},ok ? [] :
        [reason(attempt.status.toUpperCase(),attempt.runId,attempt.detail)])
  }
  if (values.start) return report(0, 'started', start(loc,id))
  if (action === 'record') {
    const file = nonempty(values.input, '--input')
    return report(0, 'recorded', record(loc,id,readJson(file === '-' ? 0 : file)))
  }
  const selected = action === 'verify' ? resolveSelection(loc,id,values.task) : {work:id}
  scope = selected
  const {issues,data} = verify(loc,selected.work,selected.task)
  if (action === 'resume') return report(0, 'overview', data, issues)
  return issues.length ? report(1,'blocked',data,issues) : report(0,'ready_for_review',data)
}

try {
  await main()
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code ?? ''
  const exit = error instanceof Failure ? error.exit :
    code.startsWith('ERR_PARSE_ARGS') || ['ENOENT','ENOTDIR','EISDIR'].includes(code) ? 2 :
    ['EACCES','EPERM','EROFS','EEXIST','EBUSY','ERR_ACCESS_DENIED'].includes(code) ? 3 : 4
  report(exit, exit === 1 ? 'blocked' : 'error', null,
    [reason(code || 'INTERNAL',scope.work ?? '',error instanceof Error ? error.message : 'Ошибка')])
}
