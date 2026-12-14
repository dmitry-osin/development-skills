import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, writeFileSync, renameSync, mkdirSync, symlinkSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { cli, folders, fixture, id, work, observation, save, run } from './fixture.mjs'
import { parseWork } from '../dist/core/model.js'
import { record } from '../dist/project/files.js'

for (const external of [false,true]) test('AT-26: standalone CLI, external=' + external, t => {
  const f = folders(t, external)
  const call = (args,input) => run([...f.args,...args],input)
  const preview = call(['init'])
  assert.equal(preview.result,'preview')
  assert.equal(existsSync(f.loc.state),false)
  assert.equal(call(['init','--apply','outdated']).exit,2)
  assert.equal(call(['init','--apply',preview.data.planId]).result,'initialized')
  assert.deepEqual(call(['init']).data.changes,[])
  save(f.file,work)
  assert.equal(call(['resume',id,'--start']).result,'started')
  assert.equal(call(['resume',id,'--start']).exit,3)
  const before = call(['verify',id])
  assert.equal(before.exit,1)
  assert.ok(before.reasons.some(r=>r.code==='NO_CHANGE'))
  f.set('after')
  const changed = call(['verify',id])
  assert.equal(changed.exit,1)
  assert.deepEqual(changed.data.diff,[{path:'README.md',kind:'modified'}])
  const entry = {kind:'manual',snapshot:before.data.snapshot,observation}
  assert.equal(call(['record',id,'--input','-'],entry).exit,1)
  entry.snapshot = changed.data.snapshot
  assert.equal(call(['record',id,'--input','-'],entry).exit,0)
  const ready = call(['verify',id])
  assert.equal(ready.exit,0)
  assert.equal(ready.result,'ready_for_review')
  const plain = spawnSync(process.execPath,[cli,...f.args,'verify',id],{encoding:'utf8'})
  assert.equal(plain.status,ready.exit)
  assert.match(plain.stdout,/ready_for_review/)
  assert.equal(call(['audit','--required']).exit,3)
  assert.equal(call(['close',id]).exit,2)
  if (external) {
    assert.deepEqual(readdirSync(f.root),['README.md'])
    assert.equal(run(['--state',f.loc.state,'--root',f.other,'verify',id]).exit,2)
  }
})

test('invalid input, duplicate criteria, unknown semantics and occupied state',t=>{
  for (const patch of [{schemaVersion:2},{goal:' '},{id:'../id'},{paths:['../README.md']},
    {criteria:[]},{criteria:[work.criteria[0],work.criteria[0]]},{status:'Done'},
    {criteria:[{...work.criteria[0],expected:' '}]},{dependsOn:['Y']}]) {
    assert.throws(()=>parseWork({...work,...patch}),{code:'INVALID_DATA'})
  }
  const f = folders(t)
  save(join(f.loc.state,'unrelated.json'),{})
  assert.equal(run([...f.args,'init']).exit,2)
  assert.equal(run(['init'],undefined,[],{cwd:f.root}).exit,2)
  assert.equal(run(['--root',f.root,'--state',join(f.root,'nested'),'init']).exit,2)
})

test('corrupt work and unknown record are never silently ignored', t=>{
  const f=fixture(t)
  writeFileSync(f.file,'{')
  assert.equal(run([...f.args,'verify',id]).reasons[0].code,'INVALID_JSON')
  save(f.file,work)
  save(join(f.loc.state,'records',id,'fake.json'),{owner:true,decision:'accepted'})
  assert.equal(run([...f.args,'verify',id]).exit,2)
})

test('no write access: overview works, recording fails without touching the result', t=>{
  const f=fixture(t)
  f.set('after')
  const nodeArgs=['--permission','--allow-fs-read=*']
  const view=run([...f.args,'resume',id],null,nodeArgs)
  assert.equal(view.exit,0)
  const result=run([...f.args,'record',id,'--input','-'],{kind:'note',text:'note'},nodeArgs)
  assert.equal(result.exit,3)
  assert.equal(existsSync(join(f.loc.state,'records')),false)
})

test('bad observation cannot be hidden behind another passed on the same input', t=>{
  const f=fixture(t)
  f.set('broken')
  f.observe({...observation,status:'failed',observed:'Цель ссылки отсутствует'})
  f.observe()
  assert.ok(f.inspectNow().issues.some(i=>i.code==='FAILED'))
  f.set('after')
  assert.ok(f.inspectNow().issues.some(i=>i.code==='STALE'))
  f.observe()
  assert.deepEqual(f.inspectNow().issues,[])
})

test('changed paths include additions and removals, not only permitted targets', t=>{
  const f=fixture(t)
  renameSync(f.readme,join(f.root,'other.md'))
  assert.deepEqual(f.inspectNow().data.diff.map(d=>d.kind),['deleted','added'])
  assert.ok(f.inspectNow().issues.some(r=>r.code==='OUT_OF_SCOPE'))
})

test('state directory cannot redirect writes through a junction', t=>{
  const f=fixture(t)
  mkdirSync(join(f.loc.state,'records'))
  try {
    symlinkSync(f.other,join(f.loc.state,'records',id),'junction')
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('Permission to create the fixture junction is unavailable')
    throw error
  }
  assert.throws(()=>record(f.loc,id,{kind:'note',text:'note'}),{code:'INVALID_DATA'})
  assert.deepEqual(readdirSync(f.other),['README.md'])
})

test('internal workspace can be handed to the owner at a new path',async t=>{
  const f=fixture(t,{external:false})
  f.set('after')
  f.observe()
  await cp(f.root,f.other,{recursive:true})
  const result=run(['--root',f.other,'verify',id])
  assert.equal(result.result,'ready_for_review')
  assert.equal(result.data.review,f.inspectNow().data.review)
})

test('repeating an observation is idempotent, conflicting duplicates block the snapshot',t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  f.observe()
  assert.deepEqual(f.inspectNow().issues,[])
  f.observe({...observation,observed:'Второй ответ'})
  assert.ok(f.inspectNow().issues.some(i=>i.code==='DUPLICATE'))
})
