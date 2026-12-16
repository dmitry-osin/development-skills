import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { cli, fixture, id, observation, run, work } from './fixture.mjs'
import { config, sample, setup, id as parent } from './save.mjs'
import { record } from '../dist/project/files.js'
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
