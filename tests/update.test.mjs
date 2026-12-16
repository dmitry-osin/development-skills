import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { folders, id, observation, run, save, work } from './fixture.mjs'
import { inspect, record, start, status, verify } from '../dist/project/files.js'
import { install } from '../dist/project/install.js'
import { version } from '../dist/core/check.js'

const path='.agents/skills/devskills-work/SKILL.md'
const read=file=>JSON.parse(readFileSync(file))
const hash=s=>createHash('sha256').update(s).digest('hex')
const codes=r=>r.issues.map(i=>i.code)
function kit(t,agents='codex') {
  const f=folders(t,false)
  const {loc}=f
  const p=install(loc,'init',agents)
  install(loc,'init',agents,p.planId)
  const file=join(f.root,path)
  const original=readFileSync(file)
  const inventory=join(loc.state,'install.json')
  const call=(...args)=>run([...f.args,...args])
  function legacy() {
    const rows=read(inventory)
    writeFileSync(file,'older release')
    for(const row of rows.files.filter(r=>r.agent==='codex')) {
      row.version='0.1.0'
      if(row.skill==='work') row.hash=hash('older release')
    }
    save(inventory,rows)
  }
  function update() {
    const p=install(loc,'update')
    assert.ok(p.planId)
    install(loc,'update',undefined,p.planId)
  }
  function begin(w=work) {
    save(f.file,w)
    start(loc,id)
    return join(loc.state,'baselines',id+'.json')
  }
  return {...f,fileSkill:file,original,inventory,call,legacy,update,begin}
}

test('update: installed agents only, read-only preview, version metadata and idempotence',t=>{
  const f=kit(t)
  f.legacy()
  const before=readFileSync(f.inventory)
  const doctor=f.call('doctor','--brief').data.skills
  assert.equal(doctor.status,'update_available')
  assert.deepEqual(doctor.resources.filter(r=>r.status==='outdated').map(r=>r.skill),['work'])
  assert.equal(f.call('update','--agents','claude').exit,2)
  const p=f.call('update')
  assert.equal(p.result,'preview')
  assert.deepEqual(p.data.changes,[f.fileSkill,f.inventory])
  assert.deepEqual(readFileSync(f.inventory),before)
  assert.equal(readFileSync(f.fileSkill,'utf8'),'older release')
  assert.equal(f.call('init','--agents','codex','--apply',p.data.planId).exit,2)
  assert.equal(f.call('update','--apply',p.data.planId).result,'updated')
  assert.deepEqual(readFileSync(f.fileSkill),f.original)
  assert.ok(read(f.inventory).files.every(r=>r.version===version))
  assert.equal(f.call('doctor').data.skills.status,'current')
  assert.equal(f.call('update').result,'current')
  assert.ok(!existsSync(join(f.root,'.claude')))
})

test('update: unknown project, external state, stale consent and changed copy refuse writes',t=>{
  for (const external of [false,true]) {
    const g=folders(t,external)
    assert.equal(run([...g.args,'update']).exit,2)
    assert.equal(existsSync(g.loc.state),false)
  }
  const f=kit(t,'claude,codex')
  f.legacy()
  const p=f.call('update')
  const rows=read(f.inventory)
  rows.files.reverse()
  save(f.inventory,rows)
  assert.equal(f.call('update','--apply',p.data.planId).exit,2)
  const q=f.call('update')
  const other=join(f.root,'.claude/skills/devskills-audit/SKILL.md')
  writeFileSync(other,'user text')
  assert.equal(f.call('doctor').data.skills.status,'conflict')
  assert.equal(f.call('update','--apply',q.data.planId).exit,3)
  assert.equal(readFileSync(f.fileSkill,'utf8'),'older release')
  assert.equal(f.call('update','--agents','codex').result,'preview')
  assert.equal(readFileSync(other,'utf8'),'user text')
})

test('update: exact replacements stay visible but never satisfy own change, history is retained',t=>{
  const f=kit(t)
  f.legacy()
  const base=f.begin()
  const prior=readFileSync(base)
  const snapshot=inspect(f.loc,id).data.snapshot
  record(f.loc,id,{kind:'manual',snapshot,observation})
  f.update()
  const check=()=>verify(f.loc,id)
  const row=check()
  assert.deepEqual(readFileSync(base),prior)
  assert.deepEqual(row.data.skillChanges,[{path,kind:'modified'}])
  assert.deepEqual(row.data.diff,row.data.skillChanges)
  assert.ok(codes(row).includes('NO_CHANGE'))
  assert.ok(codes(row).includes('STALE'))
  assert.equal(row.history.length,1)
  record(f.loc,id,{kind:'manual',snapshot:row.data.snapshot,observation})
  assert.deepEqual(codes(check()),['NO_CHANGE'])
  f.set('after')
  record(f.loc,id,{kind:'manual',snapshot:check().data.snapshot,observation})
  assert.deepEqual(codes(check()),[])
  writeFileSync(join(f.root,'.agents/skills/devskills-work/notes.md'),'unrelated')
  assert.ok(codes(check()).includes('OUT_OF_SCOPE'))
})

test('update: local edits, forged inventory and missing skill fail verification, missing copy can be restored',t=>{
  const f=kit(t)
  f.begin()
  f.set('after')
  const mismatches=()=>status(f.loc,{available:false}).stats.issuesByCode.SKILL_MISMATCH
  assert.equal(mismatches(),undefined)
  writeFileSync(f.fileSkill,'untrusted')
  assert.equal(mismatches(),1)
  const check=()=>verify(f.loc,id)
  assert.ok(codes(check()).includes('SKILL_MISMATCH'))
  const rows=read(f.inventory)
  rows.files.find(r=>r.skill==='work').hash=hash('untrusted')
  save(f.inventory,rows)
  assert.equal(f.call('update').result,'blocked')
  assert.ok(codes(check()).includes('OUT_OF_SCOPE'))
  assert.deepEqual(check().data.skillChanges,[])
  unlinkSync(f.fileSkill)
  assert.equal(f.call('doctor').data.skills.resources.find(r=>r.skill==='work').status,'missing')
  assert.ok(codes(check()).includes('SKILL_MISMATCH'))
  f.update()
  assert.equal(mismatches(),undefined)
  assert.deepEqual(readFileSync(f.fileSkill),f.original)
  assert.deepEqual(check().data.diff,[{path:'README.md',kind:'modified'}])
})

test('update: a declared dependency and first-time client installation remain application changes',t=>{
  const f=kit(t)
  f.legacy()
  f.begin({...work,fileMap:[{kind:'existing',path:'README.md',owner:'doc',criterion:'AC-1',dependsOn:[path]}]})
  f.update()
  const row=verify(f.loc,id)
  assert.ok(codes(row).includes('OUT_OF_SCOPE'))
  assert.deepEqual(row.data.skillChanges,[])
  const p=install(f.loc,'init','claude')
  install(f.loc,'init','claude',p.planId)
  assert.equal(codes(verify(f.loc,id)).filter(c=>c==='OUT_OF_SCOPE').length,6)
})

test('update: missing registry reports unmanaged copies, no adoption or implicit initialization',t=>{
  const f=kit(t)
  f.begin()
  unlinkSync(f.inventory)
  const d=f.call('doctor').data.skills
  assert.equal(d.status,'conflict')
  assert.ok(d.resources.every(r=>r.status==='unmanaged'))
  assert.ok(codes(verify(f.loc,id)).includes('SKILL_MISMATCH'))
  assert.equal(f.call('update').exit,2)
  assert.equal(f.call('init','--agents','codex').exit,3)
  assert.equal(existsSync(f.inventory),false)
})

test('update: recover interrupted install and refresh version metadata without rewriting current skills',t=>{
  const f=kit(t)
  const rows=read(f.inventory)
  for(const row of rows.files) row.version='earlier'
  save(f.inventory,rows)
  const p=f.call('update')
  assert.deepEqual(p.data.changes,[f.inventory])
  assert.equal(f.call('doctor').data.skills.status,'update_available')
  f.update()
  const interrupted=read(f.inventory)
  interrupted.files[0].previous=hash('before')
  save(f.inventory,interrupted)
  assert.equal(f.call('doctor').data.skills.resources[0].status,'interrupted')
  f.update()
  assert.equal(f.call('doctor').data.skills.status,'current')
})

test('update: CRLF conversion can be explicitly repaired only when registered LF bytes are reproduced',t=>{
  const f=kit(t)
  const converted=f.original.toString().replaceAll('\n','\r\n')
  writeFileSync(f.fileSkill,converted)
  const p=f.call('update')
  assert.equal(p.result,'preview')
  assert.equal(p.data.resources.find(r=>r.path===f.fileSkill).status,'line_endings')
  assert.equal(readFileSync(f.fileSkill,'utf8'),converted)
  writeFileSync(f.fileSkill,converted+'edit')
  assert.equal(f.call('update','--apply',p.data.planId).result,'blocked')
  writeFileSync(f.fileSkill,converted)
  f.update()
  assert.deepEqual(readFileSync(f.fileSkill),f.original)
})
