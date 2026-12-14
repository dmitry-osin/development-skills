#!/usr/bin/env node
import { version } from '../core/check.js'
import { parseArgs } from 'node:util'
import { digest, Failure, identifier, nonempty, reason, requireData, type Reason } from '../core/model.js'
import { install } from '../project/install.js'
import { discover, doctor } from '../project/discover.js'
import { resolveSelection, verify, overview, status, draft, readJson, record, start } from '../project/files.js'
import { runCheck } from '../project/run.js'
import { audit, diagnose, installedAuthority } from '../project/audit.js'

const help = [
  'Development Skills ' + version,
  'devskills --version [--json]',
  'devskills [--root PATH] [--state EXTERNAL_PATH] [--json] COMMAND',
  '  doctor                  Корень, Git, доступные возможности',
  '  init [--agents codex,claude] [--apply PLAN_ID]',
  '  uninstall [--agents codex,claude] [--apply PLAN_ID]   Отключить навыки',
  '  status [ID]             Задания, история и состояние проверок',
  '  resume ID --start       Зафиксировать исходные файлы до правки',
  '  resume ID               Сравнить с исходной версией',
  '  record ID --input FILE [--author NAME]   Запись или передача контекста (- для stdin)',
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
  else if (result === 'version') console.log(version)
  else if (result === 'help') console.log(help)
  else {
    console.log(command, scope.task ?? scope.requirement ?? scope.work ?? '', result)
    for (const {code,ref,message} of reasons) console.log(code, ref, message)
    if (data) console.log(JSON.stringify(data, null, 2))
  }
  process.exitCode = exit
}

async function main() {
  const {values, positionals, tokens} = parseArgs({args, allowPositionals: true, tokens:true, options: {
    version:{type:'boolean'}, author:{type:'string'}, agents:{type:'string'}, root: {type: 'string'}, state: {type: 'string'}, json: {type: 'boolean'},
    help: {type: 'boolean', short: 'h'}, required: {type: 'boolean'},
    done:{type:'boolean'},task:{type:'string'},check:{type:'string'},profile:{type:'string'},
    repeat:{type:'boolean'},analysis:{type:'string'},
    start: {type: 'boolean'}, input: {type: 'string'}, apply: {type: 'string'}
  }})
  const supplied = tokens.filter(t=>t.kind==='option').map(t=>t.name)
  requireData(new Set(supplied).size===supplied.length,'Параметр передан несколько раз')
  if (values.version) {
    requireData(positionals.length===0 && Object.keys(values).every(k=>['version','json'].includes(k)),
      'Запрос версии выполняется отдельно')
    command = 'version'
    return report(0,'version',{version})
  }
  if (values.help || args.length === 0) {
    requireData(positionals.length===0 && Object.keys(values).every(k => ['root','state','help','json'].includes(k)),
      'Справка не выполняет действие')
    return report(0,'help',{help})
  }
  const [action,id] = positionals
  const options = new Map([
    ['doctor',[]], ['init',['apply','agents']], ['uninstall',['apply','agents']], ['resume',['start']], ['record',['input','author']], ['status',[]],
    ['verify',['task']], ['audit',['required','done']],
    ['run',['profile','check','task','repeat','analysis','apply']]
  ])
  const allowed = options.get(action)
  requireData(allowed, 'Неизвестная команда. См. --help')
  command = action
  requireData(Object.keys(values).every(key => ['root','state','json',...allowed].includes(key)),
    'Параметр неприменим к этой команде')
  const single = (action==='status' && id===undefined) || ['doctor','init','uninstall','audit'].includes(action)
  requireData(positionals.length === (single ? 1 : 2), 'Проверьте число аргументов')
  if (action === 'audit') {
    requireData(!!values.required !== !!values.done, 'Выберите --required или --done')
    if (values.done) {
      command = 'audit --done'
      const {issues,claims} = diagnose(discover(values.root,values.state).loc)
      return report(issues.length ? 1 : 0,issues.length ? 'blocked' : 'diagnostic_only',{claims},issues)
    }
    command = 'audit --required'
    const owner = installedAuthority()
    const {loc} = discover(values.root,values.state)
    const result = audit(loc, owner)
    scope = result.scope
    return report(result.exit, result.result, result.data, result.issues)
  }
  const {loc,via} = discover(values.root,values.state,action==='doctor')
  if (action==='doctor') return report(0,'diagnosis',doctor(loc,via))
  if (action === 'init' || action==='uninstall') {
    const plan = install(loc,action==='uninstall',values.agents,values.apply)
    if (plan.conflicts.length) return report(3,'blocked',plan,
      plan.conflicts.map(path=>reason('INSTALL_CONFLICT',path,'Чужой или изменённый навык')))
    return report(0, 'planId' in plan ? 'preview' : action==='init' ? 'initialized' : 'uninstalled', plan)
  }
  if (action==='status' && !id) {
    const data = status(loc)
    const conflicts = data.works.flatMap(w=>(w.issues ?? []).filter(i=>
      i.code==='HANDOFF_CONFLICT' || i.code==='RUN_CONFLICT'))
    return report(conflicts.length?3:0,conflicts.length?'conflict':'list',data,conflicts)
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
    return report(0, 'recorded', record(loc,id,readJson(file === '-' ? 0 : file),values.author))
  }
  if (action==='status') {
    const pending = draft(loc,id)
    if (pending) return report(0,'draft',pending)
  }
  const selected = resolveSelection(loc,id,values.task)
  scope = selected
  if (action==='resume' || action==='status') {
    const {issues,data} = overview(loc,selected.work,selected.task)
    const conflict = data.handoff.status==='conflict' || issues.some(i=>i.code==='RUN_CONFLICT')
    return report(conflict?3:0,conflict?'conflict':'overview',data,issues)
  }
  const {issues,data} = verify(loc,selected.work,selected.task)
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
