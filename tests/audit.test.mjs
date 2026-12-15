import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixture, folders, id, work, observation, save, run } from './fixture.mjs'
import { audit } from '../dist/project/audit.js'
import { record, start, init, inspect } from '../dist/project/files.js'
import { digest } from '../dist/core/model.js'

// Temporary fixtures exercise the decision logic, not the actual owner's deployment.
const issues = f => audit(f.loc,f.owner).issues.map(i=>i.code)
const fail = (f, code) => assert.throws(()=>audit(f.loc,f.owner),{code})

test('S5 D4/D10: start and owner use the same baseline with exclusions, including old file order',t=>{
  const f=folders(t,false)
  const {projectId}=init(f.loc,init(f.loc).planId)
  save(join(f.loc.state,'project.json'),{schemaVersion:1,projectId,root:'.',excludeDirs:['build']})
  save(f.file,work)
  const {baseline}=start(f.loc,id)
  const file=join(f.loc.state,'baselines',id+'.json')
  const stored=JSON.parse(readFileSync(file,'utf8'))
  assert.equal(digest(stored),baseline)
  f.set('after')
  const view=()=>inspect(f.loc,id).data
  record(f.loc,id,{kind:'manual',snapshot:view().snapshot,observation})
  const {review}=view()
  const target={schemaVersion:1,projectId,baseline,root:f.root,state:f.loc.state,workId:id,current:1}
  const policy=join(f.owner,'target.json')
  save(policy,target)
  save(join(f.owner,'decisions','000001.json'),{schemaVersion:1,sequence:1,decision:'accepted',
    review,reviewer:'fixture',time:new Date().toISOString(),observations:[observation]})
  assert.equal(audit(f.loc,f.owner).result,'accepted')
  const {files,excludeDirs,git,...other}=stored
  save(file,{...other,files,excludeDirs,git})
  const legacy=readFileSync(file)
  assert.equal(view().baseline,baseline)
  assert.equal(view().review,review)
  assert.equal(audit(f.loc,f.owner).result,'accepted')
  assert.deepEqual(readFileSync(file),legacy)
  save(policy,{...target,baseline:'0'.repeat(64)})
  assert.ok(issues(f).includes('BASE_MISMATCH'))
})

test('AT-27: actual CLI never uses a project or state file as authority', t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  f.decide()
  save(join(f.loc.state,'owner','target.json'),f.target)
  const working=[...f.args,'audit','--required']
  const result=run(working)
  assert.equal(result.exit,3)
  assert.equal(result.reasons[0].code,'NO_AUTHORITY')
  assert.equal(run([...working,'--owner',f.owner]).exit,2)
  assert.equal(run([...working,id]).exit,2)
  assert.equal(run([...f.args,'record',id,'--input','-'],
    {kind:'manual',snapshot:f.inspectNow().data.snapshot,observation,role:'owner'}).exit,2)
  assert.equal(run([...f.args,'verify',id]).result,'ready_for_review')
})

test('AT-27: unchanged result with all boxes marked still has no deliverable',t=>{
  const f=fixture(t)
  f.observe()
  f.decide()
  assert.deepEqual(issues(f),['NO_CHANGE'])
})

test('AT-27: broken link reported as passed by the author still needs owner observation',t=>{
  const f=fixture(t)
  f.set('broken')
  f.observe()
  assert.deepEqual(f.inspectNow().issues,[])
  const markdown=readFileSync(f.readme,'utf8')
  const target=markdown.match(/\]\(#([^)]+)\)/u)[1]
  assert.ok(!markdown.toLowerCase().includes('## '+target))
  fail(f,'NO_DECISION')
  f.decide({observations:[{...observation,status:'failed',observed:'Ссылка не соответствует заголовку'}]})
  assert.deepEqual(issues(f),['OWNER_CHECK_FAILED'])
  f.decide({decision:'rejected',observations:[]})
  fail(f,'NOT_APPROVED')
})

test('AT-27: current decision, unrelated note, changed bytes and new blocker',t=>{
  const f=fixture(t)
  f.set('after')
  const markdown=readFileSync(f.readme,'utf8')
  assert.ok(markdown.toLowerCase().includes('## '+markdown.match(/\]\(#([^)]+)\)/u)[1]))
  f.observe()
  f.decide()
  assert.deepEqual(issues(f),[])
  record(f.loc,id,{kind:'note',text:'Сессия завершена'})
  assert.deepEqual(issues(f),[])
  writeFileSync(f.readme,markdown+'!\n')
  assert.deepEqual(issues(f),['STALE','STALE_DECISION'])
  f.observe()
  assert.deepEqual(issues(f),['STALE_DECISION'])
  f.decide()
  assert.deepEqual(issues(f),[])
  record(f.loc,id,{kind:'blocker',text:'Обнаружена регрессия'})
  assert.ok(issues(f).includes('BLOCKER'))
})

test('AT-27: changing the original and the working contract together cannot shrink scope',t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  f.decide()
  const changed={...work,criteria:[{...work.criteria[0],expected:'Любой текст'}]}
  save(f.file,changed)
  assert.ok(issues(f).includes('SCOPE_CHANGED'))
  const file=join(f.loc.state,'baselines',id+'.json')
  const base=JSON.parse(readFileSync(file,'utf8'))
  save(file,{...base,work:changed})
  f.observe()
  assert.ok(issues(f).includes('BASE_MISMATCH'))
})

test('AT-27: omission or duplicate observations cannot replace a second criterion', t=>{
  const extra={...work.criteria[0],id:'AC-2',expected:'Раздел содержит инструкцию'}
  const f=fixture(t,{work:{...work,criteria:[...work.criteria,extra]}})
  f.set('after')
  f.observe()
  f.decide()
  assert.ok(issues(f).includes('MISSING_OBSERVATION'))
  f.observe({...observation,criterion:'AC-2'})
  f.decide({observations:[observation,observation]})
  assert.deepEqual(issues(f),['OWNER_CHECK_FAILED'])
  f.decide({observations:[observation,{...observation,criterion:'AC-2'}]})
  assert.deepEqual(issues(f),[])
  save(f.file,work)
  assert.ok(issues(f).includes('SCOPE_CHANGED'))
})

test('AT-27: revocation supersedes success and missing latest decision cannot restore it',t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  f.decide()
  assert.deepEqual(issues(f),[])
  const path=f.decide({decision:'revoked',observations:[]})
  fail(f,'NOT_APPROVED')
  unlinkSync(path)
  fail(f,'DECISION_CONFLICT')
})

test('AT-27: empty scope and unrelated project are not accepted', t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  f.decide()
  save(f.targetFile,{...f.target,workId:''})
  fail(f,'EMPTY_SCOPE')
  save(f.targetFile,{...f.target,root:f.other})
  fail(f,'WRONG_PROJECT')
  save(f.targetFile,{...f.target,projectId:'other'})
  assert.ok(issues(f).includes('BASE_MISMATCH'))
})

test('AT-27 fixture: separate read-only process recomputes positive and negative verdicts', t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  f.decide()
  function check() {
    const cmd=spawnSync(process.execPath,[
      '--permission','--allow-fs-read=*','--input-type=module','-e',
      `import {audit} from './dist/project/audit.js'
       import {writeFileSync} from 'node:fs'
       import assert from 'node:assert/strict'
       const [loc,dir] = JSON.parse(process.argv[1])
       assert.throws(()=>writeFileSync(dir+'/forbidden','x'),{code:'ERR_ACCESS_DENIED'})
       const verdict=audit(loc,dir)
       console.log(verdict.result)
       process.exitCode=verdict.exit`,
      JSON.stringify([f.loc,f.owner])
    ], {encoding:'utf8'})
    assert.equal(cmd.stderr,'')
    return [cmd.status,cmd.stdout.trim()]
  }
  assert.deepEqual(check(),[0,'accepted'])
  f.set('broken')
  assert.deepEqual(check(),[1,'blocked'])
})
