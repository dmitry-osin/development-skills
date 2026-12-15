import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { run, save } from './fixture.mjs'
import { setup, config, sample, id } from './save.mjs'

test('ezMD: nested build outputs and pnpm links are excluded explicitly and consistently', async t=>{
  const project={...config(),excludeDirs:['web/node_modules','target']}
  const f=setup(t,sample(),project)
  const before=f.view().data.snapshot
  const packages=join(f.root,'web','node_modules')
  mkdirSync(packages,{recursive:true})
  symlinkSync(f.other,join(packages,'lib'),'junction')
  save(join(f.root,'target','generated.json'),1)
  assert.equal(f.view().data.snapshot,before)
  save(f.projectFile,{...project,excludeDirs:['target','web/node_modules']})
  assert.equal(f.view().data.snapshot,before)
  assert.equal((await f.check()).status,'failed')
  f.fix()
  assert.equal((await f.check()).status,'passed')
  f.add({kind:'claim',status:'done',task:'TASK-17'})
  const audit=()=>run([...f.args,'audit','--done'])
  assert.equal(audit().result,'diagnostic_only')
  save(join(f.root,'target-new','generated.json'),2)
  assert.ok(audit().reasons.some(r=>r.code==='OUT_OF_SCOPE'))
  save(f.projectFile,{...project,excludeDirs:[...project.excludeDirs,'target-new']})
  assert.throws(f.view,/Изменились исключения/)
  assert.equal(audit().exit,2)
})

test('ezMD: no globs, services, work, profile, artifact or command inputs may be hidden', t=>{
  const w=sample(), project=config()
  w.paths=['src']
  w.criteria[1].checks[0].artifact='proof/launch.txt'
  project.profiles[0].checks[0].args.push('./bin/test')
  for(const path of ['.','../web','**/node_modules','.devskills','.git','src','src/internal',
    'docs','tests','tools','tools/private','proof','bin','README.md'])
    assert.throws(()=>setup(t,w,{...project,excludeDirs:[path]}),{code:'INVALID_DATA'},path)
  const f=setup(t,sample(),{...config(),excludeDirs:['cache']})
  symlinkSync(f.other,join(f.root,'cache'),'junction')
  assert.throws(f.view,/обычные каталоги/)
})

test('ezMD: failed run with a passing case explains both results without granting credit', async t=>{
  const f=setup(t,sample(),config(),[
    "import {writeFileSync} from 'node:fs'",
    "const [,,file,runId]=process.argv",
    "const cases=[{id:'partial',status:'passed',observed:'ok'},{id:'other',status:'failed',observed:'bad'}]",
    "writeFileSync(file,JSON.stringify({schemaVersion:1,runId,cases}))",
    "process.exitCode=1"
  ].join('\n'))
  f.fix()
  assert.equal((await f.check()).status,'failed')
  const row=run([...f.args,'verify',id,'--brief'])
  assert.equal(row.exit,1)
  assert.equal(row.data.summary.passed,0)
  assert.equal(row.data.outcomes[0].status,'failed')
  assert.equal(row.data.outcomes[0].caseStatus,'passed')
  assert.match(row.reasons.find(r=>r.code==='FAILED').message,/не засчитан/)
  writeFileSync(f.adapter,'')
  assert.equal(f.view().data.outcomes[0].caseResult,undefined)
})

test('ezMD: report only provable checkout conversions, keep evidence stale', t=>{
  const f=setup(t)
  execFileSync('git',['init','-q'],{cwd:f.root})
  const doctor=run([...f.args,'doctor','--brief']).data
  assert.ok(doctor.git.counts.untracked>0)
  assert.equal(doctor.git.untracked,undefined)
  const put=(name,text)=>writeFileSync(join(f.root,name),text)
  put('lf','пример\n')
  put('crlf','пример\r\n')
  put('binary','\0\n')
  put('content','one\n')
  const snapshot=f.view().data.snapshot
  f.add({kind:'handoff',parents:[],completed:'A',remaining:'B',obstacles:[],next:'C',snapshot})
  put('lf','пример\r\n')
  put('crlf','пример\n')
  put('binary','\0\r\n')
  put('content','two\r\n')
  const r=run([...f.args,'resume',id])
  assert.deepEqual(r.data.checkoutEol,{lf:['lf'],crlf:['crlf']})
  assert.equal(r.data.handoff.status,'changed')
  assert.notEqual(r.data.snapshot,snapshot)
  assert.equal(run([...f.args,'resume',id,'--brief']).data.checkoutEol.lf,1)
  assert.equal(run([...f.args,'verify',id]).exit,1)
})
