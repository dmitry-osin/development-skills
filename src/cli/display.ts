import { basename } from 'node:path'
import { compact } from './diagnostics.js'
import type { doctor } from '../project/discover.js'
import type { globalCodex } from '../project/global-skills.js'
import { checkStamp, type draft, type overview, type status, type storedHistory } from '../project/files.js'
import { isConflict, type Reason } from '../core/model.js'

type Diagnosis = ReturnType<typeof doctor>
type Overview = ReturnType<typeof overview>
type List = ReturnType<typeof status>
type Summary = Overview['data']['summary']

// Project a verified scope. Never infer a pass or reuse evidence across work IDs.
export function section(data:Overview['data'],name:string) {
  const {id,task,snapshot,summary,reviewSummary,blockers,handoff}=data
  const common={id,task,snapshot,summary,atHandoff:data.atHandoff,reviewSummary,blockerCount:blockers.length}
  if (name==='blockers') return {...common,blockers}
  if (name==='handoff') {
    const versions=handoff.versions.map(({since,runs,git,...tip})=>
      ({...tip,sinceCount:since.length,runCount:runs.length}))
    return {...common,handoff:{...handoff,versions}}
  }
  const manual=[]
  type Item={key:string,task:string,status:string,criterion:string,case?:string}
  const commands=new Map<string,{work:string,profile:string,check:string,items:Item[]}>()
  for (const o of data.outcomes) {
    if (o.status==='passed') continue
    const {work,key,task,status,criterion}=o
    if (o.type==='manual') {
      manual.push({work,key,task,status,criterion,procedure:o.procedure,artifact:o.artifact})
      continue
    }
    const profile=o.profile!,check=o.check!
    const group=[work,profile,check].join('/')
    if (!commands.has(group)) commands.set(group,{work,profile,check,items:[]})
    commands.get(group)!.items.push({key,task,status,criterion,case:o.case})
  }
  return {...common,manual,commands:[...commands.values()]}
}

// Keep project-provided text on a single terminal line.
function line(text:string) {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g,' ').replace(/\s+/g,' ').trim()
}

function header(d:Diagnosis) {
  const lines=['Development Skills '+d.version+'  ·  '+line(basename(d.root) || d.root)]
  const g=d.git
  if (g?.available) {
    const n='counts' in g ? g.counts : {staged:g.staged.length,unstaged:g.unstaged.length,
      untracked:g.untracked.length,conflicts:g.conflicts.length,lineEndings:g.lineEndings.length}
    const branch=line(g.branch ?? 'detached HEAD')+'  '+(g.head?.slice(0,7) ?? 'без коммитов')
    const summary=n.staged || n.unstaged || n.untracked || n.conflicts ?
      'в индексе '+n.staged+', вне индекса '+n.unstaged+', новых '+n.untracked+', конфликтов '+n.conflicts :
      'нет изменений'
    lines.push((d.external?'Git  ':'Git (без .devskills)  ')+branch+'  ·  '+summary)
  } else lines.push(g ? 'Git  данные недоступны' : 'Git  репозиторий не найден')
  const kit=d.skills
  const names=kit.agents.map(agent=>{
    const rows=kit.resources.filter(r=>r.agent===agent)
    const label=agent==='codex'?'Codex':'Claude Code'
    return label+' '+rows.filter(r=>r.status==='current' && r.version===d.version).length+'/'+rows.length
  })
  const note=kit.status==='conflict' ? '  ·  конфликт, проверьте файлы' :
    kit.status==='update_available' ? '  ·  доступно обновление (update)' : ''
  lines.push('Навыки проекта  '+(names.join(', ') || (d.external?'внешнее состояние':'не установлены'))+note)
  return lines
}

export function diagnosis(d:Diagnosis & {globalCodex:ReturnType<typeof globalCodex>},brief:boolean) {
  const lines=header(d)
  const global=d.globalCodex
  const matched=global.resources.filter(r=>r.status==='current').length
  const mismatches=[...new Set(global.resources.filter(r=>r.status!=='current')
    .map(r=>r.status==='version_mismatch' ? 'версия '+r.version : r.status))]
  lines.push('Codex (пользователь)  '+(global.status==='not_installed' ? 'навыки не найдены' :
    matched+'/'+global.resources.length+(global.status==='current' ? '  ·  '+d.version :
      '  ·  '+mismatches.join(', ')+(brief ? '  ·  см. doctor' : ''))))
  const yes=(value:boolean)=>value?'да':'нет'
  const {tools,capabilities:c}=d
  lines.push('CLI в PATH  Git '+yes(tools.git)+'  ·  Codex '+yes(tools.codexCli)+
    '  ·  Claude Code '+yes(tools.claudeCli)+'  ·  Backlog '+yes(tools.backlog))
  if (!tools.codexCli) lines.push('Codex Desktop проверкой PATH не определяется.')
  if (!d.initialized) lines.push(d.occupied?'Каталог состояния занят':c.explicitRootRequired?
    'Укажите корень через --root':'Проект не подключён. Просмотрите init.')
  else lines.push('Доступ  чтение '+yes(c.read)+'  ·  запись '+yes(c.record)+'  ·  запуск '+yes(c.run)+
    '  ·  установка навыков '+yes(c.skills))
  const advice=d.directoryAdvice
  if (advice) {
    if (advice.excludeDirs.length) lines.push('Исключены  '+advice.excludeDirs.map(line).join(', '))
    for (const dir of advice.directories)
      if (dir.status!=='excluded') lines.push(dir.path+'  '+dir.message)
    if (!brief || !d.initialized || advice.excludeDirs.length || advice.directories.length) lines.push(advice.notice)
  }
  if (!brief) lines.push('Проект  '+line(d.root))
  if (!brief || d.external) lines.push('Данные  '+line(d.state))
  if (!brief) {
    for (const dir of global.roots) lines.push('Глобальные навыки Codex  '+line(dir))
    for (const r of global.resources)
      lines.push('  '+r.root+' / devskills-'+r.skill+'  '+r.status+'  '+(r.version ?? '—')+
        (r.resolved && r.resolved!==r.path ? '  →  '+line(r.resolved) : ''))
    const g=d.git
    if (g?.available) {
      const eol='counts' in g ? g.counts.lineEndings : g.lineEndings.length
      if (eol) lines.push('Файлов с отличиями только LF/CRLF от индекса  '+eol)
    }
    for (const r of d.skills.resources)
      lines.push('  '+r.agent+' / '+r.skill+'  '+r.status+'  '+line(r.version ?? 'без версии')+
        (r.status==='current' && r.version!==d.version ? '  ·  обновите реестр' : ''))
  } else if (d.skills.status==='conflict') lines.push('Подробности  doctor')
  return lines.join('\n')
}

function state(summary:Summary,issues:Reason[]) {
  if (issues.some(isConflict)) return 'Конфликт'
  if (issues.length || !summary.total || summary.passed!==summary.total) return 'Заблокировано'
  return 'Готово к ревью'
}

function table(rows:string[][]) {
  const widths=rows[0].map((_,i)=>rows.reduce((width,row)=>Math.max(width,row[i].length),0))
  return rows.map(row=>row.map((v,i)=>i===row.length-1 ? v : v.padEnd(widths[i])).join('  ')).join('\n')
}

const progress=(s:Pick<Summary,'passed'|'total'>)=>s.passed+'/'+s.total
function fileLines(files:ReturnType<typeof compact>['fileIssues']) {
  if (!files) return []
  const lines=['Пути вне области или карты  '+files.paths+'  ·  '+
    Object.entries(files.counts).map(([code,n])=>code+' '+n).join(', ')]
  for (const g of files.groups)
    lines.push('  '+line(g.path)+'  '+g.count+(g.codes.length===Object.keys(files.counts).length?'':'  '+g.codes.join(', ')))
  if (files.other) lines.push('  Другие пути  '+files.other)
  return lines
}
export function auditText(data:{summary:Summary},rows:{work:string,task:string,issues:Reason[]}[]) {
  const groups=new Map<string,{label:string,tasks:Set<string>}>()
  for (const {work,task,issues} of rows) {
    const {rest,fileIssues,paths}=compact(issues,work)
    if (fileIssues) {
      // The top groups can look identical even when the underlying files differ.
      const key=JSON.stringify([work,[...paths].map(([path,codes])=>[path,[...codes].sort()])])
      const group=groups.get(key) ?? {label:work+'  '+fileLines(fileIssues).join('\n'),tasks:new Set<string>()}
      group.tasks.add(task)
      groups.set(key,group)
    }
    for (const {code,ref,message} of rest) {
      // Only remove the dependency path for obligation-level diagnostics.
      const detail=['STALE','MISSING_OBSERVATION','PENDING','UNAVAILABLE','FAILED','DUPLICATE','MISSING_ARTIFACT'].includes(code)
        ? message.replace(/^[\w-]+(?: → [\w-]+)* — /,'') : message
      const key=JSON.stringify([work,code,ref,detail])
      const group=groups.get(key) ?? {label:line([work,code,ref,detail].join(' ')),tasks:new Set<string>()}
      group.tasks.add(task)
      groups.set(key,group)
    }
  }
  const lines=['audit --done  '+(groups.size?'blocked':'diagnostic_only')+'  ·  Проверки '+progress(data.summary)+
    '  ·  Заявлений '+rows.length]
  lines.push('Область  '+rows.map(r=>r.work+'/'+r.task).sort().join(', '))
  for (const {label,tasks} of [...groups.values()].sort((a,b)=>a.label.localeCompare(b.label)))
    lines.push(label+'  ['+[...tasks].sort().join(', ')+']')
  lines.push('Заявления и полные цепочки причин  audit --done --json')
  return lines.join('\n')
}
const breakdown=(rows:Overview['data']['byWork'])=>rows.map(r=>r.work+' '+progress(r.summary)).join('  ·  ')
const context:Record<string,string>={current:'Актуален',git_changed:'Изменился Git',
  changed:'Изменён',missing:'Нет передачи',conflict:'Конфликт'}

function statsLine(stats:List['stats']) {
  if (!('works' in stats)) return 'Статистика недоступна. Нет читаемых работ.'
  const {works,checks,records,runs}=stats
  return (stats.complete?'Итого':'Частично')+'  Начато '+works.started+' · Черновики '+works.drafts+
    ' · Проверки '+progress(checks)+' · Устарело '+(checks.counts.stale ?? 0)+' · Ожидают '+(checks.counts.pending ?? 0)+
    ' · Без передачи '+works.withoutHandoff+' · Без записи ревью '+works.withoutReview+
    ' · Наблюдения '+records.manual+' · Запуски '+runs.total+' (повторные '+runs.repeated+')'
}

export function listing(d:Diagnosis,data:List,brief=false) {
  const lines=header(d)
  if (data.errors) {
    lines.push('','Неполный список. Итоги только по доступным работам.')
    for (const e of data.errors)
      lines.push(line(e.id)+'  '+e.code+'  '+line(e.path)+'  '+line(e.message))
  }
  lines.push('',statsLine(data.stats))
  if (!data.works.length) return (data.incomplete ? lines : [...lines,'','Работ пока нет.']).join('\n')
  const rows=[['ID','Сейчас','Состояние','Контекст','При передаче','Последняя проверка']]
  const notes:string[]=[]
  const byCode=new Map<string,string[]>()
  const groups=new Set<string>()
  let blocked=0,debts=0,overdue=0
  for (const w of data.works) {
    if (!w.summary) {
      rows.push([w.id,'—','Черновик','—','—','—'])
      continue
    }
    const past=w.atHandoff?progress(w.atHandoff):w.handoff==='missing'?'—':'н/д'
    const last=w.lastCheck?w.lastCheck.status+(w.lastCheckCurrent?'':brief?'*':' (другой снимок)'):'—'
    const info=brief && w.snapshotChanged?'Снимок изменён':context[w.handoff]
    rows.push([w.id,progress(w.summary),state(w.summary,w.issues),info,past,last])
    if (w.byWork.length>1) notes.push(w.id+'  По требованиям  '+breakdown(w.byWork))
    if (w.parallel) groups.add(w.parallel.id)
    if (w.unattributed.length) notes.push(w.id+'  Вклад не подтверждён отдельно для '+w.unattributed.join(', '))
    debts+=w.debts.length
    overdue+=w.debts.filter(b=>b.overdue).length
    if (w.issues.length) {
      blocked++
      const codes=new Set(w.issues.map(i=>i.code))
      if (!brief) notes.push(w.id+'  '+[...codes].join(', '))
      else for (const code of codes) {
        const ids=byCode.get(code) ?? []
        ids.push(w.id)
        byCode.set(code,ids)
      }
    }
  }
  // Merge only identical lists of work IDs. Keep each code and its exact scope.
  const scopes=new Map<string,string[]>()
  for (const code of [...byCode.keys()].sort()) {
    const ids=byCode.get(code)!.join(', ')
    const codes=scopes.get(ids) ?? []
    codes.push(code)
    scopes.set(ids,codes)
  }
  for (const [ids,codes] of scopes) notes.push(codes.join(', ')+'  '+ids)
  if (brief && data.works.some(w=>w.lastCheckCurrent===false))
    notes.push('* Последняя проверка относится к другому снимку.')
  if (data.works.some(w=>w.summary && w.handoff!=='missing' && !w.atHandoff))
    notes.push('н/д  Нет однозначной сводки при передаче.')
  lines.push('',table(rows),'','Заблокировано работ  '+blocked+'  ·  Долги  '+debts+
    (overdue?' (просрочено '+overdue+')':'')+'  ·  Параллельные группы  '+groups.size,...notes)
  if (data.works.some(w=>w.handoff==='git_changed'))
    lines.push('«Изменился Git» означает, что снимок работы и результаты ревью сохранились.')
  lines.push('Подробности  status ID')
  return lines.join('\n')
}

export function historyText(d:ReturnType<typeof storedHistory>,message:string) {
  const dirs=(paths:string[])=>paths.map(line).join(', ') || 'нет'
  const lines=[d.id+'  ·  Только история работы. Текущая оценка недоступна.',line(d.goal),
    'INVALID_DATA  '+message,'Исключения в базе  '+dirs(d.excludeDirs),
    'Исключения сейчас  '+dirs(d.currentExcludeDirs),'Записей  '+d.recordCount+'  ·  Запусков  '+d.runCount]
  if (d.latestRecord) lines.push('Последняя запись  '+line(d.latestRecord))
  if (d.next) lines.push('Из прежней передачи  '+line(d.next))
  else lines.push(d.heads.length?'Конфликт передач':'Нет передачи')
  lines.push('Сохранённые данные  status '+d.id+' --json',
    'При новых условиях согласуйте отдельную работу и повторите проверки.')
  return lines.join('\n')
}

export function draftText(work:NonNullable<ReturnType<typeof draft>>) {
  return [work.id+'  ·  Черновик',line(work.goal),'Критерии  '+work.criteria.length+
    '  ·  Открытые вопросы  '+work.openQuestions.length].join('\n')
}

export function detail(view:Overview,task?:string) {
  const {data:d,issues}=view
  const h=d.handoff
  const lines=[d.id+(task?' / '+task:'')+'  ·  '+state(d.summary,issues)+'  ·  Проверки '+progress(d.summary),
    line(d.goal),'Контекст  '+context[h.status]+' ('+h.status+')']
  if (d.atHandoff) lines.push('Проверки при передаче  '+progress(d.atHandoff)+'  ·  Сейчас  '+progress(d.summary))
  else if (h.versions.length) lines.push('Нет однозначной сводки проверок при передаче для этой области.')
  if (d.byWork.length>1) lines.push('По требованиям  '+breakdown(d.byWork))
  if (d.reviewSummary.total) lines.push('Ревью на текущем снимке  '+d.reviewSummary.current+'/'+d.reviewSummary.total+
    '  ·  Сохранено замечаний  '+d.reviewSummary.findings)
  else lines.push('Нет сохранённого ревью.')
  if (d.blockers.length) lines.push('Подробности блокировок  resume '+(task ?? d.id)+' --section blockers')
  if (task) lines.push('Проверить задачу  verify '+task+'  ·  Всё требование  verify '+d.id)
  const last=checkStamp(d.lastCheck)
  lines.push(last?'Последняя проверка  '+last.kind+'  '+last.status+'  '+line(last.time):'Нет записей проверок для этой области работы.')
  if (d.lastCheckCurrent===false) lines.push('Последняя проверка относится к другому снимку.')
  const only=h.versions.length===1 ? h.versions[0] : undefined
  lines.push('Изменено файлов от базы  '+d.diff.length+(only?'  ·  С передачи  '+only.since.length:''))
  const checked=d.lastCheck && 'entry' in d.lastCheck && d.lastCheck.entry.kind==='manual' ?
    d.lastCheck.entry.snapshot : d.lastCheck?.snapshot
  if (last && d.lastCheckCurrent===false && (!only || only.snapshot!==checked))
    lines.push('Сравнение с последней проверкой недоступно. Точный список изменений после неё неизвестен.')
  if (h.status==='git_changed') {
    const before=h.versions[0].git, now=d.git
    const changes:string[]=[]
    if (before?.available && now?.available) {
      if (before.branch!==now.branch) changes.push('ветка '+(before.branch ?? 'detached HEAD')+' → '+(now.branch ?? 'detached HEAD'))
      if (before.head!==now.head) changes.push('HEAD '+(before.head?.slice(0,7) ?? '—')+' → '+(now.head?.slice(0,7) ?? '—'))
      if (before.index!==now.index) changes.push('изменён индекс')
      if (now.conflicts.length) changes.push('конфликтов Git '+now.conflicts.length)
      if (!changes.length) changes.push('изменились данные рабочего дерева')
    } else changes.push('изменилась доступность данных Git')
    lines.push(line(changes.join(', ')), 'Снимок работы и результаты ревью сохранились.')
  }
  if (h.status==='changed') {
    const tip=h.versions[0]
    if (tip.snapshotChanged) lines.push('Изменился снимок работы.')
    else if (tip.reviewChanged) lines.push('Изменились данные ревью или проверок.')
    if (tip.missingRuns.length) lines.push('Утрачено запусков  '+tip.missingRuns.length)
  }
  if (d.parallel) lines.push('Параллельно  '+d.parallel.peers.join(', ')+'  ·  Изменений соседних работ '+d.parallel.foreign.length)
  if (d.skillChanges.length) lines.push('Обновлено файлов навыков  '+d.skillChanges.length)
  if (d.unattributed.length) lines.push('Вклад не подтверждён отдельно для '+d.unattributed.join(', '))
  const {rest,fileIssues}=compact(issues,task ?? d.id)
  for (const issue of rest.slice(0,8)) lines.push(issue.code+'  '+line(issue.ref)+'  '+line(issue.message))
  if (rest.length>8) lines.push('Ещё причин  '+(rest.length-8))
  lines.push(...fileLines(fileIssues))
  for (const debt of d.debts) lines.push('Долг  '+debt.id+(debt.overdue?' (просрочен)':'')+'  '+line(debt.reason))
  if (h.next) lines.push('Следующий шаг из передачи '+(h.versions[0].task ?? d.id)+'  '+line(h.next))
  lines.push('История и проверки  status '+(task ?? d.id)+' --json')
  return lines.join('\n')
}
