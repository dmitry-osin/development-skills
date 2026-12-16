import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixture, folders, id, work, save, run, cli } from './fixture.mjs'
import { setup, sample, id as parent } from './save.mjs'
import { chain } from './chain.mjs'
import { init, inspect, record, start } from '../dist/project/files.js'

const call=(f,...args)=>run([...f.args,...args])
const section=(f,key,name)=>call(f,'resume',key,'--section',name)
const review=(task,snapshot)=>({kind:'review',task,snapshot,scope:'Navigation',reviewer:'QA',
  findings:[{location:'README.md:3',impact:'Missing section',reproduction:'Follow the link',check:'Compare anchors'}]})

test('S7: persisted findings survive a new process, truncation, feedback, changes and a clean review',t=>{
  const f=fixture(t)
  f.set('broken')
  f.observe()
  const brief=()=>call(f,'resume',id,'--brief').data
  const post=entry=>run([...f.args,'record',id,'--input','-'],entry)
  const before=brief()
  assert.equal(before.reviewSummary.total,0)
  assert.equal(call(f,'verify',id).result,'ready_for_review')
  const row=review(id,before.snapshot)
  assert.equal(post(row).exit,0)
  assert.equal(post({kind:'claim',task:id,status:'done'}).exit,0)
  assert.equal(post({kind:'handoff',parents:[],snapshot:before.snapshot,completed:'Read',
    remaining:'Fix',obstacles:[],next:'Repeat '+'check '.repeat(4000)}).exit,0)
  const next=brief()
  assert.equal(next.truncated,true)
  assert.equal(next.blockerCount,1)
  assert.deepEqual(next.reviewSummary,{total:1,current:1,findings:1})
  assert.equal(next.summary.passed,1)
  assert.equal(section(f,id,'handoff').data.handoff.heads.length,1)
  const saved=section(f,id,'blockers').data
  assert.equal(saved.history,undefined)
  assert.deepEqual(saved.blockers[0].entry,row)
  assert.equal(saved.blockers[0].work,id)
  const verify=()=>call(f,'verify',id)
  const v=verify()
  assert.equal(v.result,'blocked')
  assert.equal(call(f,'audit','--done').exit,1)
  const feedback=()=>run([...f.args,'feedback','add','--input','-'],{work:id,title:'Test issue',
    severity:'medium',observed:'O',impact:'I',reproduction:'R',expected:'E'})
  assert.equal(feedback().result,'recorded')
  assert.equal(feedback().result,'duplicate')
  assert.equal(call(f,'feedback','list').data.total,1)
  assert.equal(verify().data.review,v.data.review)
  f.set('after')
  assert.notEqual(post(row).exit,0)
  f.observe()
  assert.equal(post({...row,snapshot:brief().snapshot,findings:[]}).exit,0)
  assert.deepEqual(brief().reviewSummary,{total:2,current:1,findings:1})
  assert.equal(verify().data.summary.passed,1)
  assert.equal(verify().result,'blocked')
})

test('S7/S9: shared prerequisites include the other work but exclude an unrelated review',t=>{
  const f=setup(t)
  const other=sample()
  other.id='OTHER'
  save(join(f.loc.state,'work','OTHER.json'),other)
  start(f.loc,other.id)
  f.add(review('TASK-18',f.view().data.snapshot))
  record(f.loc,other.id,review('TASK-17',inspect(f.loc,other.id).data.snapshot))
  const first=section(f,'TASK-17','blockers').data
  assert.deepEqual(first.blockers.map(b=>b.work),[other.id])
  assert.equal(first.reviewSummary.findings,1)
  const last=section(f,'TASK-18','blockers').data
  assert.equal(last.reviewSummary.findings,2)
  assert.equal(last.blockers.length,2)
  assert.equal(section(f,'TASK-18','checks').data.commands.length,2)
})

test('S8: physical external state is explicit, missing state and junctions give actionable errors',t=>{
  const f=fixture(t)
  for(const args of [['--root',f.root,'feedback','list'],['feedback','collect',f.root]]) {
    const result=run(args)
    assert.equal(result.exit,2)
    assert.equal(result.reasons[0].code,'ENOENT')
    assert.match(result.reasons[0].message,/--state.*collect.*--input/)
  }
  const link=join(f.other,'alias')
  assert.match(call(f,'feedback','collect',f.root).reasons[0].message,/collect --input FILE/)
  assert.equal(run(['feedback','collect','--input','-'],[{root:f.root,state:f.loc.state}]).data.total,0)
  symlinkSync(f.loc.state,link,process.platform==='win32'?'junction':'dir')
  const error=run(['--root',f.root,'--state',link,'feedback','list'])
  assert.equal(error.exit,2)
  assert.match(error.reasons[0].message,/--state.*физический/)
  assert.equal(call(f,'feedback','list').data.total,0)
})

test('S9: a section is read-only and incompatible options never start work',t=>{
  const f=folders(t)
  init(f.loc,init(f.loc).planId)
  save(f.file,work)
  for(const args of [['--start','--section','checks'],['--brief','--section','handoff'],['--section','bad'],['--section=']])
    assert.equal(call(f,'resume',id,...args).exit,2)
  assert.equal(existsSync(join(f.loc.state,'baselines',id+'.json')),false)
})

test('S8: show both environments for a stale command only when the latest run differs',async t=>{
  const f=setup(t)
  f.fix()
  const attempt=await f.check()
  const old=attempt.environment.replace(/[^/]+$/,'0.1.0')
  save(join(f.loc.state,'runs',parent,'000001.json'),{...attempt,environment:old})
  const view=()=>call(f,'verify','TASK-17','--brief')
  const stale=view()
  assert.equal(stale.exit,1)
  assert.ok(stale.reasons.some(r=>r.code==='STALE' && r.message.includes(old+' → '+attempt.environment)))
  await f.check()
  writeFileSync(join(f.root,'src','extra.txt'),'change')
  const changed=view()
  assert.ok(changed.reasons.some(r=>r.code==='STALE' && !r.message.includes(old)))
})

test('S11: overlapping claims retain each path in JSON, one row per stale key in text',async t=>{
  const f=await chain(t,{setup,sample})
  const full=call(f,'resume',parent)
  const checks=section(f,'REGRESS','checks')
  assert.equal(checks.data.manual.length,8)
  assert.equal(checks.data.commands.length,0)
  assert.deepEqual(checks.data.summary,{total:9,passed:1,counts:{stale:8,passed:1}})
  assert.ok(JSON.stringify(checks).length<JSON.stringify(full).length)
  const audit=call(f,'audit','--done')
  assert.equal(audit.exit,1)
  assert.equal(audit.reasons.filter(r=>r.code==='STALE').length,20)
  assert.ok(audit.reasons.some(r=>r.message.includes('REGRESS → FLOW → RUNNER → PRESETS')))
  const text=spawnSync(process.execPath,[cli,...f.args,'audit','--done'],{encoding:'utf8'})
  assert.equal(text.status,audit.exit)
  assert.equal(text.stdout.split('\n').filter(line=>line.includes('STALE')).length,8)
  assert.match(text.stdout,/PRESETS.*\[FLOW, PRESETS, REGRESS, RUNNER\]/)
})

test('S10: one command covers several cases, each manual obligation still needs evidence',async t=>{
  const w=sample()
  const auto=w.criteria[0].checks[0],manual=w.criteria[1].checks[0]
  w.criteria[1].checks.push({...auto,task:'TASK-18',case:'second'},{...manual,check:'retry'})
  manual.profile='local'
  w.criteria[1].checks[2].profile='local'
  const f=setup(t,w,undefined,`import {writeFileSync} from 'node:fs'
    const [,,file,runId]=process.argv
    writeFileSync(file,JSON.stringify({schemaVersion:1,runId,cases:['partial','second'].map(id=>({id,status:'passed',observed:id}))}))`)
  const pending=()=>section(f,parent,'checks').data
  const first=pending()
  assert.equal(first.commands.length,1)
  assert.deepEqual(first.commands[0].items.map(i=>i.case),['partial','second'])
  assert.equal(first.manual.length,2)
  await f.check()
  const after=pending()
  assert.equal(after.commands.length,0)
  assert.equal(after.summary.passed,2)
  assert.equal(after.manual.length,2)
  f.fix()
  assert.equal(pending().commands[0].items.length,2)
  assert.equal(pending().summary.counts.stale,2)
})
