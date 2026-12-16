import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cli, fixture, id, observation, run, save, work } from './fixture.mjs'
import { audit } from '../dist/project/audit.js'
import { inspect, record, start } from '../dist/project/files.js'
import { setup, sample, id as saveId } from './save.mjs'

const debt = {kind:'debt',task:id,id:'D-1',owner:'team',reason:'duplicate steps',risk:'errors',
  condition:'one step',due:'2000-01-01'}
function defect(f) {
  f.observe({...observation,status:'failed',observed:'No link'})
  return {kind:'defect',task:id,id:'BUG-1',key:'AC-1',before:f.inspectNow().data.snapshot,
    observed:'No link',impact:'Lost navigation',reproduction:'Open README',condition:'Follow link'}
}
const call = (f,...args)=>run([...f.args,...args])
const put = (f,entry,author='dev')=>run([...f.args,'record',id,'--author',author,'--input','-'],entry)
const folder = f=>join(f.loc.state,'records',id)
const read = file=>JSON.parse(readFileSync(file,'utf8'))
const journal = f=>readdirSync(folder(f)).sort().map(name=>read(join(folder(f),name)))
const legacy = (f,key,entry,author='dev')=>save(join(folder(f),key+'.json'),{
  schemaVersion:1,projectId:f.target.projectId,workId:id,id:key,time:'2026-01-01T00:00:00Z',author,entry
})
function writeAsync(f,entry,author='dev') {
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,...f.args,'record',id,'--author',author,'--input','-','--json'],{windowsHide:true})
    let stdout=''
    child.stdout.setEncoding('utf8').on('data',data=>stdout+=data)
    child.on('error',reject)
    child.on('close',exit=>{
      try {resolve({exit,...JSON.parse(stdout)})} catch (e) {reject(e)}
    })
    child.stdin.end(JSON.stringify(entry))
  })
}
function text(f,...args) {
  const cmd=spawnSync(process.execPath,[cli,...f.args,...args],{encoding:'utf8'})
  assert.equal(cmd.stderr,'')
  return {exit:cmd.status,body:cmd.stdout}
}

for (const kind of ['defect','debt']) {
  test('S1 D1/D6: retry and conflicting '+kind+' preserve history and review',t=>{
    const f=fixture(t)
    const entry=kind==='defect'?defect(f):debt
    const first=put(f,entry)
    assert.equal(first.exit,0)
    const before=journal(f),review=f.inspectNow().data.review
    const again=put(f,{...entry,id:entry.id.toLowerCase()})
    assert.equal(again.exit,0)
    assert.equal(again.data.recordId,first.data.recordId)
    assert.equal(f.inspectNow().data.review,review)
    const changed=kind==='debt'?{...entry,owner:'new owner'}:{...entry,before:'a'.repeat(64)}
    for (const result of [put(f,entry,'other'),put(f,{...entry,condition:'other'}),put(f,changed)]) {
      assert.equal(result.exit,3)
      assert.equal(result.reasons[0].code,'RECORD_CONFLICT')
    }
    f.set('after')
    assert.equal(put(f,entry).data.recordId,first.data.recordId)
    assert.deepEqual(journal(f),before)
    assert.equal(call(f,'status').exit,0)
    const row=call(f,'verify',id)
    if(kind==='defect') assert.ok(row.reasons.some(r=>r.code==='BLOCKER'))
    else assert.deepEqual(row.data.debts.map(d=>d.overdue),[true])
  })

  test('S1 D1/D6: two CLI processes, same or conflicting '+kind,async t=>{
    for(const variant of ['same','condition','author']){
      const f=fixture(t,{external:false})
      const a=kind==='defect'?defect(f):debt
      const b=variant==='condition'?{...a,condition:'different'}:a
      const author=variant==='author'?'another':'dev'
      const results=await Promise.all([writeAsync(f,a),writeAsync(f,b,author)])
      assert.deepEqual(results.map(r=>r.exit).sort(),variant==='same'?[0,0]:[0,3])
      const written=journal(f).filter(r=>r.entry.kind===kind)
      assert.equal(written.length,1)
      for(const [index,row] of results.entries()) {
        if(row.exit===0){
          assert.equal(row.data.recordId,written[0].id)
          assert.deepEqual(written[0].entry,[a,b][index])
          assert.equal(written[0].author,['dev',author][index])
        } else assert.equal(row.reasons[0].code,'RECORD_CONFLICT')
      }
      const list=call(f,'status')
      assert.equal(list.exit,0)
      const [row]=list.data.works
      if(kind==='defect') assert.ok(row.issues.some(r=>r.code==='BLOCKER'))
      else assert.deepEqual(row.debts.map(d=>d.overdue),[true])
    }
  })

  test('S1 D1/D6: legacy '+kind+' duplicates stay visible, conflicts block acceptance',t=>{
    const f=fixture(t)
    const a=kind==='defect'?defect(f):debt
    legacy(f,'first',a)
    legacy(f,'second',{...a,id:a.id.toLowerCase()})
    const before=journal(f)
    const v=call(f,'status',id)
    assert.equal(v.exit,0)
    assert.equal(v.data.history.filter(h=>h.entry.kind===kind).length,2)
    if(kind==='defect') assert.equal(call(f,'status').data.stats.records.defect,1)
    assert.equal((kind==='defect'?v.data.blockers:v.data.debts).length,1)
    assert.equal(put(f,a).data.recordId,'first')
    assert.deepEqual(journal(f),before)
    f.set('after')
    f.observe()
    record(f.loc,id,{kind:'claim',task:id,status:'done'})
    f.decide()
    if(kind==='debt') assert.equal(audit(f.loc,f.owner).exit,0)
    legacy(f,'third',a,'another')
    const conflict=journal(f)
    const row=call(f,'status',id)
    assert.equal(row.exit,3)
    assert.equal(row.data.history.filter(h=>h.entry.kind===kind).length,3)
    const blocked=call(f,'verify',id)
    assert.equal(blocked.exit,3)
    assert.ok(blocked.reasons.some(r=>r.code==='RECORD_CONFLICT'))
    assert.equal(call(f,'status').exit,3)
    assert.equal(call(f,'audit','--done').exit,3)
    assert.equal(put(f,a).exit,3)
    const gate=audit(f.loc,f.owner)
    assert.equal(gate.exit,3)
    assert.ok(gate.issues.some(i=>i.code==='RECORD_CONFLICT'))
    assert.deepEqual(journal(f),conflict)
  })
}

test('S1 D6: debt identity includes work and kind, a defect still blocks',t=>{
  const f=fixture(t)
  const bug=defect(f)
  record(f.loc,id,bug)
  record(f.loc,id,{...debt,id:bug.id})
  save(join(f.loc.state,'work','OTHER.json'),{...work,id:'OTHER'})
  start(f.loc,'OTHER')
  record(f.loc,'OTHER',{...debt,task:'OTHER',id:bug.id,owner:'another'})
  assert.equal(inspect(f.loc,'OTHER').data.debts[0].owner,'another')
  assert.equal(f.inspectNow().data.debts[0].owner,'team')
  assert.ok(f.inspectNow().issues.some(i=>i.code==='BLOCKER'))
})

function partial(f,bad,good,file) {
  const list=call(f,'status')
  assert.equal(list.exit,2)
  assert.equal(list.result,'incomplete')
  assert.equal(list.data.incomplete,true)
  assert.ok(list.data.works.some(w=>w.id===good))
  assert.equal(list.data.errors[0].id,bad)
  assert.ok(list.data.errors[0].path.endsWith(file))
  assert.ok(list.reasons.some(i=>i.ref===bad))
  const output=text(f,'status')
  assert.equal(output.exit,list.exit)
  for(const s of ['Неполный список',good,bad,file,list.data.errors[0].message])assert.ok(output.body.includes(s),s)
  assert.equal(call(f,'status',good).exit,0)
}
test('S1 D4: exclusions change leaves new work readable, old baseline remains strict',t=>{
  const f=fixture(t,{external:false})
  const base=join(f.loc.state,'baselines',id+'.json')
  const original=readFileSync(base)
  const project=join(f.loc.state,'project.json')
  const config=read(project)
  save(project,{...config,excludeDirs:['build']})
  save(join(f.loc.state,'work','OTHER.json'),{...work,id:'OTHER'})
  start(f.loc,'OTHER')
  partial(f,id,'OTHER',base)
  assert.equal(call(f,'verify',id).exit,2)
  assert.equal(call(f,'audit','--done').exit,2)
  assert.deepEqual(readFileSync(base),original)
  save(project,{...config,schemaVersion:9})
  const list=call(f,'status')
  assert.equal(list.exit,2)
  assert.equal(list.data,null)
})
test('S14 D4: addressed status exposes history but no current credit, even with a passing handoff',t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  const {snapshot,revision}=f.inspectNow().data
  const transfer=record(f.loc,id,{kind:'handoff',parents:[],snapshot,
    completed:'Checked',remaining:'Decision',obstacles:[],next:'Review'})
  const base=join(f.loc.state,'baselines',id+'.json')
  const bytes=readFileSync(base)
  const rows=journal(f)
  const project=join(f.loc.state,'project.json')
  save(project,{...read(project),excludeDirs:['.idea']})
  const all=call(f,'status',id)
  assert.equal(all.exit,2)
  assert.equal(all.result,'error')
  assert.equal(all.reasons[0].code,'INVALID_DATA')
  assert.equal(all.data.historyOnly,true)
  assert.equal(all.data.revision,revision)
  assert.deepEqual(all.data.excludeDirs,[])
  assert.deepEqual(all.data.currentExcludeDirs,['.idea'])
  assert.deepEqual(all.data.heads,[transfer.recordId])
  assert.equal(all.data.history.length,2)
  assert.equal(all.data.summary,undefined)
  assert.equal(all.data.snapshot,undefined)
  const short=call(f,'status',id,'--brief')
  assert.equal(short.exit,2)
  assert.equal(short.data.recordCount,2)
  assert.equal(short.data.history,undefined)
  assert.equal(short.data.next,'Review')
  assert.match(text(f,'status',id).body,/Только история работы/)
  assert.doesNotMatch(text(f,'status',id).body,/Готово к ревью/)
  for (const command of ['verify','resume']) {
    const r=call(f,command,id)
    assert.equal(r.exit,2)
    assert.equal(r.data,null)
  }
  assert.equal(put(f,{kind:'note',text:'Should not write'}).exit,2)
  assert.deepEqual(readFileSync(base),bytes)
  assert.deepEqual(journal(f),rows)
  const h=join(folder(f),transfer.recordId+'.json')
  save(h,{...read(h),author:'tampered'})
  assert.equal(call(f,'status',id).data,null)
})

test('S14: no handoff stays missing, damaged or foreign baseline cannot produce history',t=>{
  const f=fixture(t,{external:false})
  f.set('after')
  f.observe()
  const project=join(f.loc.state,'project.json')
  save(project,{...read(project),excludeDirs:['build']})
  const all=call(f,'status',id)
  assert.deepEqual(all.data.heads,[])
  assert.equal(all.data.history.length,1)
  assert.equal(all.data.next,undefined)
  const file=join(f.loc.state,'baselines',id+'.json')
  const before=read(file)
  for(const changed of [{projectId:'other'},{files:[['README.md','bad']]},{schemaVersion:22}]) {
    save(file,{...before,...changed})
    const damaged=call(f,'status',id)
    assert.equal(damaged.exit,2)
    assert.equal(damaged.data,null)
  }
  save(file,before)
  const [manual]=journal(f)
  manual.entry.observation.observed='rewritten'
  save(join(folder(f),manual.id+'.json'),manual)
  const damaged=call(f,'status',id)
  assert.equal(damaged.exit,2)
  assert.equal(damaged.data,null)
  assert.match(damaged.reasons[0].message,/Изменено ручное наблюдение/)
})

test('S1 D14: incomplete draft is local to the row, fixed draft restores the list',t=>{
  const f=fixture(t)
  const file=join(f.loc.state,'work','DRAFT.json')
  const draft={...work,id:'DRAFT'}
  save(file,{...draft,criteria:[]})
  partial(f,'DRAFT',id,'DRAFT.json')
  assert.equal(call(f,'resume','DRAFT','--start').exit,2)
  save(file,draft)
  const list=call(f,'status')
  assert.equal(list.exit,0)
  assert.equal(list.result,'list')
  assert.ok(!list.data.incomplete)
  assert.equal(list.data.works.length,2)
  assert.equal(call(f,'verify',id).exit,1)
})

test('S1 D4: shared tasks stay blocked when a related baseline has other exclusions',t=>{
  const f=setup(t)
  save(f.projectFile,{...f.project,excludeDirs:['build']})
  save(join(f.loc.state,'work','SHARED.json'),{...sample(),id:'SHARED'})
  start(f.loc,'SHARED')
  const list=call(f,'status')
  assert.equal(list.result,'incomplete')
  assert.deepEqual(list.data.errors.map(e=>e.id),[saveId,'SHARED'])
  assert.ok(list.data.errors.every(e=>e.path.endsWith(saveId+'.json')))
  assert.equal(call(f,'verify','SHARED','--task','TASK-17').exit,2)
  assert.equal(call(f,'status','SHARED').data,null)
  assert.equal(call(f,'status',saveId).data.historyOnly,true)
  assert.equal(call(f,'audit','--done').exit,2)
  assert.doesNotMatch(text(f,'status').body,/Работ пока нет|Готово к ревью/)
})

test('S1 D14: invalid filename and invalid JSON do not erase readable rows',t=>{
  const f=fixture(t)
  save(join(f.loc.state,'baselines','unfinished copy.json'),{})
  save(join(f.loc.state,'work','ignored.txt'),{})
  writeFileSync(join(f.loc.state,'work','BROKEN.json'),'{')
  const list=call(f,'status')
  assert.equal(list.exit,2)
  assert.deepEqual(list.data.works.map(w=>w.id),[id])
  assert.deepEqual(list.data.errors.map(e=>e.id).sort(),['BROKEN','ignored.txt','unfinished copy.json'])
  assert.equal(list.data.errors.find(e=>e.id==='BROKEN').code,'INVALID_JSON')
  assert.equal(call(f,'status',id).exit,0)
  assert.notEqual(call(f,'audit','--done').exit,0)
})

test('S1 D14: a broken journal points to the exact file and preserves other rows',t=>{
  const f=fixture(t)
  save(join(f.loc.state,'work','OTHER.json'),{...work,id:'OTHER'})
  start(f.loc,'OTHER')
  const file=join(folder(f),'bad.json')
  save(file,{})
  writeFileSync(file,'{')
  partial(f,id,'OTHER',file)
  assert.equal(call(f,'verify',id).exit,2)
})

test('S1: same debt cannot be reassigned to another task by a retry',t=>{
  const f=setup(t)
  const first={...debt,task:'TASK-17'}
  f.add(first)
  assert.throws(()=>f.add({...first,task:'TASK-18'}),{code:'RECORD_CONFLICT'})
  assert.deepEqual(f.view().data.debts.map(d=>d.task),['TASK-17'])
})

test('S1 D14: a journal conflict takes priority over an unreadable draft',t=>{
  const f=fixture(t)
  legacy(f,'first',debt)
  legacy(f,'second',{...debt,owner:'other'})
  save(join(f.loc.state,'work','DRAFT.json'),{})
  const r=call(f,'status')
  assert.equal(r.exit,3)
  assert.equal(r.result,'incomplete')
  assert.deepEqual(r.reasons.map(i=>i.code).sort(),['INVALID_DATA','RECORD_CONFLICT'])
  assert.equal(text(f,'status').exit,3)
})
