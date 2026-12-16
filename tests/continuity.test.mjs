import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixture, folders, id, work, observation, save, run, cli } from './fixture.mjs'
import { setup, id as parent, sample } from './save.mjs'
import { init, inspect, overview, record, start, status } from '../dist/project/files.js'
import { audit, diagnose } from '../dist/project/audit.js'

const call=(f,...args)=>run([...f.args,...args])
const put=(f,w)=>save(join(f.loc.state,'work',w.id+'.json'),w)
const task='TASK-17'
const question={id:'Q-1',criterion:'AC-1',input:'Open help',outcomes:['First','Second'],
  impact:'Navigation target',question:'Which section?'}
const decision={previousExpected:work.criteria[0].expected,expected:'Second section',reason:'Confirmed in review'}
const revised={...work,criteria:[{...work.criteria[0],expected:decision.expected}],questions:[{...question,decision}]}

test('S4 D5: before start clarify in place, after start keep the original open and link a new draft',t=>{
  const g=folders(t,false)
  init(g.loc,init(g.loc).planId)
  put(g,{...work,questions:[question]})
  const first=call(g,'status',id).data
  assert.deepEqual(first.openQuestions,[question.id])
  put(g,revised)
  const updated=call(g,'status',id).data
  assert.notEqual(updated.revision,first.revision)
  assert.deepEqual(updated.openQuestions,[])
  start(g.loc,id)
  assert.equal(g.loc.external,false)
  assert.equal(inspect(g.loc,id).data.revision,updated.revision)

  const f=fixture(t)
  const path=join(f.loc.state,'baselines',id+'.json')
  const baseline=fs.readFileSync(path)
  f.set('after')
  f.observe()
  const {revision,snapshot}=f.inspectNow().data
  const post=item=>run([...f.args,'record',id,'--input','-'],{kind:'question',snapshot,item})
  assert.equal(post(question).exit,0)
  const reply=post({...question,decision})
  assert.equal(reply.exit,2)
  assert.match(reply.reasons[0].message,/goal/)
  const view=call(f,'resume',id,'--brief')
  assert.equal(view.data.revision,revision)
  assert.match(view.reasons.find(i=>i.code==='OPEN_QUESTION').message,/Q-1/)
  const next={...revised,id:'FIX-2',goal:'Clarify '+id+' revision '+revision+' question '+question.id}
  put(f,next)
  const draft=call(f,'status',next.id)
  assert.equal(draft.result,'draft')
  assert.equal(draft.data.goal,next.goal)
  assert.deepEqual(draft.data.questions[0].decision,decision)
  assert.deepEqual(fs.readFileSync(path),baseline)
  assert.deepEqual(f.inspectNow().data.questions,[question])
  f.decide()
  assert.ok(audit(f.loc,f.owner).issues.some(i=>i.code==='OPEN_QUESTION'))
  start(f.loc,next.id)
  f.target.workId=next.id
  f.decide()
  assert.ok(audit(f.loc,f.owner).issues.some(i=>i.code==='BASE_MISMATCH'))
})

for(const long of [false,true]) test('S4 D8: task links stay scoped across processes, truncated='+long,async t=>{
  const w=sample()
  if(long) w.goal='Меню '.repeat(4000)
  const f=setup(t,w)
  await f.check()
  f.fix()
  const pass=await f.check()
  const next='Проверить формат отчёта'
  f.add({kind:'handoff',task,parents:[],snapshot:pass.snapshot,completed:'Mixed',remaining:'Native',obstacles:[],next})
  const brief=()=>call(f,'resume',task,'--brief')
  const initial=brief()
  assert.ok(Buffer.byteLength(JSON.stringify(initial))<16384)
  assert.equal(!!initial.data.truncated,long)
  assert.equal(initial.scope.task,task)
  assert.equal(initial.data.task,task)
  assert.equal(initial.data.next,next)
  assert.equal(initial.data.summary.passed,1)
  for(const link of initial.data.links){
    const row=call(f,...link.split(' '))
    assert.equal(row.scope.task,task)
    assert.equal(row.exit,0)
    assert.equal(row.data.summary.total,1)
    if(link.startsWith('verify')) assert.equal(row.result,'ready_for_review')
  }
  const whole=call(f,...initial.data.parent.verify.split(' '))
  assert.equal(whole.result,'blocked')
  assert.equal(whole.data.summary.total,2)
  fs.writeFileSync(join(f.root,'src/edit.txt'),'later')
  const changed=brief()
  assert.equal(changed.data.summary.counts.stale,1)
  assert.equal(changed.data.lastCheckCurrent,false)
  assert.equal(changed.data.sinceCount,1)
  assert.ok(changed.reasons.some(i=>i.code==='STALE'))
  assert.ok(!changed.reasons.some(i=>i.code==='FAILED'))
})

function shared(t) {
  const f=setup(t)
  const second=sample()
  second.id='SAVE-02'
  second.tasks=[{id:task}]
  second.criteria=[{id:'AC-3',expected:'Check second spec',checks:[
    {type:'manual',task,profile:'local',check:'reopen',procedure:'Observe editor again'}]}]
  put(f,second)
  return {...f,second:start(f.loc,second.id)}
}
test('S4 D15: all views distinguish 1/2, 2/2 and a blocker on the second requirement',async t=>{
  const f=shared(t)
  await f.check()
  f.fix()
  await f.check()
  f.add({kind:'claim',task,status:'done'})
  const verify=()=>call(f,'verify',task)
  const check=(data,passed)=>{
    assert.equal(data.summary.total,2)
    assert.equal(data.summary.passed,passed)
    assert.deepEqual(data.byWork.map(r=>[r.work,r.summary.passed,r.summary.total]),
      [[parent,1,1],['SAVE-02',passed-1,1]])
  }
  const before=verify()
  assert.equal(before.result,'blocked')
  check(before.data,1)
  assert.deepEqual(before.data.outcomes.map(o=>o.work),[parent,'SAVE-02'])
  for(const args of [['status',task],['verify',task,'--brief'],['resume',task,'--brief']])
    check(call(f,...args).data,1)
  const text=spawnSync(process.execPath,[cli,...f.args,'status',task],{encoding:'utf8'})
  assert.match(text.stdout,/1\/2/)
  assert.match(text.stdout,/SAVE-02.*0\/1/)
  check(diagnose(f.loc).claims[0],1)
  await f.repeat(task)
  f.decide(task)
  assert.equal(f.gate().data.incomplete,true)
  assert.equal(f.gate().result,'blocked')
  const observation={criterion:'AC-3',key:'AC-3/TASK-17/local/reopen',status:'passed',observed:'OK'}
  record(f.loc,'SAVE-02',{kind:'manual',snapshot:inspect(f.loc,'SAVE-02').data.snapshot,observation})
  check(verify().data,2)
  assert.equal(verify().exit,0)
  const dir=join(f.owner,'related','SAVE-02')
  const {projectId,baseline}=f.second
  save(join(dir,'target.json'),{schemaVersion:1,projectId,baseline,root:f.root,state:f.loc.state,workId:'SAVE-02',current:1})
  save(join(dir,'decisions','000001.json'),{schemaVersion:1,sequence:1,decision:'accepted',
    review:inspect(f.loc,'SAVE-02').data.review,reviewer:'fixture',time:new Date().toISOString(),
    tasks:[task],observations:[observation],assessment:'Checked',rationale:'Both cases passed'})
  f.target.related=['SAVE-02']
  f.decide(task)
  assert.equal(f.gate().exit,0)
  check(f.gate().data,2)
  record(f.loc,'SAVE-02',{kind:'blocker',text:'Unresolved '.repeat(2000)})
  check(verify().data,2)
  assert.equal(verify().exit,1)
  const brief=call(f,'resume',task,'--brief')
  assert.equal(brief.data.truncated,true)
  assert.equal(brief.data.blockerCount,1)
  assert.ok(brief.data.codes.includes('BLOCKER'))
  assert.equal(f.gate().result,'blocked')
  assert.equal(call(f,'audit','--done').exit,1)
  fs.writeFileSync(join(f.loc.state,'work','SAVE-02.json'),'{')
  assert.notEqual(verify().exit,0)
  assert.match(verify().reasons[0].message,/Неполная область/)
  assert.equal(call(f,'status').data.incomplete,true)
})

test('S4 D15: diamond includes one leaf per work even with identical keys and overlapping claims',t=>{
  const w=sample()
  w.tasks=[{id:'ROOT',dependsOn:['LEFT','RIGHT']},{id:'LEFT',dependsOn:['LEAF']},
    {id:'RIGHT',dependsOn:['LEAF']},{id:'LEAF'},{id:'EXTRA'}].map(t=>({...t,kind:'verification'}))
  w.criteria=w.tasks.map(({id})=>({id,expected:'Ready',checks:[
    {type:'manual',task:id,profile:'local',check:'look',procedure:'Look'}]}))
  const f=setup(t,w)
  put(f,{...w,id:'SAVE-02'})
  start(f.loc,'SAVE-02')
  f.fix()
  for(const task of ['ROOT','LEAF']) f.add({kind:'claim',task,status:'done'})
  const project=call(f,'status').data
  assert.equal(project.stats.checks.total,10)
  assert.deepEqual(project.stats.checks.counts,{pending:10})
  assert.equal(project.stats.issuesByCode.MISSING_OBSERVATION,2)
  const v=call(f,'verify','ROOT')
  assert.equal(v.data.summary.total,8)
  assert.equal(v.data.outcomes.filter(o=>o.task==='LEAF').length,2)
  for (const leaf of v.data.outcomes.filter(o=>o.task==='LEAF'))
    assert.match(leaf.path,/^ROOT → (LEFT|RIGHT) → LEAF$/)
  assert.ok(!v.data.outcomes.some(o=>o.task==='EXTRA'))
  assert.equal(v.reasons.filter(i=>i.code==='MISSING_OBSERVATION').length,8)
  const d=call(f,'audit','--done')
  assert.equal(d.data.summary.total,8)
  assert.deepEqual(d.data.claims.map(c=>c.summary.total).sort(),[2,8])
})

test('S5 D14: a draft with an invalid source section cannot look valid in the list',t=>{
  const f=fixture(t)
  const draft={...work,id:'DRAFT',source:{path:'README.md',section:'missing'}}
  put(f,draft)
  const row=call(f,'status',draft.id)
  assert.equal(row.exit,2)
  const list=call(f,'status')
  assert.equal(list.exit,row.exit)
  assert.equal(list.data.incomplete,true)
  assert.equal(list.data.errors[0].message,row.reasons[0].message)
  assert.deepEqual(list.data.works.map(w=>w.id),[id])
  const legacy=join(f.root,'legacy.md')
  fs.writeFileSync(legacy,Buffer.from([35,32,0xc0,0xff]))
  put(f,{...draft,source:{path:'legacy.md',section:'ТЗ'}})
  const invalid=call(f,'status')
  assert.equal(invalid.exit,2)
  assert.equal(invalid.result,'incomplete')
  assert.equal(invalid.data.errors[0].path,legacy)
  assert.match(invalid.data.errors[0].message,/UTF-8/)
  assert.deepEqual(invalid.data.works.map(w=>w.id),[id])
  assert.equal(call(f,'status',draft.id).exit,2)
  const text=spawnSync(process.execPath,[cli,...f.args,'status'],{encoding:'utf8'})
  assert.equal(text.status,2)
  for (const s of [id,draft.id,'UTF-8',legacy]) assert.ok(text.stdout.includes(s))
  draft.source.section='Инструкция'
  put(f,draft)
  assert.equal(call(f,'status').exit,0)
})

test('S5 D13: list shares program hashes and the selected Markdown section across linked works',t=>{
  const f=shared(t)
  f.add({kind:'review',task,snapshot:f.view().data.snapshot,reviewer:'agent',scope:'Read save code',findings:[]})
  const reads=new Map()
  const source=join(f.root,'docs','save.md')
  const read=fs.readFileSync
  fs.readFileSync=function(file,...args){
    if(file===source || file===process.execPath) reads.set(file,(reads.get(file) ?? 0)+1)
    return read(file,...args)
  }
  syncBuiltinESMExports()
  try {
    for (const changed of [false,true]) {
      if (changed) fs.appendFileSync(source,'\nNew paragraph\n')
      reads.clear()
      const list=status(f.loc,{available:false})
      assert.equal(list.works.length,2)
      assert.equal(list.stats.works.withoutReview,1)
      assert.equal(list.stats.records.review,1)
      assert.equal(list.stats.checks.total,3)
      assert.ok(list.works.every(w=>w.reviewSummary.total===1))
      for (const row of list.works)
        assert.equal(row.issues.some(i=>i.code==='SOURCE_CHANGED'),changed)
      assert.deepEqual([reads.get(process.execPath),reads.get(source)],[1,2])
    }
  } finally {fs.readFileSync=read;syncBuiltinESMExports()}
})

test('S4 D13: one common read per list, fresh next call, independent owner reads',t=>{
  const f=fixture(t,{external:false})
  for(let i=1;i<12;i++){
    const name='W-'+i
    put(f,{...work,id:name})
    start(f.loc,name)
  }
  f.set('after')
  f.observe()
  f.decide()
  let reads=0
  let rootReads=0
  const scan=fs.readdirSync
  fs.readdirSync=function(path,...args){
    if(path===f.root) rootReads++
    return scan(path,...args)
  }
  const read=fs.readFileSync
  fs.readFileSync=function(file,...args){
    if(file===f.readme) reads++
    return read(file,...args)
  }
  syncBuiltinESMExports()
  try {
    const list=()=>{
      reads=0
      rootReads=0
      const rows=status(f.loc,{available:false}).works
      assert.equal(reads,1)
      // One manifest and one shallow check for the skill registry, regardless of work count.
      assert.ok(rootReads>0 && rootReads<=2,'root directory reads: '+rootReads)
      assert.equal(rows.length,12)
      for(const row of rows){
        const {issues,data}=overview(f.loc,row.id,undefined,{available:false})
        assert.deepEqual(row.summary,data.summary)
        assert.deepEqual(row.issues,issues)
        assert.equal(row.handoff,data.handoff.status)
      }
      return rows.find(r=>r.id===id)
    }
    assert.equal(list().summary.passed,1)
    reads=0
    assert.equal(audit(f.loc,f.owner).exit,0)
    assert.equal(reads,2)
    f.set('broken')
    assert.equal(list().summary.counts.stale,1)
  } finally {fs.readdirSync=scan;fs.readFileSync=read;syncBuiltinESMExports()}
})
