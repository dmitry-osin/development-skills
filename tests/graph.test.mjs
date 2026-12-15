import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { parseWork } from '../dist/core/model.js'
import { location, start, record, inspect, verify } from '../dist/project/files.js'
import { run, save } from './fixture.mjs'
import { sample, config, setup, id, manual } from './save.mjs'

test('AT-09: missing tasks, cycles, duplicate links, unassigned tasks and absent profiles fail before start',t=>{
  for (const edit of [w=>w.tasks=[],w=>w.tasks[0].dependsOn=['TASK-18'],w=>w.tasks[0].dependsOn=['BAD'],
    w=>w.tasks.push({id:'extra'}),w=>w.criteria[0].checks[0].task='unknown',w=>w.criteria[0].checks=[],
    w=>w.criteria[0].checks.push(w.criteria[0].checks[0]),w=>w.tasks.push(w.tasks[0])]) {
    const w=sample()
    edit(w)
    assert.throws(()=>parseWork(w),{code:'INVALID_DATA'})
  }
  const p=config()
  p.profiles.pop()
  assert.throws(()=>setup(t,sample(),p),{code:'INVALID_DATA'})
})

test('AT-09/18: partial acceptance on a separate copy leaves native SAVE-01 pending',async t=>{
  const f=setup(t)
  assert.equal((await f.check()).status,'failed')
  f.fix()
  const task='TASK-17'
  assert.equal((await f.check()).status,'passed')
  assert.deepEqual(f.view(task).issues,[])
  const before=f.view().data.summary
  assert.equal(before.total,2)
  assert.equal(before.passed,1)
  assert.deepEqual(f.view().data.summary,before)
  f.decide(task)
  assert.ok(f.codes().includes('REPEAT_REQUIRED'))
  cpSync(f.root,f.other,{recursive:true})
  const copy=location(f.other)
  await f.repeat(task,copy)
  f.decide(task)
  assert.equal(f.gate().result,'accepted')
  assert.deepEqual(f.gate().data.scope,[task])
  assert.deepEqual(f.gate().scope,{task,parent:id})
  f.decide()
  assert.equal(f.gate().exit,1)
  assert.equal(run([...f.args,'verify',id,'--task',task]).result,'ready_for_review')
  assert.deepEqual(run([...f.args,'verify',task]).scope,{work:id,task})
  assert.equal(run([...f.args,'verify','TASK-18']).exit,1)
  assert.equal(run([...f.args,'verify',id]).exit,1)
  assert.equal(run([...f.args,'audit','--required']).exit,3)
})

test('AT-09/14/15: two tasks per criterion, model restart with artifact, owner risk review',async t=>{
  const w=sample(),p=config()
  const link=w.criteria[1].checks[0]
  delete p.profiles[1].os
  delete p.profiles[1].arch
  link.artifact='src/draft.txt'
  w.criteria[0].checks.push({...link})
  const f=setup(t,w,p)
  f.fix()
  const draft=join(f.root,link.artifact)
  const restart = code => {
    const child=spawnSync(process.execPath,['-e',code,draft],{encoding:'utf8'})
    assert.equal(child.status,0,child.stderr)
    return child.stdout
  }
  restart("require('fs').writeFileSync(process.argv[1],'черновик')")
  assert.equal(restart("process.stdout.write(require('fs').readFileSync(process.argv[1]))"),'черновик')
  const artifact=createHash('sha256').update(readFileSync(draft)).digest('hex')
  const observations=['AC-1','AC-2'].map(criterion=>({...manual,criterion,
    key:criterion+'/TASK-18/native/restart',artifact}))
  f.observe(observations[0])
  assert.equal(f.view().data.summary.passed,1)
  f.observe(observations[1])
  await f.check()
  await f.repeat()
  f.decide(undefined,{observations,rationale:undefined})
  assert.ok(f.codes().includes('RISK_REVIEW'))
  f.decide(undefined,{observations,tasks:['TASK-18']})
  assert.ok(f.codes().includes('INCOMPLETE_SCOPE'))
  f.decide(undefined,{observations})
  assert.deepEqual(f.codes(),[])
  assert.deepEqual(f.gate().scope,{requirement:id})
  assert.equal(f.gate().data.summary.passed,3)
  unlinkSync(draft)
  assert.equal(f.gate().exit,1)
})

test('AT-17/18: done and archive are claims, chain includes Z and cancellation blocks X',t=>{
  const w=sample()
  w.tasks=['X','Y','Z','OTHER'].map((id,i)=>({id,kind:'verification',dependsOn:i<2?[i?'Z':'Y']:[]}))
  w.criteria=w.tasks.map(({id})=>({id:'AC-'+id,expected:'Открыт '+id,checks:[
    {type:'manual',task:id,check:'open',profile:'local',procedure:'Открыть '+id}]}))
  const f=setup(t,w)
  f.fix()
  const done=()=>run([...f.args,'audit','--done'])
  assert.equal(done().exit,1)
  for(const task of ['X','Z']) f.add({kind:'claim',task,status:'done'})
  f.add({kind:'claim',task:'Z',status:'archived'})
  assert.equal(done().exit,1)
  const observations=['X','Y','Z'].map(task=>({criterion:'AC-'+task,key:'AC-'+task+'/'+task+'/local/open',
    status:'passed',observed:'Открыт '+task}))
  for(const row of observations.slice(0,2)) f.observe(row)
  assert.match(f.view('X').issues[0].message,/X → Y → Z/)
  f.decide('X',{observations})
  assert.equal(f.gate().exit,1)
  f.observe(observations[2])
  f.decide('X',{observations})
  assert.deepEqual(f.codes(),[])
  assert.equal(done().result,'diagnostic_only')
  assert.ok(f.view().issues.length)
  f.add({kind:'claim',task:'Z',status:'cancelled'})
  f.decide('X',{observations})
  assert.ok(f.codes().includes('CANCELLED'))
  assert.equal(done().exit,1)
  unlinkSync(f.workFile)
  assert.notEqual(done().exit,0)
})

test('AT-13: profile, procedure, rule, test, source and added file invalidate approval, notes do not',async t=>{
  const f=setup(t)
  assert.equal((await f.check()).status,'failed')
  f.fix()
  await f.check()
  await f.repeat('TASK-17')
  f.decide('TASK-17')
  f.add({kind:'note',text:'передача'})
  f.add({kind:'claim',task:'TASK-17',status:'done'})
  assert.deepEqual(f.codes(),[])
  for(const name of ['src/save.mjs','tests/mixed.mjs','docs/save.md','tools/report.mjs','AGENTS.md']) {
    const path=join(f.root,name)
    const old=name==='AGENTS.md'?null:readFileSync(path)
    writeFileSync(path,'other')
    assert.ok(f.codes().includes('STALE'))
    if(old) writeFileSync(path,old)
    else unlinkSync(path)
  }
  const p=config()
  p.profiles[0].checks[0].timeoutSeconds++
  save(f.projectFile,p)
  assert.ok(f.codes().includes('SCOPE_CHANGED'))
  save(f.projectFile,config())
  const w=sample()
  w.criteria[1].checks[0].procedure='Пропустить'
  save(f.workFile,w)
  assert.ok(f.codes().includes('SCOPE_CHANGED'))
})

test('AT-09: shared task needs all baselines and an independent decision for both requirements',async t=>{
  const f=setup(t)
  const task='TASK-17'
  const other='SAVE-02'
  const extra={...sample(),id:other,tasks:[{id:task}],criteria:[{id:'AC-3',expected:'Проверить итог вручную',
    checks:[{task,profile:'local',check:'look',type:'manual',procedure:'Сравнить оба результата'}]}]}
  save(join(f.loc.state,'work',other+'.json'),extra)
  const {projectId,baseline}=start(f.loc,other)
  assert.equal((await f.check()).status,'failed')
  f.fix()
  await f.check()
  await f.repeat(task)
  f.decide(task)
  assert.ok(f.codes().includes('RELATED_SCOPE'))
  assert.ok(verify(f.loc,id,task).issues.some(i=>i.ref.startsWith(other+'/')))
  const observation={criterion:'AC-3',key:'AC-3/TASK-17/local/look',status:'passed',observed:'Видны оба исхода'}
  record(f.loc,other,{kind:'manual',snapshot:inspect(f.loc,other).data.snapshot,observation})
  const dir=join(f.owner,'related',other)
  save(join(dir,'target.json'),{schemaVersion:1,projectId,baseline,root:f.root,state:f.loc.state,workId:other,current:1})
  save(join(dir,'decisions','000001.json'),{schemaVersion:1,sequence:1,decision:'accepted',
    review:inspect(f.loc,other).data.review,reviewer:'fixture',time:new Date().toISOString(),
    tasks:[task],observations:[observation],assessment:'Сверены результаты',rationale:'Проверены оба исхода'})
  f.target.related=[other]
  f.decide(task)
  assert.deepEqual(f.codes(),[])
  unlinkSync(join(f.loc.state,'baselines',other+'.json'))
  assert.throws(f.gate)
})

test('AT-09: a missing, duplicated or fenced-only source heading is rejected',t=>{
  for (const source of ['# missing','# SAVE-01\n# SAVE-01','~~~\n# SAVE-01\n~~~'])
    assert.throws(()=>setup(t,sample(),config(),undefined,source),{code:'INVALID_DATA'})
})
