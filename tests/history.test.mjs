import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { cli, fixture, folders, id, observation, run, save, work } from './fixture.mjs'
import { config, sample, setup, id as parent } from './save.mjs'
import { init, inspect, record, start } from '../dist/project/files.js'
import { auditText } from '../dist/cli/display.js'
import { compact } from '../dist/cli/diagnostics.js'

const call=(f,...args)=>run([...f.args,...args])
const text=(f,...args)=>spawnSync(process.execPath,[cli,...f.args,...args],{encoding:'utf8'}).stdout
const handoff=snapshot=>({kind:'handoff',snapshot,parents:[],completed:'Reviewed',
  remaining:'Confirm',obstacles:[],next:'Compare'})
const pass={passed:1,total:1}

test('S12: one directory can contain different violations and distinct claims',()=>{
  const reason=(code,ref)=>({code,ref,message:ref})
  const issues=[reason('OUT_OF_SCOPE','dir/a'),reason('UNPLANNED_FILE','dir/b'),
    reason('OUT_OF_SCOPE','dir/c'),reason('UNPLANNED_FILE','dir/c')]
  const {fileIssues}=compact(issues,id)
  assert.equal(fileIssues.paths,3)
  assert.deepEqual(fileIssues.groups.map(g=>g.codes.join('+')).sort(),
    ['OUT_OF_SCOPE','OUT_OF_SCOPE+UNPLANNED_FILE','UNPLANNED_FILE'])
  const rows=['A','B'].map(task=>({work:id,task,issues:[reason('OUT_OF_SCOPE','dir/'+task)]}))
  const output=auditText({summary:pass},rows)
  assert.match(output,/\[A\]/)
  assert.match(output,/\[B\]/)
})

test('S12: manual progress survives changes without granting any current credit',t=>{
  const f=fixture(t)
  assert.equal(call(f,'status',id).data.atHandoff,null)
  f.set('after')
  f.observe()
  const snapshot=f.inspectNow().data.snapshot
  record(f.loc,id,{kind:'blocker',text:'Pending decision'})
  record(f.loc,id,handoff(snapshot))
  assert.equal(call(f,'verify',id).result,'blocked')
  const blocked=call(f,'status','--brief').data
  assert.deepEqual(blocked.works[0].atHandoff,pass)
  assert.equal(blocked.stats.issuesByCode.BLOCKER,1)
  assert.match(text(f,'status','--brief'),/Заблокировано/)
  f.set('broken')
  for(const args of [['resume',id],['resume',id,'--brief'],['status',id],['status',id,'--brief'],
    ['resume',id,'--section','handoff']]) {
    const row=call(f,...args)
    assert.deepEqual(row.data.atHandoff,pass)
    assert.equal(row.data.summary.counts.stale,1)
    assert.ok(row.reasons.some(i=>i.code==='BLOCKER'))
  }
  const current=call(f,'verify',id,'--brief')
  assert.equal(current.exit,1)
  assert.equal(current.data.summary.passed,0)
  assert.equal(current.data.atHandoff,undefined)
  assert.match(text(f,'status'),/FIX-1 +0\/1 +Заблокировано +Изменён +1\/1/)
  assert.match(text(f,'status',id),/при передаче +1\/1.*Сейчас +0\/1/)
})

test('S12: later evidence cannot improve a handoff, missing original evidence hides its summary',t=>{
  const f=fixture(t)
  f.set('after')
  const snapshot=f.inspectNow().data.snapshot
  const send=entry=>run([...f.args,'record',id,'--input','-'],entry)
  const tip=send(handoff(snapshot)).data.recordId
  const result=send({kind:'manual',snapshot,observation}).data.recordId
  const read=()=>call(f,'resume',id,'--brief').data
  assert.deepEqual(read().atHandoff,{passed:0,total:1})
  assert.equal(read().summary.passed,1)
  send({...handoff(snapshot),parents:[tip]})
  assert.deepEqual(read().atHandoff,pass)
  unlinkSync(join(f.loc.state,'records',id,result+'.json'))
  assert.equal(read().atHandoff,null)
  assert.equal(read().summary.passed,0)
})

test('S12: a manual pass cannot establish compatibility of a historical platform',t=>{
  const project=config()
  project.profiles.find(p=>p.id==='native').os='unsupported'
  const f=setup(t,sample(),project)
  f.fix()
  f.observe()
  f.add(handoff(f.view().data.snapshot))
  const read=()=>call(f,'status',parent).data
  assert.equal(read().summary.counts.unavailable,1)
  assert.deepEqual(read().atHandoff,{passed:0,total:2})
  writeFileSync(join(f.root,'src','other.txt'),'new')
  assert.equal(read().atHandoff,null)
})

test('S12: latest saved attempt and selected tasks, never a later run or a missing run',async t=>{
  const f=setup(t)
  f.fix()
  await f.check()
  f.add(handoff(f.view().data.snapshot))
  const read=task=>call(f,'status',task).data
  assert.deepEqual(read(parent).atHandoff,{passed:1,total:2})
  assert.deepEqual(read('TASK-17').atHandoff,pass)
  writeFileSync(join(f.root,'src','other.txt'),'new')
  assert.equal(read('TASK-17').summary.passed,0)
  await f.check()
  assert.deepEqual(read('TASK-17').atHandoff,pass)
  const path=join(f.loc.state,'runs',parent,'000001.json')
  const changed=JSON.parse(readFileSync(path))
  writeFileSync(path,JSON.stringify({...changed,detail:'changed'}))
  assert.equal(read('TASK-17').atHandoff,null)
})

test('S12: directory groups preserve raw diagnostics, blocker and both file rules',t=>{
  const f=fixture(t,{work:{...work,fileMap:[{kind:'existing',path:'README.md',criterion:'AC-1',owner:'editor',dependsOn:[]}]}})
  f.set('after')
  f.observe()
  record(f.loc,id,{kind:'claim',task:id,status:'done'})
  record(f.loc,id,{kind:'blocker',text:'Stop'})
  record(f.loc,id,handoff(f.inspectNow().data.snapshot))
  const dir=join(f.root,'Audio','ru')
  mkdirSync(dir,{recursive:true})
  for (let i=0;i<200;i++) writeFileSync(join(dir,i+'.wav'),'sound')
  for (let i=0;i<9;i++) writeFileSync(join(f.root,i+'.txt'),'extra')
  const raw=call(f,'verify',id)
  const detail=call(f,'status',id)
  assert.equal(raw.exit,1)
  assert.deepEqual(raw.reasons,detail.reasons)
  assert.equal(raw.reasons.filter(r=>r.code==='OUT_OF_SCOPE').length,209)
  assert.equal(raw.reasons.filter(r=>r.code==='UNPLANNED_FILE').length,209)
  const full=call(f,'status')
  const short=call(f,'status','--brief')
  assert.deepEqual(short.data.works[0].atHandoff,pass)
  assert.equal(short.data.works[0].fileIssues.paths,209)
  assert.deepEqual(short.data.stats,full.data.stats)
  assert.equal(short.data.stats.issuesByCode.OUT_OF_SCOPE,1)
  assert.equal(short.data.stats.issuesByCode.UNPLANNED_FILE,1)
  assert.ok(JSON.stringify(short).length<JSON.stringify(full).length/5)
  for(const args of [['verify',id,'--brief'],['resume',id,'--brief'],['status',id,'--brief'],
    ['resume',id,'--section','blockers']]) {
    const row=call(f,...args)
    const files=row.data.fileIssues
    assert.deepEqual(files.groups[0],{path:'Audio/ru/',codes:['OUT_OF_SCOPE','UNPLANNED_FILE'],count:200})
    assert.equal(files.paths,209)
    assert.equal(files.other,4)
    assert.equal(files.counts.UNPLANNED_FILE,209)
    assert.deepEqual(row.reasons.map(i=>i.code).sort(),['BLOCKER','OUT_OF_SCOPE','STALE','UNPLANNED_FILE'])
    assert.deepEqual(row.reasons.find(i=>i.code==='BLOCKER'),raw.reasons.find(i=>i.code==='BLOCKER'))
    assert.ok(Buffer.byteLength(JSON.stringify(row))<16384)
  }
  assert.match(text(f,'status',id),/Audio\/ru\/ +200/)
  assert.match(text(f,'audit','--done'),/Audio\/ru\/ +200/)
  assert.equal(call(f,'audit','--done').reasons.length,raw.reasons.length)
})

test('AT-29: current obligations, historical passes, drafts and comparison points stay separate',t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  record(f.loc,id,handoff(f.inspectNow().data.snapshot))
  f.set('before')
  const second={...work,id:'NEXT',paths:['other.md']}
  save(join(f.loc.state,'work','NEXT.json'),second)
  start(f.loc,second.id)
  writeFileSync(join(f.root,'other.md'),'checked')
  const snapshot=inspect(f.loc,second.id).data.snapshot
  record(f.loc,second.id,{kind:'manual',snapshot,observation})
  save(join(f.loc.state,'work','DRAFT.json'),{...work,id:'DRAFT'})
  const before=call(f,'verify','NEXT')
  const full=call(f,'status').data
  const brief=call(f,'status','--brief').data
  assert.deepEqual(full.stats,brief.stats)
  assert.equal(full.stats.projectId,full.projectId)
  assert.equal(full.stats.version,call(f,'doctor','--brief').data.version)
  assert.equal(full.stats.complete,true)
  assert.deepEqual(full.stats.works,{started:2,drafts:1,withoutHandoff:1,withoutReview:2,handoffConflicts:0})
  assert.deepEqual(full.stats.checks,{total:2,passed:1,counts:{stale:1,passed:1}})
  assert.deepEqual(full.stats.records,{manual:2,review:0,handoff:1,defect:0})
  const first=full.works.find(w=>w.id===id)
  assert.deepEqual(first.atHandoff,pass)
  assert.equal(first.lastCheck.status,'passed')
  assert.equal(first.lastCheckCurrent,false)
  assert.equal(first.snapshotChanged,true)
  assert.equal(first.changedCount,1)
  assert.equal(first.sinceCount,2)
  const next=full.works.find(w=>w.id===second.id)
  assert.equal(next.atHandoff,null)
  assert.equal(next.lastCheckCurrent,true)
  assert.equal(next.sinceCount,undefined)
  assert.match(text(f,'status',id),/от базы +1.*С передачи +2/)
  assert.deepEqual(call(f,'verify','NEXT'),before)
  assert.equal(call(f,'status','NEXT').data.stats,undefined)
  writeFileSync(join(f.root,'other.md'),'later')
  assert.match(text(f,'status','NEXT'),/список изменений после неё неизвестен/)
  assert.doesNotMatch(text(f,'status','NEXT'),/С передачи/)
  const grouped=text(f,'status','--brief')
  assert.match(grouped,/STALE +FIX-1, NEXT/)
  assert.equal(grouped.match(/STALE/g).length,1)
})

test('AT-29: empty, unavailable and partial statistics keep their coverage',t=>{
  const f=folders(t,false)
  init(f.loc,init(f.loc).planId)
  const empty=call(f,'status').data.stats
  assert.equal(empty.complete,true)
  assert.equal(empty.works.started,0)
  assert.equal(empty.checks.total,0)
  save(join(f.loc.state,'work','BAD.json'),{})
  const missing=call(f,'status')
  assert.equal(missing.exit,2)
  assert.equal(missing.data.stats.complete,false)
  assert.equal(missing.data.stats.checks,undefined)
  assert.match(text(f,'status'),/Статистика недоступна/)
  save(f.file,{...work,fileMap:[{kind:'existing',path:'README.md',criterion:'AC-1',owner:'editor',dependsOn:[]}]})
  start(f.loc,id)
  for(let i=0;i<30;i++) writeFileSync(join(f.root,'extra'+i),'change')
  const partial=call(f,'status')
  const brief=call(f,'status','--brief')
  assert.equal(partial.exit,2)
  assert.equal(brief.exit,2)
  assert.equal(brief.data.errors[0].id,'BAD')
  assert.equal(brief.data.stats.complete,false)
  assert.deepEqual(brief.data.stats,partial.data.stats)
  assert.equal(partial.data.works[0].issues.filter(i=>['OUT_OF_SCOPE','UNPLANNED_FILE'].includes(i.code)).length,60)
  assert.equal(partial.data.stats.issuesByCode.OUT_OF_SCOPE,1)
  assert.equal(partial.data.stats.issuesByCode.UNPLANNED_FILE,1)
  assert.match(text(f,'status','--brief'),/Частично/)
})

test('AT-29: two cases share a local run, owner repeats and previews are excluded',async t=>{
  const w=sample(), checks=w.criteria[0].checks
  checks.push({...checks[0],case:'another'})
  const f=setup(t,w,config(),`
    import {writeFileSync} from 'node:fs'
    const [file,runId]=process.argv.slice(2)
    const cases=['partial','another'].map(id=>({id,status:'passed',observed:'ok'}))
    writeFileSync(file,JSON.stringify({schemaVersion:1,runId,cases}))
  `)
  f.fix()
  const stats=()=>call(f,'status','--brief').data.stats
  const preview=call(f,'run',parent,'--profile','local','--check','mixed')
  assert.equal(preview.result,'preview')
  assert.equal(stats().runs.total,0)
  await f.check()
  assert.deepEqual(stats().runs,{total:1,repeated:0})
  assert.equal(stats().checks.passed,2)
  await f.check()
  assert.deepEqual(stats().runs,{total:2,repeated:1})
  writeFileSync(join(f.root,'src','other.txt'),'new')
  await f.check()
  const local=stats()
  assert.deepEqual(local.runs,{total:3,repeated:1})
  await f.repeat('TASK-17')
  assert.deepEqual(stats(),local)
  assert.equal(call(f,'status').data.works[0].lastCheck.kind,'run')
})
