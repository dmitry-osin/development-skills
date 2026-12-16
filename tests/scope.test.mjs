import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { audit } from '../dist/project/audit.js'
import { inspect, record, start } from '../dist/project/files.js'
import { parseReport } from '../dist/core/attempt.js'
import { cli, fixture, work, observation, save, run, id as fix } from './fixture.mjs'
import { setup, sample, config, id, manual } from './save.mjs'

const task='TASK-17', other='TASK-18'
const call=(f,...args)=>run([...f.args,...args])
const put=(f,w)=>save(join(f.loc.state,'work',w.id+'.json'),w)
const base=(f,name)=>join(f.loc.state,'baselines',name+'.json')
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const codes=r=>r.issues.map(i=>i.code)
const visual={task,profile:'local',check:'look',type:'manual',procedure:'Observe editor'}
const seen={criterion:'AC-1',key:'AC-1/TASK-17/local/look',status:'passed',observed:'Looks good'}
const simple=name=>({...work,id:name})
const map=(path,criterion)=>({path,criterion,owner:'editor',dependsOn:[],kind:'existing'})
function two() {
  const w=sample()
  w.tasks=[{id:task},{id:other}]
  w.criteria[0].checks=[visual]
  w.criteria[1].checks[0].profile='local'
  w.fileMap=[map('src/save.mjs','AC-1'),map('tests/mixed.mjs','AC-2')]
  return w
}
const second={...manual,key:'AC-2/TASK-18/local/restart'}
function changeOther(f) {writeFileSync(join(f.root,'tests','mixed.mjs'),'only second')}

test('S2 D7: work/task conflict in either order, including case and known draft names',t=>{
  for(const name of [task,task.toLowerCase()]){
    const f=setup(t)
    put(f,simple(name))
    assert.throws(()=>start(f.loc,name),{code:'AMBIGUOUS_ID'})
    assert.ok(!existsSync(base(f,name)))
    // The conflict is also detectable when only drafts exist.
    const h=fixture(t)
    put(h,{id:'DRAFT',tasks:[{id:name}],criteria:[]})
    put(h,simple(task))
    assert.throws(()=>start(h.loc,task),{code:'AMBIGUOUS_ID'})
    const j=setup(t)
    const w=sample()
    w.id='NEXT'
    w.tasks[0].id=name
    w.tasks[1].dependsOn=[name]
    w.criteria[0].checks=[{...visual,task:name}]
    put(j,w)
    if(name!==task) assert.throws(()=>start(j.loc,w.id),{code:'AMBIGUOUS_ID'})
    else start(j.loc,w.id)
  }
})
test('S2 D7: standalone first, and a collision introduced by merging old data',t=>{
  for(const name of [task,task.toLowerCase()]){
    const f=setup(t)
    const b=read(base(f,id))
    const g=fixture(t,{external:false})
    cpSync(new URL('../examples/save',import.meta.url),g.root,{recursive:true})
    save(join(g.loc.state,'project.json'),{...config(),projectId:g.target.projectId})
    put(g,simple(name))
    start(g.loc,name)
    put(g,sample())
    assert.throws(()=>start(g.loc,id),{code:'AMBIGUOUS_ID'})
    assert.ok(!existsSync(base(g,id)))
    put(f,simple(name))
    save(base(f,name),{...b,work:simple(name)})
    for(const action of ['status','verify','resume']){
      const r=call(f,action,name)
      assert.equal(r.exit,3)
      assert.equal(r.reasons[0].code,'AMBIGUOUS_ID')
      assert.match(r.reasons[0].message,/SAVE-01/)
    }
    assert.equal(call(f,'verify',id,'--task',task).scope.task,task)
  }
})
test('S2 D7: shared tasks require matching dependencies at start and after merge',t=>{
  const f=setup(t)
  const w={...sample(),id:'NEW'}
  w.tasks[1].dependsOn=[]
  put(f,w)
  assert.throws(()=>start(f.loc,w.id),{code:'AMBIGUOUS_ID'})
  save(base(f,w.id),{...read(base(f,id)),work:w})
  assert.notEqual(call(f,'verify',other).exit,0)
  assert.notEqual(call(f,'verify',id,'--task',other).exit,0)
  assert.equal(call(f,'verify',id,'--task',task).exit,1)
})
test('S2 D9: case spelling belongs to a command, exact links may share one result',async t=>{
  const w=sample(),p=config()
  const a=w.criteria[0].checks[0]
  const b={...a,task:other,case:'PARTIAL'}
  w.criteria[1].checks=[b]
  assert.throws(()=>setup(t,w,p),/PARTIAL/)
  p.profiles[0].checks.push({...p.profiles[0].checks[0],id:'different'})
  b.check='different'
  setup(t,w,p)
  b.check=a.check
  b.case=a.case
  const f=setup(t,w,p)
  f.fix()
  const attempt=await f.check()
  assert.equal(attempt.status,'passed')
  assert.equal(f.view().data.summary.passed,2)
  assert.throws(()=>parseReport({...attempt.report,cases:[...attempt.report.cases,...attempt.report.cases]},attempt.runId))
})

test('S2 D3: mapped foreign edits block selected and whole work even with both observations',t=>{
  const f=setup(t,two())
  changeOther(f)
  f.observe(seen)
  f.observe(second)
  f.add({kind:'claim',task,status:'done'})
  for(const target of [task,id]){
    const v=call(f,'verify',target)
    assert.equal(v.exit,1)
    assert.ok(v.reasons.some(i=>i.code==='NO_TASK_CHANGE' && i.ref===task))
  }
  assert.equal(call(f,'audit','--done').exit,1)
  f.decide(task,{observations:[seen],changedChecks:f.view(task).data.checkReview})
  assert.ok(f.codes().includes('NO_TASK_CHANGE'))
  f.fix()
  f.observe(seen)
  f.observe(second)
  assert.equal(call(f,'verify',task).exit,0)
  assert.equal(call(f,'verify',id).exit,0)
})
test('S2 D3: a predecessor cannot supply the selected implementation',t=>{
  const w=two()
  w.tasks[0].dependsOn=[other]
  const f=setup(t,w)
  changeOther(f)
  f.observe(seen)
  f.observe(second)
  assert.ok(codes(f.view(task)).includes('NO_TASK_CHANGE'))
  f.fix()
  f.observe(seen)
  assert.ok(codes(f.view(task)).includes('STALE'))
  f.observe(second)
  assert.deepEqual(codes(f.view(task)),[])
})
test('S2 D3: shared and unmapped changes need a before/after check for partial delivery',async t=>{
  for(const shared of [false,true]){
    const w=sample()
    w.tasks[1].dependsOn=[]
    if(shared){
      w.fileMap=[map('src/save.mjs','AC-1')]
      w.criteria[0].checks.push({...visual,task:other})
    }
    const f=setup(t,w)
    const original=readFileSync(join(f.root,'src/save.mjs'))
    f.fix()
    await f.check()
    assert.ok(codes(f.view(task)).includes('TASK_EVIDENCE_REQUIRED'))
    assert.ok(f.view().data.unattributed.includes(task))
    writeFileSync(join(f.root,'src/save.mjs'),original)
    assert.equal((await f.check()).status,'failed')
    f.fix()
    assert.equal((await f.check()).status,'passed')
    assert.deepEqual(codes(f.view(task)),[])
  }
})
test('S5 D10: no deliverable, empty diagnostic and missing authority are distinct refusals',t=>{
  const f=fixture(t)
  f.observe()
  for (const [args,exit,code] of [
    [['verify',fix,'--brief'],1,'NO_CHANGE'],
    [['audit','--done'],1,'EMPTY_SCOPE'],
    [['audit','--required'],3,'NO_AUTHORITY']
  ]) {
    const r=call(f,...args)
    assert.equal(r.exit,exit)
    assert.deepEqual(r.reasons.map(i=>i.code),[code])
    const text=spawnSync(process.execPath,[cli,...f.args,...args],{encoding:'utf8'})
    assert.equal(text.status,exit)
    assert.match(text.stdout,new RegExp(code))
  }
  f.set('after')
  f.observe()
  assert.equal(call(f,'verify',fix).result,'ready_for_review')
  f.decide()
  assert.equal(audit(f.loc,f.owner).result,'accepted')
  f.set('broken')
  assert.ok(codes(audit(f.loc,f.owner)).includes('STALE_DECISION'))
  assert.equal(call(f,'verify',fix).result,'blocked')
})

test('S5 D11: a predeclared verification task can pass separately, without closing the work',t=>{
  const w=two()
  w.tasks[0].kind='verification'
  const f=setup(t,w)
  changeOther(f)
  f.observe(seen)
  assert.equal(call(f,'verify',task).result,'ready_for_review')
  const pending=call(f,'verify',id)
  assert.equal(pending.exit,1)
  assert.ok(pending.reasons.some(i=>i.code==='MISSING_OBSERVATION' && i.ref===second.key))
  const changedChecks=f.view().data.checkReview
  f.decide(task,{observations:[seen],changedChecks})
  assert.equal(f.gate().result,'accepted')
  assert.deepEqual(f.gate().scope,{task,parent:id})
  f.decide(undefined,{observations:[seen],changedChecks})
  assert.equal(f.gate().result,'blocked')
  assert.ok(f.codes().includes('OWNER_CHECK_FAILED'))
  f.observe(second)
  assert.equal(call(f,'verify',id).exit,0)
  assert.ok(f.codes().includes('STALE_DECISION'))
  f.decide(undefined,{observations:[seen,second],changedChecks})
  assert.equal(f.gate().result,'accepted')
  assert.deepEqual(f.gate().scope,{requirement:id})
  const g=setup(t,two())
  changeOther(g)
  g.observe(seen)
  save(g.workFile,w)
  assert.ok(codes(g.view(task)).includes('SCOPE_CHANGED'))
})
const bug={kind:'defect',task:fix,id:'BUG-1',key:'AC-1',observed:'Missing',impact:'Broken',
  reproduction:'Open',condition:'Fixed'}
test('AT-30: the manual examples in help and the work skill record a linked regression',t=>{
  const f=fixture(t)
  const help=run(['--help']).data.help
  const examples=text=>text.split(/\r?\n/).filter(s=>/^\s*\{.*"kind"\s*:\s*"manual"/.test(s)).map(s=>JSON.parse(s))
  const rows=examples(help)
  assert.equal(rows.length,2)
  assert.deepEqual(examples(readFileSync(new URL('../skills/devskills-work/SKILL.md',import.meta.url),'utf8')),rows)
  const [failure,success]=rows
  const write=row=>run([...f.args,'record',fix,'--input','-'],row)
  const before=call(f,'verify',fix).data.snapshot
  assert.equal(write({kind:'manual',snapshot:before,...failure.observation}).exit,2)
  const failed=write({...failure,snapshot:before})
  assert.equal(failed.exit,0)
  assert.equal(write({...bug,before}).exit,0)
  f.set('after')
  const check=call(f,'verify',fix)
  assert.ok(check.reasons.some(r=>r.code==='REGRESSION_REQUIRED'))
  assert.equal(success.afterFailure,'RECORD_ID')
  const retry=write({...success,snapshot:check.data.snapshot,afterFailure:failed.data.recordId})
  assert.equal(retry.exit,0)
  const result=call(f,'verify',fix)
  assert.equal(result.data.summary.passed,1)
  assert.deepEqual(result.reasons.map(r=>r.code),['BLOCKER'])
  assert.equal(result.result,'blocked')
})

test('AT-30: a single scoped manual check still requires its full obligation key',t=>{
  const f=setup(t,two())
  const {snapshot,outcomes}=call(f,'verify',id).data
  const [check]=outcomes.filter(o=>o.key===seen.key)
  const entry={kind:'manual',snapshot,observation:{...observation,status:'failed',observed:'Wrong heading'}}
  const write=()=>run([...f.args,'record',id,'--input','-'],entry)
  assert.equal(write().exit,2)
  entry.observation.key=check.key
  assert.equal(write().exit,0)
  assert.equal(call(f,'verify',id).data.outcomes.find(o=>o.key===check.key).status,'failed')
})

test('S2 D2: manual B/A/B requires a fresh link, a replay and an owner resolution cannot substitute',t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  const b=f.inspectNow().data.snapshot
  f.set('before')
  const before=f.inspectNow().data.snapshot
  const failed=record(f.loc,fix,{kind:'manual',snapshot:before,observation:{...observation,status:'failed'}})
  record(f.loc,fix,{...bug,before})
  f.set('after')
  f.observe()
  assert.equal(f.inspectNow().data.snapshot,b)
  assert.ok(codes(f.inspectNow()).includes('REGRESSION_REQUIRED'))
  const hash=f.inspectNow().data.blockers[0].hash
  f.target.blockers=[hash]
  const resolved=[{hash,reason:'checked'}]
  f.decide({resolved})
  assert.ok(codes(audit(f.loc,f.owner)).includes('REGRESSION_REQUIRED'))
  const retry={kind:'manual',snapshot:b,observation,afterFailure:failed.recordId}
  assert.throws(()=>record(f.loc,fix,{...retry,afterFailure:'missing'}))
  const fresh=record(f.loc,fix,retry)
  assert.deepEqual(record(f.loc,fix,retry),fresh)
  assert.deepEqual(codes(f.inspectNow()),['BLOCKER'])
  assert.equal(f.inspectNow().history.length,4)
  f.decide({resolved})
  assert.equal(audit(f.loc,f.owner).exit,0)
})
test('S2 D2: automatic B/A/B needs a later local run for the failing case',async t=>{
  const f=setup(t)
  const file=join(f.root,'src/save.mjs'), bytes=readFileSync(file)
  f.fix()
  const old=await f.check()
  writeFileSync(file,bytes)
  const failed=await f.check()
  f.add({...bug,task,key:'AC-1/TASK-17/local/mixed/partial',before:failed.snapshot})
  f.fix()
  assert.ok(codes(f.view(task)).includes('REGRESSION_REQUIRED'))
  const fresh=await f.check()
  assert.notEqual(fresh.runId,old.runId)
  assert.equal(fresh.snapshot,old.snapshot)
  assert.deepEqual(codes(f.view(task)),['BLOCKER'])
})

test('S2 D3: approval of the whole related work cannot waive proof for a shared task',async t=>{
  const f=setup(t)
  const w=two()
  w.id='RELATED'
  delete w.fileMap
  w.tasks[1].id='AUX-1'
  w.criteria[1].checks[0].task='AUX-1'
  put(f,w)
  const {projectId,baseline}=start(f.loc,w.id)
  assert.equal((await f.check()).status,'failed')
  f.fix()
  await f.check()
  await f.repeat(task)
  const related=()=>inspect(f.loc,w.id).data
  const observations=[seen,{...second,key:second.key.replace(other,'AUX-1')}]
  for(const observation of observations)
    record(f.loc,w.id,{kind:'manual',snapshot:related().snapshot,observation})
  const dir=join(f.owner,'related',w.id)
  save(join(dir,'target.json'),{schemaVersion:1,projectId,baseline,root:f.root,state:f.loc.state,workId:w.id,current:1})
  save(join(dir,'decisions','000001.json'),{schemaVersion:1,sequence:1,decision:'accepted',
    review:related().review,reviewer:'fixture',time:new Date().toISOString(),
    tasks:[task,'AUX-1'],observations,assessment:'Both checks passed',rationale:'Checked risks'})
  f.target.related=[w.id]
  f.decide(task)
  assert.equal(call(f,'verify',task).exit,1)
  assert.equal(f.gate().exit,1)
  assert.ok(f.codes().includes('TASK_EVIDENCE_REQUIRED'))
})

test('S2 D3: whole work with no map shows limits and needs independent assessment',t=>{
  const w=two()
  delete w.fileMap
  const f=setup(t,w)
  f.fix()
  f.observe(seen)
  f.observe(second)
  const r=call(f,'verify',id,'--brief')
  assert.equal(r.result,'ready_for_review')
  assert.deepEqual(r.data.unattributed,[task,other])
  for (const args of [['status'],['status',id]]){
    const text=spawnSync(process.execPath,[cli,...f.args,...args],{encoding:'utf8'})
    assert.equal(text.status,0)
    assert.match(text.stdout,/Вклад.*TASK-17.*TASK-18/)
  }
  f.decide(undefined,{observations:[seen,second],assessment:undefined})
  assert.ok(f.codes().includes('INCOMPLETE_SCOPE'))
  f.decide(undefined,{observations:[seen,second]})
  assert.equal(f.gate().exit,0)
})

test('S2 D2/D3: manual evidence uses only the same check and the original baseline for contribution',t=>{
  const w=two()
  delete w.fileMap
  const f=setup(t,w)
  const fail=observation=>f.add({kind:'manual',snapshot:f.view().data.snapshot,
    observation:{...observation,status:'failed'}}).recordId
  const a=fail(seen),b=fail(second)
  const pass=afterFailure=>f.add({kind:'manual',snapshot:f.view().data.snapshot,observation:seen,afterFailure})
  assert.throws(()=>pass(a),/отказа/)
  f.fix()
  assert.throws(()=>pass(b),/отказа/)
  pass(a)
  assert.deepEqual(codes(f.view(task)),[])
  const changed=fail(second)
  writeFileSync(join(f.root,'src/save.mjs'),'C')
  f.add({kind:'manual',snapshot:f.view().data.snapshot,observation:second,afterFailure:changed})
  assert.ok(codes(f.view(other)).includes('TASK_EVIDENCE_REQUIRED'))
})

test('S2 D2: failed command due to another case does not reproduce this defect',async t=>{
  const f=setup(t,sample(),config(),`
    import {readFileSync,writeFileSync} from 'node:fs'
    const [, ,file,runId]=process.argv
    const fixed=readFileSync('src/save.mjs','utf8').includes('partial')
    writeFileSync(file,JSON.stringify({schemaVersion:1,runId,cases:[
      {id:'partial',status:'passed',observed:'OK'},
      {id:'extra',status:fixed?'passed':'failed',observed:'other'}]}))`)
  const before=await f.check()
  assert.equal(before.status,'failed')
  f.add({...bug,task,key:'AC-1/TASK-17/local/mixed/partial',before:before.snapshot})
  f.fix()
  assert.equal((await f.check()).status,'passed')
  assert.ok(codes(f.view(task)).includes('REGRESSION_REQUIRED'))
})
