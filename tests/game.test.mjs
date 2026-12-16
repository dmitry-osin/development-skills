import test from 'node:test'
import assert from 'node:assert/strict'
import {copyFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fixture, folders, id, run, save} from './fixture.mjs'

const source=name=>new URL('../examples/game/'+name,import.meta.url)
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const work='GAME-01'
function game(t, script) {
  const f=folders(t,false)
  const call=(...args)=>run([...f.args,...args])
  for (const file of ['round.mjs','checks.mjs']) copyFileSync(source(file),join(f.root,file))
  if (script) writeFileSync(join(f.root,'checks.mjs'),script)
  const init=call('init')
  assert.equal(init.result,'preview')
  assert.equal(call('init','--apply',init.data.planId).result,'initialized')
  const config=join(f.loc.state,'project.json')
  save(config,{...read(config),profiles:[read(source('profile.json'))]})
  save(join(f.loc.state,'work',work+'.json'),read(source(work+'.json')))
  assert.equal(call('resume',work,'--start').exit,0)
  const args=['run',work,'--task','PLAY','--profile','local','--check','game']
  const preview=()=>call(...args)
  const apply=()=>{
    const plan=preview()
    assert.equal(plan.result,'preview')
    assert.deepEqual(plan.data.cases,['rules','transitions'])
    return call(...args,'--apply',plan.data.planId)
  }
  const verify=()=>call('verify',work,'--task','PLAY')
  const stats=()=>call('status','--brief').data.stats
  return {f,call,apply,preview,verify,stats}
}

test('AT-31: shipped example binds both cases to one attempt and keeps visual and device checks open',t=>{
  const {f,apply,verify,stats}=game(t)
  assert.equal(stats().runs.total,0)
  assert.equal(existsSync(join(f.loc.state,'runs')),false)
  const result=apply()
  assert.equal(result.result,'passed')
  const {runId,report}=result.data.attempt
  assert.equal(report.runId,runId)
  const current=verify()
  assert.equal(current.result,'blocked')
  assert.deepEqual(current.data.summary,{total:4,passed:2,counts:{passed:2,pending:2}})
  assert.deepEqual(current.reasons.map(r=>r.code),['MISSING_OBSERVATION','MISSING_OBSERVATION'])
  for (const o of current.data.outcomes.filter(o=>o.type==='cases')) {
    assert.equal(o.runId,runId)
    assert.equal(o.caseResult.id,o.case)
  }
  assert.deepEqual(stats().runs,{total:1,repeated:0})
  const entry={kind:'manual',snapshot:current.data.snapshot,
    observation:{criterion:'AC-1',key:'AC-1/PLAY/local/game/rules',status:'passed',observed:'PASS'}}
  assert.equal(run([...f.args,'record',work,'--input','-'],entry).exit,2)
  assert.deepEqual(verify(),current)
  // Introduce a real regression. A broken check must not keep its old credit.
  writeFileSync(join(f.root,'round.mjs'),readFileSync(source('round.mjs'),'utf8').replace('score + 1','score + 0'))
  assert.equal(verify().data.summary.counts.stale,2)
  const broken=apply()
  assert.equal(broken.result,'failed')
  assert.equal(broken.data.attempt.report.cases[0].status,'failed')
  assert.equal(verify().data.summary.passed,0)
  assert.deepEqual(stats().runs,{total:2,repeated:0})
})

// The fake producer reads its mode from the temporary harness outside the
// project. The snapshot stays identical across all five attempts.
const producer=String.raw`import {readFileSync, writeFileSync, appendFileSync} from 'node:fs'
import {basename} from 'node:path'
const [,,file,runId]=process.argv
const saved='../'+basename(file)
const mode=readFileSync('../mode','utf8')
appendFileSync('../calls',runId+'\n')
const cases=['rules','transitions'].map(id=>({id,status:'passed',observed:'test'}))
if(mode==='missing') cases.pop()
const fresh=JSON.stringify({schemaVersion:1,runId,cases})
if(mode==='ok') writeFileSync(saved,fresh)
if(mode==='text') console.log('PASS')
else writeFileSync(file,mode==='old'?readFileSync(saved):fresh,{flag:'wx'})
if(mode==='crash') process.kill(process.pid,'SIGKILL')
`

test('AT-31: previous report, missing case, crash after writing and plain PASS cannot replace a fresh report',t=>{
  const {f,apply,preview,verify,stats,call}=game(t,producer)
  const ids=[]
  const calls=join(f.root,'..','calls')
  const before=verify()
  assert.equal(call('doctor','--brief').exit,0)
  assert.equal(preview().result,'preview')
  assert.equal(stats().runs.total,0)
  assert.equal(existsSync(calls),false)
  for(const mode of ['ok','old','missing','crash','text']){
    writeFileSync(join(f.root,'..','mode'),mode)
    const result=apply()
    const a=result.data.attempt
    ids.push(a.runId)
    assert.equal(new Set(ids).size,ids.length)
    assert.equal(a.snapshot,before.data.snapshot)
    if(mode==='ok') assert.equal(result.result,'passed')
    else if(mode==='crash') assert.ok(['failed','crashed'].includes(a.status))
    else {
      assert.equal(a.exitCode,0)
      assert.equal(a.status,'error')
      if(mode==='old') assert.match(a.detail,/runId/)
      if(mode==='missing') assert.equal(a.report.cases.length,1)
    }
    if(mode!=='ok') assert.notEqual(result.exit,0)
    const current=verify()
    assert.equal(current.result,'blocked')
    assert.equal(current.data.summary.passed,mode==='ok'?2:0)
    for(const o of current.data.outcomes.filter(o=>o.type==='cases')) {
      assert.equal(o.runId,a.runId)
      assert.equal(o.status,a.status)
    }
    assert.deepEqual(stats().runs,{total:ids.length,repeated:ids.length-1})
    assert.deepEqual(call('status').data.stats,stats())
    assert.equal(call('doctor','--brief').exit,0)
    assert.deepEqual(readFileSync(calls,'utf8').trim().split('\n'),ids)
  }
})

test('AT-31: FIX-1 keeps the simple manual path without an execution profile',t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  assert.equal(run([...f.args,'verify',id]).result,'ready_for_review')
  const stats=run([...f.args,'status','--brief']).data.stats
  assert.equal(stats.records.manual,1)
  assert.equal(stats.runs.total,0)
  assert.equal(existsSync(join(f.loc.state,'runs')),false)
})
