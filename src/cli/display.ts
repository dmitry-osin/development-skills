import { basename } from 'node:path'
import type { doctor } from '../project/discover.js'
import type { draft, overview, status } from '../project/files.js'
import { isConflict, type Reason } from '../core/model.js'

type Diagnosis = ReturnType<typeof doctor>
type Overview = ReturnType<typeof overview>
type List = ReturnType<typeof status>
type Summary = Overview['data']['summary']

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
  lines.push('Навыки  '+(names.join(', ') || (d.external?'внешнее состояние':'не установлены'))+note)
  return lines
}

export function diagnosis(d:Diagnosis,brief:boolean) {
  const lines=header(d)
  const yes=(value:boolean)=>value?'да':'нет'
  const {tools,capabilities:c}=d
  lines.push('CLI в PATH  Git '+yes(tools.git)+'  ·  Codex '+yes(tools.codexCli)+
    '  ·  Claude Code '+yes(tools.claudeCli)+'  ·  Backlog '+yes(tools.backlog))
  if (!tools.codexCli) lines.push('Codex Desktop проверкой PATH не определяется.')
  if (!d.initialized) lines.push(d.occupied?'Каталог состояния занят':c.explicitRootRequired?
    'Укажите корень через --root':'Проект не подключён. Просмотрите init.')
  else lines.push('Доступ  чтение '+yes(c.read)+'  ·  запись '+yes(c.record)+'  ·  запуск '+yes(c.run)+
    '  ·  установка навыков '+yes(c.skills))
  if (!brief) lines.push('Проект  '+line(d.root))
  if (!brief || d.external) lines.push('Данные  '+line(d.state))
  if (!brief) {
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

const progress=(s:Summary)=>s.passed+'/'+s.total
const breakdown=(rows:Overview['data']['byWork'])=>rows.map(r=>r.work+' '+progress(r.summary)).join('  ·  ')
const context:Record<string,string>={current:'Актуален',git_changed:'Изменился Git',
  changed:'Изменён',missing:'Нет передачи',conflict:'Конфликт'}

export function listing(d:Diagnosis,data:List) {
  const lines=header(d)
  if (data.errors) {
    lines.push('','Неполный список. Итоги только по доступным работам.')
    for (const e of data.errors)
      lines.push(line(e.id)+'  '+e.code+'  '+line(e.path)+'  '+line(e.message))
  }
  if (!data.works.length) return (data.incomplete ? lines : [...lines,'','Работ пока нет.']).join('\n')
  const rows=[['ID','Проверки','Состояние','Контекст']]
  const notes:string[]=[]
  const groups=new Set<string>()
  let blocked=0,debts=0,overdue=0
  for (const w of data.works) {
    if (!w.summary) {
      rows.push([w.id,'—','Черновик','—'])
      continue
    }
    rows.push([w.id,progress(w.summary),state(w.summary,w.issues),context[w.handoff]])
    if (w.byWork.length>1) notes.push(w.id+'  По требованиям  '+breakdown(w.byWork))
    if (w.parallel) groups.add(w.parallel.id)
    if (w.unattributed.length) notes.push(w.id+'  Вклад не подтверждён отдельно для '+w.unattributed.join(', '))
    debts+=w.debts.length
    overdue+=w.debts.filter(b=>b.overdue).length
    if (w.issues.length) {
      blocked++
      notes.push(w.id+'  '+[...new Set(w.issues.map(i=>i.code))].join(', '))
    }
  }
  lines.push('',table(rows),'','Заблокировано работ  '+blocked+'  ·  Долги  '+debts+
    (overdue?' (просрочено '+overdue+')':'')+'  ·  Параллельные группы  '+groups.size,...notes)
  if (data.works.some(w=>w.handoff==='git_changed'))
    lines.push('«Изменился Git» означает, что снимок работы и результаты ревью сохранились.')
  lines.push('Подробности  status ID')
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
  if (d.byWork.length>1) lines.push('По требованиям  '+breakdown(d.byWork))
  if (task) lines.push('Проверить задачу  verify '+task+'  ·  Всё требование  verify '+d.id)
  if (d.lastCheckCurrent===false) lines.push('Последняя проверка относится к другому снимку.')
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
  for (const issue of issues.slice(0,8)) lines.push(issue.code+'  '+line(issue.ref)+'  '+line(issue.message))
  if (issues.length>8) lines.push('Ещё причин  '+(issues.length-8))
  for (const debt of d.debts) lines.push('Долг  '+debt.id+(debt.overdue?' (просрочен)':'')+'  '+line(debt.reason))
  if (h.next) lines.push('Следующий шаг из передачи '+(h.versions[0].task ?? d.id)+'  '+line(h.next))
  lines.push('История и проверки  status '+(task ?? d.id)+' --json')
  return lines.join('\n')
}
