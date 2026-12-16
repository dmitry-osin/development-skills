#!/usr/bin/env node
import { board } from '../project/board.js'
import { importSpec } from '../project/import.js'
import { combine } from '../core/release.js'
import { version } from '../core/check.js'
import { parseArgs } from 'node:util'
import { digest, failureOf, identifier, isConflict, nonempty, reason, requireData, verdictExit, type Reason } from '../core/model.js'
import { install } from '../project/install.js'
import { gitState } from '../project/git.js'
import { diagnosis, listing, detail, draftText, section, auditText, historyText } from './display.js'
import { compact } from './diagnostics.js'
import { addFeedback, collectFeedback, feedbackSources } from '../project/feedback.js'
import { directoryAdvice, discover, doctor } from '../project/discover.js'
import { globalCodex } from '../project/global-skills.js'
import { checkStamp, config, ExclusionsChanged, storedHistory, parallel, resolveSelection, verify, overview, status, draft, readJson, record, start } from '../project/files.js'
import { runCheck } from '../project/run.js'
import { audit, diagnose, installedAuthority } from '../project/audit.js'

const help = [
  'Development Skills ' + version,
  'devskills --version [--json]',
  'devskills [--root PATH] [--state EXTERNAL_PATH] [--json] COMMAND',
  '  doctor [--brief]        Проект, Git, CLI в PATH, проектные и глобальные навыки Codex, доступ',
  '  init [--agents codex,claude] [--apply PLAN_ID]',
  '  update [--agents codex,claude] [--apply PLAN_ID]   Обновить установленные навыки',
  '  uninstall [--agents codex,claude] [--apply PLAN_ID]   Отключить навыки',
  '  status [ID] [--brief]   Сейчас и при передаче. Неполный список — ненулевой код, ошибки в data.errors (--json)',
  '    Без ID сводка доступна в data.stats. В тексте status --brief причины сгруппированы по коду.',
  '    При смене excludeDirs адресный status показывает только историю работы и возвращает код 2.',
  '    doctor и предпросмотр init показывают каталоги .idea, .godot и build без изменения исключений.',
  '    --brief группирует пути вне области и карты. Все причины доступны без --brief с --json.',
  '  resume ID --start       Зафиксировать исходные файлы до правки',
  '    ID работы не может совпадать с ID вложенной задачи. Для проверки без реализации укажите kind=verification в задаче.',
  '  resume ID [--brief]     Контекст работы или задачи. links сохраняют область, parent.verify проверяет всё требование.',
  '  resume ID --section blockers|handoff|checks    Записи блокировок, передача или непройденные проверки без истории',
  '  parallel ID ID... [--apply PLAN_ID]   Объединить начатые работы для раздельной проверки',
  '  parallel --clear [--apply PLAN_ID]   Вернуть проверку всего дерева',
  '  record ID --input FILE [--author NAME]   Запись или передача контекста (- для stdin)',
  '    Повтор defect/debt вернёт исходный recordId. Другие данные или автор для того же ID — конфликт (код 3).',
  '    Ручная проверка. BEFORE и AFTER замените снимками до и после правки, RECORD_ID — data.recordId отказа.',
  '    {"kind":"manual","snapshot":"BEFORE","observation":{"criterion":"AC-1","status":"failed","observed":"Ссылка ведёт в другой раздел"}}',
  '    {"kind":"manual","snapshot":"AFTER","afterFailure":"RECORD_ID","observation":{"criterion":"AC-1","status":"passed","observed":"Открывается нужный раздел"}}',
  '    Если key в outcomes отличается от ID критерия, передайте также observation.key даже при одной проверке.',
  '    После старта уточняйте условия в новом черновике. В goal укажите прежние ID работы, revision и ID вопроса.',
  '  run ID --profile P --check C [--task T] [--repeat] [--analysis TEXT] [--apply PLAN_ID]',
  '                         Просмотр или выполнение одной программы. Сверьте executionRoot и excludeDirs.',
  '  verify ID [--task T] [--brief]  Готовность к ревью. summary по всей области, byWork по требованиям.',
  '    Для отдельной реализации нужен вклад по карте или проверка до и после. См. data.unattributed.',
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
    help: {type: 'boolean', short: 'h'}, required: {type: 'boolean'}, section:{type:'string'},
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
    ['doctor',['brief']], ['init',['apply','agents']], ['update',['apply','agents']], ['uninstall',['apply','agents']], ['resume',['start','brief','section']], ['record',['input','author']], ['status',['brief']],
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
      requireData(values.root===undefined && values.state===undefined,
        'Укажите корни после collect. Для внешнего состояния используйте feedback collect --input FILE с массивом объектов root и state или --root PATH --state PATH feedback list')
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
      const {issues,diagnostics,...data} = diagnose(discover(values.root,values.state).loc)
      return report(verdictExit(issues),issues.length ? 'blocked' : 'diagnostic_only',data,issues,
        diagnostics.length ? ()=>auditText(data,diagnostics) : undefined)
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
    const data={...doctor(loc,via,values.brief),globalCodex:globalCodex(values.brief)}
    return report(0,'diagnosis',data,[],()=>diagnosis(data,!!values.brief))
  }
  if (action === 'init' || action==='update' || action==='uninstall') {
    const installed = install(loc,action,values.agents,values.apply)
    const plan = action==='init' && values.apply===undefined ?
      {...installed,directoryAdvice:directoryAdvice(loc,installed.projectId?config(loc):undefined)} : installed
    if (plan.conflicts.length) return report(3,'blocked',plan,
      plan.conflicts.map(path=>reason('INSTALL_CONFLICT',path,'Чужой или изменённый навык')))
    const result = action==='update' ? (plan.changes.length ? 'updated' : 'current') :
      action==='init' ? 'initialized' : 'uninstalled'
    return report(0, 'planId' in plan ? 'preview' : result, plan)
  }
  if (action==='status' && !id) {
    const git=gitState(loc)
    const data = status(loc,git)
    const conflicts = data.works.flatMap(w=>(w.issues ?? []).filter(isConflict))
    const errors=data.errors ?? []
    const exit=errors.reduce((max,e)=>Math.max(max,e.exit),conflicts.length?3:0)
    const reasons=errors.map(e=>reason(e.code,e.id,e.path+' — '+e.message))
    const result=values.brief ? {...data,works:data.works.map(w=>{
      if (!w.issues) return w
      const {reasons,fileIssues}=compact(w.issues,w.id)
      return {...w,issues:reasons,fileIssues}
    })} : data
    return report(exit,data.incomplete?'incomplete':conflicts.length?'conflict':'list',result,[...conflicts,...reasons],
      ()=>listing(doctor(loc,via,true,git,false),data,values.brief))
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
  if (values.section!==undefined)
    requireData(!values.start && !values.brief && ['blockers','handoff','checks'].includes(values.section),
      'Выберите --section blockers, handoff или checks без --start и --brief')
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
    let view:ReturnType<typeof overview>
    try { view=overview(loc,selected.work,selected.task) }
    catch (error) {
      if (action!=='status' || !(error instanceof ExclusionsChanged) || error.base.work.id!==selected.work) throw error
      const saved=storedHistory(loc,error,values.brief)
      return report(error.exit,'error',saved,[reason(error.code,selected.work,error.message)],
        ()=>historyText(saved,error.message))
    }
    const {issues,data} = view
    const conflict = issues.some(isConflict)
    if (values.section) {
      const {fileIssues,reasons}=compact(issues,id)
      return report(conflict?3:0,'section',{...section(data,values.section),fileIssues},reasons)
    }
    if (values.brief) {
      const {id,task,goal,revision,snapshot,summary,byWork,blockers,handoff,lastCheck,lastCheckCurrent,debts} = data
      const key=task ?? id
      const {fileIssues,reasons}=compact(issues,key)
      const links = ['status '+key, 'verify '+key, 'resume '+key]
      const parent=task ? {id,verify:'verify '+id} : undefined
      const tip=handoff.versions.length===1 ? handoff.versions[0] : undefined
      const common={id,task,revision,snapshot,summary,links,parent,lastCheckCurrent,
        atHandoff:data.atHandoff,fileIssues,reviewSummary:data.reviewSummary,blockerCount:blockers.length,
        changedCount:data.diff.length,sinceCount:tip?.since.length,snapshotChanged:tip?.snapshotChanged,handoffTask:tip?.task}
      const eol = data.checkoutEol
      const checkoutEol = eol && {lf:eol.lf.length,crlf:eol.crlf.length,
        hint:'Окончания строк отличаются от передачи. Ожидаемые пути см. в resume '+key+' --json, data.checkoutEol'}
      const short = {...common,goal,byWork,next:handoff.next,since:tip?.since,checkoutEol,unattributed:data.unattributed,skillChanges:data.skillChanges,parallel:data.parallel,blockers:blockers.map(b=>b.hash),
        handoff:{status:handoff.status,next:handoff.next,heads:handoff.heads},lastCheck,debts}
      const argsSize = (value:unknown)=>Buffer.byteLength(JSON.stringify(value,null,2))
      const text=action==='status' ? ()=>detail({data,issues},selected.task) : undefined
      if (argsSize([short,reasons])<12000)
        return report(conflict?3:0,'brief',short,reasons,text)
      const codes = [...new Set(issues.map(i=>i.code))]
      const next=handoff.next && handoff.next.length>360 ? handoff.next.slice(0,360)+'…' : handoff.next
      const stamp=checkStamp(lastCheck)
      const reduced={...common,next,lastStatus:stamp?.status,lastCheckTime:stamp?.time,workCount:byWork.length,checkoutEol,truncated:true,
        handoff:handoff.status,blockers:blockers.slice(0,8).map(b=>b.hash),
        issueCount:issues.length,codes,debtCount:debts.length,unattributedCount:data.unattributed.length}
      return report(conflict?3:0,'brief',reduced,argsSize([reduced,reasons])<12000 ? reasons :
        codes.map(code=>reason(code,key,'См. status '+key+' --json')),text)
    }
    return report(conflict?3:0,conflict?'conflict':'overview',data,issues,
      action==='status' ? ()=>detail({data,issues},selected.task) : undefined)
  }
  const {issues,data} = verify(loc,selected.work,selected.task)
  const {fileIssues,reasons}=compact(issues,id)
  const brief=values.brief || (fileIssues && !values.json)
  const result = brief ? {snapshot:data.snapshot,review:data.review,summary:data.summary,byWork:data.byWork,unattributed:data.unattributed,skillChanges:data.skillChanges,parallel:data.parallel,fileIssues,
    outcomes:data.outcomes.map(({work,key,status,caseResult})=>({work,key,status,caseStatus:caseResult?.status}))} : data
  return report(verdictExit(issues),issues.length?'blocked':'ready_for_review',result,brief?reasons:issues)
}

try {
  await main()
} catch (error) {
  const {code,exit,message}=failureOf(error)
  report(exit, exit === 1 ? 'blocked' : 'error', null,
    [reason(code,scope.work ?? '',message)])
}
