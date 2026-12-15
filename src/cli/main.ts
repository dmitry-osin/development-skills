#!/usr/bin/env node
import { board } from '../project/board.js'
import { importSpec } from '../project/import.js'
import { combine } from '../core/release.js'
import { version } from '../core/check.js'
import { parseArgs } from 'node:util'
import { digest, Failure, identifier, nonempty, reason, requireData, type Reason } from '../core/model.js'
import { install } from '../project/install.js'
import { gitState } from '../project/git.js'
import { diagnosis, listing, detail, draftText } from './display.js'
import { addFeedback, collectFeedback, feedbackSources } from '../project/feedback.js'
import { discover, doctor } from '../project/discover.js'
import { parallel, resolveSelection, verify, overview, status, draft, readJson, record, start } from '../project/files.js'
import { runCheck } from '../project/run.js'
import { audit, diagnose, installedAuthority } from '../project/audit.js'

const help = [
  'Development Skills ' + version,
  'devskills --version [--json]',
  'devskills [--root PATH] [--state EXTERNAL_PATH] [--json] COMMAND',
  '  doctor [--brief]        Проект, Git, CLI в PATH, навыки и доступ',
  '  init [--agents codex,claude] [--apply PLAN_ID]',
  '  update [--agents codex,claude] [--apply PLAN_ID]   Обновить установленные навыки',
  '  uninstall [--agents codex,claude] [--apply PLAN_ID]   Отключить навыки',
  '  status [ID]             Сводка работ или детали одной работы. История с --json',
  '  resume ID --start       Зафиксировать исходные файлы до правки',
  '  resume ID [--brief]     Сравнить с исходной версией',
  '  parallel ID ID... [--apply PLAN_ID]   Объединить начатые работы для раздельной проверки',
  '  parallel --clear [--apply PLAN_ID]   Вернуть проверку всего дерева',
  '  record ID --input FILE [--author NAME]   Запись или передача контекста (- для stdin)',
  '  run ID --profile P --check C [--task T] [--repeat] [--analysis TEXT] [--apply PLAN_ID]',
  '                         Просмотр или выполнение одной программы',
  '  verify ID [--task T] [--brief]  Только готовность к ревью',
  '  audit --done            Диагностика локальных заявлений',
  '  audit --required        Только в независимой установке владельца',
  '  feedback add --input FILE  Замечание об инструменте (- для stdin)',
  '    JSON: title, severity (critical/high/medium/low), observed, impact, reproduction, expected',
  '    Дополнительно: work, task, workaround',
  '  feedback list [--brief]    Замечания этого проекта',
  '  feedback collect ROOT... [--brief]   Сводка указанных проектов',
  '  feedback collect --input FILE [--brief]   Список root и необязательных state',
  '  board ID --cli FILE --input FILE [--apply PLAN_ID]   Связать с Backlog.md',
  '  import --input FILE [--apply PLAN_ID]  Черновики Spec Kit или OpenSpec',
  '  release --input FILE    Сводка стендов одной сборки без приёмки',
  'Коды: 0 успех операции, 1 условия не выполнены, 2 ввод, 3 окружение, 4 ошибка.',
].join('\n')

const args = process.argv.slice(2)
let command = 'cli'
let scope: {work?:string,task?:string,requirement?:string} = {}
function report(exit: number, result: string, data: unknown, reasons: Reason[] = [], text?:()=>string) {
  reasons.sort((a,b) => a.ref.localeCompare(b.ref) || a.code.localeCompare(b.code))
  const payload = {schemaVersion: 1, command, scope, result, reasons, data}
  if (args.includes('--json')) console.log(JSON.stringify(payload))
  else if (text) console.log(text())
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
    cli:{type:'string'}, brief:{type:'boolean'}, version:{type:'boolean'}, author:{type:'string'}, agents:{type:'string'}, root: {type: 'string'}, state: {type: 'string'}, json: {type: 'boolean'},
    help: {type: 'boolean', short: 'h'}, required: {type: 'boolean'},
    done:{type:'boolean'},task:{type:'string'},check:{type:'string'},profile:{type:'string'},
    repeat:{type:'boolean'},analysis:{type:'string'},
    start: {type: 'boolean'}, clear:{type:'boolean'}, input: {type: 'string'}, apply: {type: 'string'}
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
    ['doctor',['brief']], ['init',['apply','agents']], ['update',['apply','agents']], ['uninstall',['apply','agents']], ['resume',['start','brief']], ['record',['input','author']], ['status',[]],
    ['board',['cli','input','apply']],['import',['input','apply']],['release',['input']],
    ['verify',['task','brief']], ['audit',['required','done']], ['feedback',['input','brief']],
    ['parallel',['clear','apply']],
    ['run',['profile','check','task','repeat','analysis','apply']]
  ])
  const allowed = options.get(action)
  requireData(allowed, 'Неизвестная команда. См. --help')
  command = action
  requireData(Object.keys(values).every(key => ['root','state','json',...allowed].includes(key)),
    'Параметр неприменим к этой команде')
  const single = (action==='status' && id===undefined) || ['doctor','init','update','uninstall','audit','import','release'].includes(action)
  function input() {
    const file = nonempty(values.input,'--input')
    return readJson(file==='-'?0:file)
  }
  if (action==='parallel') {
    const data=parallel(discover(values.root,values.state).loc,positionals.slice(1),!!values.clear,values.apply)
    return report(0,values.apply===undefined?'preview':values.clear?'cleared':'configured',data)
  }
  if (action==='feedback') {
    if (id==='collect') {
      requireData(values.root===undefined && values.state===undefined,'Передавайте проекты явно после collect')
      const roots = positionals.slice(2)
      requireData((values.input!==undefined)!==(roots.length>0),'Укажите каталоги проектов или --input FILE')
      const sources = feedbackSources(roots.length ? roots.map(root=>({root})) : input())
      return report(0,'collected',collectFeedback(sources,values.brief))
    }
    requireData(positionals.length===2 && (id==='add' || id==='list'),'Ожидается feedback add, list или collect')
    const {loc} = discover(values.root,values.state)
    if (id==='list') {
      requireData(values.input===undefined,'Список не требует --input')
      return report(0,'list',collectFeedback([loc],values.brief))
    }
    requireData(!values.brief,'Краткий режим доступен при чтении')
    const entry = addFeedback(loc,input())
    return report(0,entry.duplicate?'duplicate':'recorded',entry)
  }
  requireData(positionals.length === (single ? 1 : 2), 'Проверьте число аргументов')
  if (action==='release') {
    requireData(!values.root && !values.state,'Сводка использует только входной манифест и отчёты')
    const {issues,data} = combine(input())
    return report(issues.length?1:0,issues.length?'blocked':'coverage_only',data,issues)
  }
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
  if (action==='import') {
    const plan = importSpec(loc,input(),values.apply)
    if (plan.issues.length) return report(1,'conflict',plan,plan.issues.map(i=>reason(i.code,i.id,i.key)))
    return report(0,values.apply===undefined?'preview':'imported',plan)
  }
  if (action==='board') {
    scope = {work:identifier(id)}
    const plan = board(loc,id,nonempty(values.cli,'--cli'),input(),values.apply)
    return report(0,values.apply===undefined?'preview':'linked',plan)
  }
  if (action==='doctor') {
    const data=doctor(loc,via,values.brief)
    return report(0,'diagnosis',data,[],()=>diagnosis(data,!!values.brief))
  }
  if (action === 'init' || action==='update' || action==='uninstall') {
    const plan = install(loc,action,values.agents,values.apply)
    if (plan.conflicts.length) return report(3,'blocked',plan,
      plan.conflicts.map(path=>reason('INSTALL_CONFLICT',path,'Чужой или изменённый навык')))
    const result = action==='update' ? (plan.changes.length ? 'updated' : 'current') :
      action==='init' ? 'initialized' : 'uninstalled'
    return report(0, 'planId' in plan ? 'preview' : result, plan)
  }
  if (action==='status' && !id) {
    const git=gitState(loc)
    const data = status(loc,git)
    const conflicts = data.works.flatMap(w=>(w.issues ?? []).filter(i=>
      i.code==='HANDOFF_CONFLICT' || i.code==='RUN_CONFLICT'))
    return report(conflicts.length?3:0,conflicts.length?'conflict':'list',data,conflicts,
      ()=>listing(doctor(loc,via,true,git),data))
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
  requireData(!(values.start && values.brief),'Краткий контекст доступен после начала работы')
  if (values.start) return report(0, 'started', start(loc,id))
  if (action === 'record') {
    return report(0, 'recorded', record(loc,id,input(),values.author))
  }
  if (action==='status') {
    const pending = draft(loc,id)
    if (pending) return report(0,'draft',pending,[],()=>draftText(pending))
  }
  const selected = resolveSelection(loc,id,values.task)
  scope = selected
  if (action==='resume' || action==='status') {
    const {issues,data} = overview(loc,selected.work,selected.task)
    const conflict = data.handoff.status==='conflict' || issues.some(i=>i.code==='RUN_CONFLICT')
    if (values.brief) {
      const {id,goal,snapshot,summary,blockers,handoff,lastCheck,debts} = data
      const links = ['status '+id, 'verify '+id, 'resume '+id]
      const eol = data.checkoutEol
      const checkoutEol = eol && {lf:eol.lf.length,crlf:eol.crlf.length,
        hint:'Окончания строк отличаются от передачи. Ожидаемые пути см. в resume '+id+' --json, data.checkoutEol'}
      const short = {id,goal,snapshot,summary,links,checkoutEol,skillChanges:data.skillChanges,parallel:data.parallel,blockers:blockers.map(b=>b.hash),
        handoff:{status:handoff.status,next:handoff.next},lastCheck,debts}
      const argsSize = (value:unknown)=>Buffer.byteLength(JSON.stringify(value,null,2))
      if (argsSize([short,issues])<12000)
        return report(conflict?3:0,'brief',short,issues)
      const codes = [...new Set(issues.map(i=>i.code))]
      return report(conflict?3:0,'brief',{id,snapshot,summary,links,checkoutEol,truncated:true,
        handoff:handoff.status,blockers:blockers.slice(0,8).map(b=>b.hash),
        blockerCount:blockers.length,issueCount:issues.length,codes,debtCount:debts.length},
        codes.map(code=>reason(code,id,'См. status '+id)))
    }
    return report(conflict?3:0,conflict?'conflict':'overview',data,issues,
      action==='status' ? ()=>detail({data,issues},selected.task) : undefined)
  }
  const {issues,data} = verify(loc,selected.work,selected.task)
  const result = values.brief ? {snapshot:data.snapshot,review:data.review,summary:data.summary,skillChanges:data.skillChanges,parallel:data.parallel,
    outcomes:data.outcomes.map(({key,status,caseResult})=>({key,status,caseStatus:caseResult?.status}))} : data
  return issues.length ? report(1,'blocked',result,issues) : report(0,'ready_for_review',result)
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
