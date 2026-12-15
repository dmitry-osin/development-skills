import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, id, observation, run, save, work } from './fixture.mjs'
import { sample, config, setup, id as saveId } from './save.mjs'
import { audit, diagnose } from '../dist/project/audit.js'
import { runCheck } from '../dist/project/run.js'
import { inspect, overview, status, parallel, record, start, verify } from '../dist/project/files.js'

const peer='DOC-1'
function addPeer(f,paths=['report.md'],extra={}) {
  const b={...work,id:peer,paths,...extra}
  save(join(f.loc.state,'work',peer+'.json'),b)
  start(f.loc,peer)
}
function enable(f,own=id) {
  const ids=[own,peer]
  const preview=parallel(f.loc,ids,false)
  return parallel(f.loc,ids.reverse(),false,preview.planId)
}
const codes=r=>r.issues.map(i=>i.code)
const write=(f,path,text='report')=>writeFileSync(join(f.root,path),text)
const claim=(f,task)=>record(f.loc,task,{kind:'claim',task,status:'done'})

test('parallel: explicit preview, stale consent, opt out and no silent changes to original bases',t=>{
  const f=fixture(t,{external:false})
  addPeer(f)
  const base=join(f.loc.state,'baselines',id+'.json')
  const original=readFileSync(base)
  const args=[...f.args,'parallel',id,peer]
  const p=run(args)
  assert.equal(p.result,'preview')
  assert.equal(existsSync(p.data.path),false)
  write(f,'report.md')
  assert.ok(codes(f.inspectNow()).includes('OUT_OF_SCOPE'))
  assert.equal(run([...args,'--apply',p.data.planId]).exit,2)
  const live=run([...args,'--apply',run(args).data.planId])
  assert.equal(live.result,'configured')
  assert.deepEqual(f.inspectNow().data.parallel.foreign,[{path:'report.md',work:peer,kind:'added'}])
  assert.deepEqual(f.inspectNow().data.diff,[{path:'report.md',kind:'added'}])
  const clear=[...f.args,'parallel','--clear']
  const q=run(clear)
  assert.equal(q.result,'preview')
  assert.equal(run([...clear,'--apply',q.data.planId]).result,'cleared')
  assert.ok(codes(f.inspectNow()).includes('OUT_OF_SCOPE'))
  assert.deepEqual(readFileSync(base),original)
})

test('parallel: peer work cannot satisfy NO_CHANGE, missing evidence, Done or a blocker',t=>{
  const f=fixture(t)
  addPeer(f)
  enable(f)
  claim(f,id)
  write(f,'report.md')
  f.observe()
  assert.ok(codes(diagnose(f.loc)).includes('NO_CHANGE'))
  const check=()=>inspect(f.loc,peer)
  claim(f,peer)
  assert.ok(codes(diagnose(f.loc)).includes('MISSING_OBSERVATION'))
  const snapshot=check().data.snapshot
  record(f.loc,peer,{kind:'manual',snapshot,observation})
  f.set('after')
  f.observe()
  assert.deepEqual(codes(diagnose(f.loc)),[])
  assert.equal(check().data.snapshot,snapshot)
  const own=f.inspectNow().data
  write(f,'report.md','edited')
  assert.equal(f.inspectNow().data.review,own.review)
  assert.deepEqual(codes(diagnose(f.loc)),['STALE'])
  unlinkSync(join(f.root,'report.md'))
  assert.ok(codes(check()).includes('NO_CHANGE'))
  record(f.loc,id,{kind:'blocker',text:'Результат не воспроизводится'})
  write(f,'report.md')
  assert.ok(codes(verify(f.loc,id)).includes('BLOCKER'))
  write(f,'unknown.md')
  assert.ok(codes(check()).includes('OUT_OF_SCOPE'))
  assert.ok(codes(f.inspectNow()).includes('OUT_OF_SCOPE'))
})

test('parallel: reject draft, overlapping directories, shared tasks, changed conditions and peer baseline',t=>{
  const f=fixture(t)
  assert.throws(()=>enable(f))
  addPeer(f,['readme.MD/nested'])
  assert.throws(()=>enable(f),/Пересечение/)
  const g=setup(t)
  addPeer(g,['other'],{tasks:[{id:'TASK-17'}],criteria:[sample().criteria[0]]})
  assert.throws(()=>enable(g,saveId),/Повтор/)
  const h=fixture(t)
  addPeer(h)
  enable(h)
  const file=join(h.loc.state,'work',peer+'.json')
  const before=JSON.parse(readFileSync(file))
  const changed={...before,paths:['another.md']}
  save(file,changed)
  assert.throws(h.inspectNow)
  const path=join(h.loc.state,'baselines',peer+'.json')
  save(path,{...JSON.parse(readFileSync(path)),work:changed})
  assert.throws(h.inspectNow)
  unlinkSync(path)
  assert.throws(h.inspectNow)
})

test('parallel: no masking older changes, inputs, guard files or source',t=>{
  const f=fixture(t)
  write(f,'report.md','pre-existing difference')
  addPeer(f)
  enable(f)
  write(f,'report.md','second change')
  assert.ok(codes(f.inspectNow()).includes('OUT_OF_SCOPE'))
  const w=sample()
  w.paths=['src']
  const cfg=config()
  cfg.profiles[0].guards.push('quality')
  const g=setup(t,w,cfg)
  addPeer(g,['docs','tests','tools','quality'])
  enable(g,saveId)
  write(g,'docs/save.md','# SAVE-01\nChanged')
  write(g,'tests/extra.js')
  write(g,'tools/report.mjs','')
  save(join(g.root,'quality','suite.json'),{})
  const row=g.view()
  assert.equal(row.data.parallel.foreign.length,0)
  assert.ok(codes(row).includes('SOURCE_CHANGED'))
  assert.equal(codes(row).filter(code=>code==='OUT_OF_SCOPE').length,4)
  assert.ok(row.data.changedChecks.length>=3)
})

test('parallel: runs see isolated inputs, changed sibling does not stale the run, wrong own content does',async t=>{
  const script=readFileSync(new URL('../examples/save/tools/report.mjs',import.meta.url),'utf8')
  const f=setup(t,sample(),config(),script+"\nimport {existsSync as present} from 'node:fs'; if(present('report.md')) process.exitCode=1\n")
  addPeer(f)
  enable(f,saveId)
  assert.equal((await f.check()).status,'failed')
  f.fix()
  write(f,'report.md')
  assert.equal((await f.check()).status,'passed')
  const before=f.view('TASK-17').data
  write(f,'report.md','another version')
  const after=f.view('TASK-17')
  assert.deepEqual(after.issues,[])
  assert.equal(after.data.snapshot,before.snapshot)
  assert.equal(after.data.review,before.review)
  write(f,'src/save.mjs','broken')
  assert.ok(codes(f.view('TASK-17')).includes('STALE'))
})

test('parallel: owner must pin group, never accept a mixed delivery even with a passing scoped review',t=>{
  const f=fixture(t)
  addPeer(f)
  const group=enable(f).group
  f.set('after')
  f.observe()
  f.decide()
  const gate=()=>audit(f.loc,f.owner)
  assert.ok(codes(gate()).includes('PARALLEL_SCOPE'))
  save(f.targetFile,{...f.target,parallel:group})
  assert.equal(gate().exit,0)
  write(f,'report.md')
  assert.deepEqual(codes(gate()),['PARALLEL_DELIVERY'])
  assert.equal(gate().exit,1)
  assert.deepEqual(codes(f.inspectNow()),[])
  f.set('before')
  assert.ok(codes(gate()).includes('NO_CHANGE'))
  assert.ok(codes(gate()).includes('STALE_DECISION'))
})

test('parallel: owner repeat includes unchanged peer originals and refuses subsequent mixed delivery',async t=>{
  const script=readFileSync(new URL('../examples/save/tools/report.mjs',import.meta.url),'utf8')
  const f=setup(t,sample(),config(),script+"\nimport {existsSync as present} from 'node:fs'; if(present('README.md')) process.exitCode=1\n")
  addPeer(f,['README.md'])
  enable(f,saveId)
  f.fix()
  assert.equal((await f.check()).status,'passed')
  assert.equal((await f.check({repeat:true})).status,'failed')
  write(f,'README.md','changed')
  await assert.rejects(f.check({repeat:true}),{code:'PARALLEL_DELIVERY'})
})

test('parallel: disjoint commands run together with separate reports, attempts and handoffs',async t=>{
  const cfg=config()
  cfg.profiles.push({id:'doc',cwd:'.',inputs:['README.md'],guards:['tools'],
    checks:[{id:'read',program:'node',args:['-e',"const fs=require('node:fs'); if(fs.existsSync('src/save.mjs') || fs.readFileSync('README.md','utf8')!=='ok') process.exitCode=1"],timeoutSeconds:10}]})
  const f=setup(t,sample(),cfg)
  addPeer(f,['README.md'],{tasks:[{id:'READ'}],criteria:[{id:'AC-1',expected:'Документ доступен',
    checks:[{type:'command',task:'READ',profile:'doc',check:'read'}]}]})
  enable(f,saveId)
  f.fix()
  write(f,'README.md','ok')
  const options={profile:'doc',check:'read'}
  const {planId}=await runCheck(f.loc,peer,options)
  const [a,b]=await Promise.all([f.check(),runCheck(f.loc,peer,{...options,apply:planId})])
  assert.deepEqual([a.status,b.status],['passed','passed'])
  assert.notEqual(a.runId,b.runId)
  const before=overview(f.loc,peer).data
  record(f.loc,peer,{kind:'handoff',parents:[],snapshot:before.snapshot,completed:'Прочитан README',
    remaining:'Приёмка',obstacles:[],next:'Показать владельцу'})
  write(f,'src/save.mjs','broken')
  const after=overview(f.loc,peer).data
  assert.equal(after.handoff.status,'current')
  assert.equal(after.review,before.review)
  assert.equal(after.attempts[0].runId,b.runId)
  const rows=status(f.loc).works
  assert.equal(rows.find(r=>r.id===peer).summary.passed,1)
  assert.equal(rows.find(r=>r.id===saveId).summary.passed,0)
})

test('parallel: peer file map cannot hide unplanned siblings or global check changes',t=>{
  const f=fixture(t)
  addPeer(f,['docs'],{fileMap:[{kind:'new',path:'docs/expected',owner:'doc',dependsOn:[],criterion:'AC-1'}]})
  enable(f)
  save(join(f.root,'docs','expected'),{})
  save(join(f.root,'docs','extra'),{})
  assert.deepEqual(f.inspectNow().data.parallel.foreign.map(c=>c.path),['docs/expected'])
  assert.ok(codes(f.inspectNow()).includes('OUT_OF_SCOPE'))
  assert.ok(codes(inspect(f.loc,peer)).includes('UNPLANNED_FILE'))
  const g=setup(t)
  addPeer(g)
  enable(g,saveId)
  write(g,'tools/report.mjs','')
  assert.ok(codes(inspect(g.loc,peer)).includes('OUT_OF_SCOPE'))
  assert.equal(inspect(g.loc,peer).data.changedChecks.length,1)
})
