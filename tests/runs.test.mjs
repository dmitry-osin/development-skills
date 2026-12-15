import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { run, save } from './fixture.mjs'
import { sample, config, setup, id, options } from './save.mjs'
import { runCheck } from '../dist/project/run.js'

const body = [
  "import {writeFileSync,existsSync} from 'node:fs'",
  "const [,,file,runId]=process.argv",
  "const row={id:'partial',status:'passed',observed:'оба исхода'}",
  "const report={schemaVersion:1,runId,cases:[row]}",
  "const emit=()=>writeFileSync(file,JSON.stringify(report),{flag:'wx'})"
].join('\n')+'\n'
const task='TASK-17'
const mappedSave=()=>({...sample(),fileMap:[{path:'src/save.mjs',owner:'editor',dependsOn:[],
  criterion:'AC-1',kind:'existing'}]})

test('AT-12: CLI preview, argv, stale approval, passed attempt cannot be supplied via record',t=>{
  const f=setup(t)
  const args=[...f.args,'run',id,'--check','mixed','--profile','local']
  const preview=run(args)
  assert.equal(preview.result,'preview')
  assert.equal(existsSync(join(f.loc.state,'runs')),false)
  f.fix()
  assert.equal(run([...args,'--apply',preview.data.planId]).exit,2)
  const applied=run([...args,'--apply',run(args).data.planId])
  assert.equal(applied.exit,0)
  assert.equal(applied.data.attempt.report.cases[0].observed,'partial / saved / cancelled')
  assert.equal(run([...f.args,'record',id,'--input','-'],applied.data.attempt).exit,2)
  assert.throws(()=>f.observe({criterion:'AC-1',key:'AC-1/TASK-17/local/mixed/partial',
    status:'passed',observed:'OK'}))
  assert.equal(run([...f.args,'audit','--required','--task',task]).exit,2)
})

test('AT-12/14: only exact cases and successful termination count',async t=>{
  const f=setup(t)
  f.fix()
  for (const [script,status] of [
    [`writeFileSync(file, JSON.stringify(report).replace('{','{"cases":[],'))`,'error'],
    ['','error'],['report.cases=[];emit()','error'],["report.runId='old';emit()",'error'],
    ['report.schemaVersion=2;emit()','error'],["row.id='partial-other';emit()",'error'],
    ['report.cases.push(row);emit()','error'],["row.status='skipped';emit()",'skipped'],
    ["report.cases.push({...row,id:'extra',status:'failed'});emit()",'failed'],
    ["row.status='unavailable';emit()",'unavailable'],["row.observed=' ';emit()",'error'],
    ['emit();process.exitCode=2','failed'],["writeFileSync(file,'{')",'error'],
    ["emit();writeFileSync('src/changed','!')",'error']
  ]) {
    writeFileSync(f.adapter,body+script)
    const result=await f.check()
    assert.equal(result.status,status,script)
    assert.ok(result.runId && result.environment && result.snapshot && result.detail)
    assert.ok(f.view(task).issues.length)
    if(script.includes('changed'))assert.equal(result.detail,'CHANGED_DURING_RUN')
  }
})

test('AT-12: a successful build never satisfies a separate named case',async t=>{
  const w=mappedSave(),p=config()
  w.criteria[0].checks.push({task,type:'command',profile:'local',check:'build'})
  p.profiles[0].checks.push({id:'build',program:'node',args:['--check','src/save.mjs'],timeoutSeconds:10})
  const f=setup(t,w,p)
  f.fix()
  assert.equal((await f.check({check:'build'})).status,'passed')
  assert.deepEqual(f.view(task).data.summary.counts,{pending:1,passed:1})
  await f.check()
  assert.deepEqual(f.view(task).issues,[])
})

test('AT-14: skip, unavailable environment, cancellation, timeout, crash and unstable retries',async t=>{
  const p=config()
  p.profiles[0].os='other'
  const f=setup(t,sample(),p)
  assert.equal((await f.check()).status,'unavailable')
  const q=config()
  q.profiles[0].checks[0].timeoutSeconds=1
  const g=setup(t,sample(),q,body+'setInterval(()=>{},5000)')
  assert.equal((await g.check()).status,'timeout')
  const preview=await runCheck(g.loc,id,options)
  const promise=runCheck(g.loc,id,{...options,apply:preview.planId})
  process.emit('SIGINT')
  assert.equal((await promise).status,'cancelled')
  writeFileSync(g.adapter,body+"process.kill(process.pid,'SIGKILL')")
  const crash=await g.check()
  assert.equal(crash.status,process.platform==='win32' && crash.exitCode===1?'failed':'crashed')

  const sentinel=join(g.owner,'fail')
  const h=setup(t,mappedSave(),config(),body+'if(existsSync('+JSON.stringify(sentinel)+"))row.status='failed';emit()")
  h.fix()
  assert.equal((await h.check()).status,'passed')
  writeFileSync(sentinel,'fail')
  assert.equal((await h.check()).status,'failed')
  assert.equal(h.view(task).data.outcomes[0].status,'failed')
  unlinkSync(sentinel)
  await h.check({analysis:'раннее объяснение'})
  assert.equal(h.view(task).data.outcomes[0].status,'unstable')
  await h.check()
  assert.equal(h.view(task).data.outcomes[0].status,'unstable')
  await h.check({analysis:'Проверена причина сбоя внешнего стенда и повторены оба исхода'})
  assert.deepEqual(h.view(task).issues,[])
})

test('AT-15/27: a stubbed test plus a second agent review and passing repeat cannot silently weaken tests',async t=>{
  const f=setup(t)
  writeFileSync(f.adapter,body+'emit()')
  await f.check()
  f.add({kind:'review',task,scope:'Только CLI',reviewer:'agent-2',snapshot:f.view().data.snapshot,findings:[]})
  await f.repeat(task)
  f.decide(task)
  assert.ok(f.codes().includes('CHECK_CHANGED'))
  assert.match(readFileSync(join(f.root,'src/save.mjs'),'utf8'),/includes/)
  f.decide(task,{decision:'rejected'})
  assert.throws(f.gate,{code:'NOT_APPROVED'})
})

test('AT-16: linked failing case, debt, regression, owner resolution and disappearing blocker',async t=>{
  const f=setup(t)
  const fail=await f.check()
  assert.equal(fail.status,'failed')
  const defect={kind:'defect',task,id:'BUG-1',key:'AC-1/TASK-17/local/mixed/partial',before:fail.snapshot,
    observed:'общий успех',impact:'правка не сохранена',reproduction:'отмена второго файла',condition:'частичный итог'}
  const {recordId}=f.add(defect)
  f.add({kind:'debt',task,id:'BUG-1',reason:'позже',risk:'дублирование',owner:'team',
    due:'2000-01-01',condition:'выделить модуль'})
  assert.equal(f.view().data.debts[0].overdue,true)
  assert.ok(f.view(task).issues.some(i=>i.code==='REGRESSION_REQUIRED'))
  f.fix()
  await f.check()
  await f.repeat(task)
  f.decide(task)
  assert.ok(f.codes().includes('BLOCKER'))
  const hash=f.view().data.blockers[0].hash
  f.target.blockers=[hash]
  const resolved=[{hash,reason:'Сверены исходное падение и успешная регрессия после исправления'}]
  f.decide(task,{resolved})
  assert.deepEqual(f.codes(),[])
  unlinkSync(join(f.loc.state,'records',id,recordId+'.json'))
  await f.repeat(task)
  f.decide(task)
  assert.ok(f.codes().includes('BLOCKER_CONFLICT'))
})

test('AT-18/27: copied attempt, late failure, lost run and revocation invalidate approval',async t=>{
  const f=setup(t)
  assert.equal((await f.check()).status,'failed')
  f.fix()
  const local=await f.check()
  const file=join(f.runs,'000001.json')
  save(file,{...local,mode:'repeat',review:f.view(task).data.review})
  f.decide(task)
  assert.ok(f.codes().includes('RUN_CONFLICT'))
  await f.repeat(task)
  f.decide(task)
  assert.deepEqual(f.codes(),[])
  const second=await f.repeat(task)
  const newer=join(f.runs,'000002.json')
  save(newer,{...second,status:'failed',exitCode:1})
  assert.ok(f.codes().includes('REPEAT_REQUIRED'))
  f.decide(task)
  assert.ok(f.codes().includes('REPEAT_REQUIRED'))
  unlinkSync(newer)
  assert.ok(f.codes().includes('RUN_CONFLICT'))
  f.decide(task,{decision:'revoked'})
  assert.throws(f.gate,{code:'NOT_APPROVED'})
  save(join(f.loc.state,'runs',id,'000004.json'),local)
  assert.throws(f.view,{code:'RUN_CONFLICT'})
})

test('AT-15: without explicit guards any change to check inputs needs a snapshot-specific assessment',async t=>{
  const p=config()
  delete p.profiles[0].guards
  const f=setup(t,mappedSave(),p)
  f.fix()
  await f.check()
  await f.repeat(task)
  f.decide(task)
  assert.ok(f.codes().includes('CHECK_CHANGED'))
  const changedChecks=f.view(task).data.checkReview
  f.decide(task,{changedChecks})
  assert.deepEqual(f.codes(),[])
  writeFileSync(join(f.root,'tests','additional.txt'),'evidence')
  await f.check()
  await f.repeat(task)
  f.decide(task,{changedChecks})
  assert.ok(f.codes().includes('CHECK_CHANGED'))
})

test('AT-14/15: mandatory missing artifact, scoped finding and unrelated task',async t=>{
  const w=sample(), p=config()
  w.criteria[1].checks[0].artifact='src/draft.txt'
  delete p.profiles[1].os
  delete p.profiles[1].arch
  const f=setup(t,w,p)
  assert.equal((await f.check()).status,'failed')
  f.fix()
  await f.check()
  f.observe()
  f.add({kind:'review',task:'TASK-18',snapshot:f.view().data.snapshot,reviewer:'agent-2',
    scope:'перезапуск',findings:[{location:'src/save.mjs',impact:'потеря данных',
    reproduction:'отмена записи',check:'проверить файл восстановления'}]})
  assert.deepEqual(f.view(task).issues,[])
  assert.deepEqual(f.view().issues.map(i=>i.code),['MISSING_ARTIFACT','BLOCKER'])
})
