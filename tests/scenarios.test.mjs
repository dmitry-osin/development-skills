import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseWork } from '../dist/core/model.js'
import { version } from '../dist/core/check.js'
import { start, init } from '../dist/project/files.js'
import { run, folders, save, fixture, id as fix, observation } from './fixture.mjs'
import { setup, id, config } from './save.mjs'

const read=path=>JSON.parse(readFileSync(path,'utf8'))
const example=(name=id)=>read(new URL('../examples/spec/'+name+'.json',import.meta.url))
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const task='TASK-17'
const codes=(f,task)=>f.view(task).issues.map(i=>i.code)

test('AT-05: draft, ambiguity and clarification keep different versions and validate references',t=>{
  const f=folders(t,false)
  cpSync(new URL('../examples/save',import.meta.url),f.root,{recursive:true})
  save(join(f.loc.state,'project.json'),config())
  const path=join(f.loc.state,'work',id+'.json')
  const draft=()=>run([...f.args,'status',id])
  const w=example()
  const question=w.questions[0]
  const decision=question.decision
  w.criteria[0].expected=decision.previousExpected
  delete question.decision
  save(path,w)
  const before=draft()
  assert.deepEqual(before.data.openQuestions,['Q-1','Q-2'])
  assert.equal(before.data.criteria[0].expected,'Показать результат сохранения')
  save(path,example())
  const after=draft()
  assert.deepEqual(after.data.openQuestions,['Q-2'])
  assert.notEqual(after.data.revision,before.data.revision)
  assert.equal(after.data.questions[0].decision.previousExpected,before.data.criteria[0].expected)
  assert.equal(after.data.questions[0].decision.expected,after.data.criteria[0].expected)
  assert.equal(parseWork(example('SAVE-02')).questions[1].decision.previousExpected,after.data.criteria[1].expected)
  assert.equal(parseWork(example('BUG-1')).criteria[0].checks[0].type,'manual')
  for (const edit of [w=>w.questions[0].decision.expected='замена',w=>w.questions[1].criterion='absent',
    w=>w.questions[1].outcomes=['same','same'],w=>w.fileMap[1].dependsOn=['missing'],
    w=>w.fileMap[0].kind='new',w=>w.fileMap[0].criterion='bad',w=>w.feature.recovery='',
    w=>w.fileMap[0].path='../../x',w=>w.adr.alternatives=[],w=>w.source.section='absent']) {
    const bad=example()
    edit(bad)
    save(path,bad)
    assert.equal(draft().exit,2)
    assert.throws(()=>start(f.loc,id))
  }
  assert.equal(existsSync(join(f.loc.state,'baselines')),false)
})

test('AT-05: open questions block only applicable criteria, even after a green check and owner decision',async t=>{
  const f=setup(t,example())
  f.fix()
  await f.check()
  await f.repeat(task)
  f.decide(task)
  assert.deepEqual(f.codes(),[])
  assert.ok(codes(f).includes('OPEN_QUESTION'))
  assert.ok(codes(f,'TASK-18').includes('OPEN_QUESTION'))
  const snapshot=f.view().data.snapshot
  const q={kind:'question',snapshot,item:{...example().questions[1],id:'Q-3'}}
  f.add(q)
  assert.deepEqual(f.codes(),[])
  assert.throws(()=>f.add(q))
  assert.throws(()=>f.add({...q,item:example().questions[0]}))
  const item={...q.item,id:'Q-4',criterion:'AC-1'}
  assert.throws(()=>f.add({...q,item,snapshot:'0'.repeat(64)}))
  f.add({...q,item})
  await f.repeat(task)
  f.decide(task)
  assert.ok(f.codes().includes('OPEN_QUESTION'))
  assert.equal(f.gate().exit,1)
  assert.ok(codes(f,'TASK-18').includes('OPEN_QUESTION'))
  save(f.workFile,{...example(),questions:[]})
  assert.ok(f.codes().includes('SCOPE_CHANGED'))
  assert.ok(f.codes().includes('OPEN_QUESTION'))
})

test('AT-07: compare the file map with Git, including unexpected changes inside a permitted directory',t=>{
  const f=setup(t,example())
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath='+join(f.root,'.git','unused-hooks'),
    '-c','core.autocrlf=false',...args],{cwd:f.root,encoding:'utf8'}).trim()
  git('init','-q')
  git('add','src','tests','tools')
  assert.equal(existsSync(join(f.root,'tests','recovery.mjs')),false)
  f.fix()
  writeFileSync(join(f.root,'src','extra.mjs'),'unexpected')
  const result=f.view()
  assert.equal(result.data.adr.choice,example().adr.choice)
  assert.ok(result.data.fileMap.some(r=>r.path==='src/recovery.mjs' && r.kind==='new'))
  assert.ok(result.issues.some(r=>r.code==='UNPLANNED_FILE' && r.ref==='src/extra.mjs'))
  assert.ok(result.issues.some(r=>r.code==='MISSING_FILE' && r.ref==='tests/recovery.mjs'))
  assert.deepEqual(result.data.diff.map(d=>d.path).sort(),
    [git('diff','--name-only'),git('ls-files','--others','--','src')].sort())
})

test('AT-19: migrate a legacy work-only install, compare both complete kits, preserve foreign copies',t=>{
  const f=folders(t,false)
  const names=['work','spec','plan','review','audit']
  const file=(agent,name)=>join(f.root,agent==='codex'?'.agents':'.claude','skills','devskills-'+name,'SKILL.md')
  const manifest=join(f.loc.state,'install.json')
  const {projectId}=init(f.loc,init(f.loc).planId)
  save(file('codex','work'),{legacy:true})
  save(manifest,{schemaVersion:1,projectId,files:[{agent:'codex',hash:sha(readFileSync(file('codex','work')))}]})
  function apply(action,agents) {
    const args=[...f.args,action,'--agents',agents]
    const view=run(args)
    assert.equal(view.result,'preview')
    const result=run([...args,'--apply',view.data.planId])
    assert.equal(result.exit,0)
    assert.deepEqual(run(args).data.changes,[])
  }
  apply('init','codex')
  assert.equal(read(manifest).files.length,5)
  assert.equal(existsSync(file('claude','work')),false)
  apply('init','claude')
  assert.equal(read(manifest).files.length,10)
  for(const name of names) {
    const expected=readFileSync(new URL('../skills/devskills-'+name+'/SKILL.md',import.meta.url))
    for(const agent of ['codex','claude']) {
      assert.deepEqual(readFileSync(file(agent,name)),expected)
      const row=read(manifest).files.find(r=>r.agent===agent && r.skill===name)
      assert.equal(row.hash,sha(expected))
      assert.equal(row.version,version)
    }
  }
  assert.deepEqual(run([...f.args,'init','--agents','claude,codex']).data.changes,[])
  writeFileSync(file('claude','audit'),'user')
  const conflict=run([...f.args,'uninstall'])
  assert.equal(conflict.exit,3)
  assert.equal(readFileSync(file('claude','audit'),'utf8'),'user')
  assert.equal(existsSync(file('codex','spec')),true)
  apply('uninstall','codex')
  assert.equal(read(manifest).files.length,5)
  assert.deepEqual(readdirSync(f.other),['README.md'])
})

for(const external of [false,true]) test('AT-20 protocol only: fresh processes in both directions, external='+external,t=>{
  const f=fixture(t,{external})
  const call=(...args)=>run([...f.args,...args])
  const post=(author,entry)=>run([...f.args,'record',fix,'--author',author,'--input','-'],entry)
  const handoff=(state,next)=>({kind:'handoff',parents:state.handoff.heads,snapshot:state.snapshot,
    completed:'Проверена ссылка',remaining:'Подтверждение исправления',obstacles:[],next})
  f.set('broken')
  const start=call('resume',fix).data
  post('client-a',{kind:'manual',snapshot:start.snapshot,observation:{...observation,status:'failed',observed:'Цель не найдена'}})
  const a=call('resume',fix).data
  assert.equal(post('client-a',handoff(a,'Проверить адрес ссылки')).exit,0)
  writeFileSync(f.readme,readFileSync(f.readme,'utf8')+'\n')
  const b=call('resume',fix).data
  assert.equal(b.id,fix)
  assert.deepEqual(b.paths,['README.md'])
  assert.equal(b.handoff.next,'Проверить адрес ссылки')
  assert.equal(b.outcomes[0].status,'stale')
  assert.equal(b.lastCheck.entry.observation.status,'failed')
  const review={kind:'review',task:fix,snapshot:b.snapshot,reviewer:'client-b',scope:'README, AC-1',
    findings:[{location:'README.md',impact:'Нельзя перейти',reproduction:'Нажать ссылку',check:'Сопоставить заголовок'}]}
  assert.equal(post('client-b',review).exit,0)
  assert.equal(post('client-b',handoff(b,'Исправить ссылку')).exit,0)
  const a2=call('resume',fix).data
  assert.equal(a2.handoff.next,'Исправить ссылку')
  assert.equal(a2.reviews[0].findings.length,1)
  f.set('after')
  assert.equal(post('client-b',review).exit,1)
  const now=call('resume',fix).data
  assert.equal(post('client-a',{kind:'manual',snapshot:now.snapshot,observation}).exit,0)
  const verified=call('verify',fix)
  assert.equal(verified.data.summary.passed,1)
  assert.equal(verified.data.reviews[0].current,false)
  assert.ok(verified.reasons.some(r=>r.code==='BLOCKER'))
  assert.equal(call('audit','--required').exit,3)

  const second='FIX-2'
  save(join(f.loc.state,'work',second+'.json'),{...read(f.file),id:second})
  assert.equal(call('resume',second,'--start').exit,0)
  const state=call('resume',second).data
  const reply=run([...f.args,'record',second,'--author','client-b','--input','-'],
    handoff(state,'Сверить новое название'))
  assert.equal(reply.exit,0)
  const continuation=call('resume',second).data
  assert.equal(continuation.id,second)
  assert.equal(continuation.handoff.versions[0].author,'client-b')
  assert.equal(continuation.handoff.next,'Сверить новое название')
  assert.equal(continuation.history.length,1)
  assert.equal(call('resume',fix).data.handoff.next,'Исправить ссылку')
})
