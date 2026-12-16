import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { audit } from '../dist/project/audit.js'
import { cli, fixture, folders, id, run, save, work } from './fixture.mjs'
import { sample, config, setup, id as saveId, options } from './save.mjs'

const handoff=(snapshot,parents=[],next='Проверить переход')=>({
  kind:'handoff',snapshot,parents,completed:'Изменено оглавление',remaining:'Нужна вторая проверка',
  obstacles:['Ожидается стенд'],next
})
const send=(f,entry,author='codex')=>run([...f.args,'record',id,'--author',author,'--input','-'],entry)
const resume=f=>run([...f.args,'resume',id])

test('AT-06: section ignores preceding text and fenced examples but includes subheadings',t=>{
  const f=setup(t)
  const file=join(f.root,'docs','save.md')
  const original=readFileSync(file,'utf8').trimEnd()
  const changed=()=>f.view().issues.some(i=>i.code==='SOURCE_CHANGED')
  const digest=f.view().data.sourceHash
  writeFileSync(file,'# Intro\r\n~~~md\r\n# SAVE-01\r\n~~~\r\n'+original+'\n# Other\nnew')
  assert.equal(changed(),false)
  assert.equal(f.view().data.sourceHash,digest)
  assert.ok(f.view().issues.some(i=>i.code==='NO_CHANGE'))
  for (const text of [original+'\n## Уточнение\nДругой результат',original+'\n# SAVE-01',
    '# Another','~~~md\n'+original+'\n~~~',original.replace('итог','результат')]) {
    writeFileSync(file,text)
    assert.equal(changed(),true,text)
  }
  unlinkSync(file)
  assert.throws(f.view,{code:'INVALID_DATA'})
})

test('AT-10: CLI sessions recover exact test, constraints, debt, remaining work and changed files',async t=>{
  const f=setup(t)
  f.fix()
  const attempt=await f.check(options)
  const call=(args,input)=>run([...f.args,...args],input,[],{env:{...process.env,DEVSKILLS_TEST:'CONFIDENTIAL'}})
  const record=entry=>call(['record',saveId,'--author','codex','--input','-'],entry)
  const before=call(['resume',saveId])
  assert.equal(before.data.handoff.status,'missing')
  assert.equal(before.data.lastCheck.runId,attempt.runId)
  assert.equal(record({kind:'debt',task:'TASK-17',id:'DEBT-1',owner:'editor',reason:'ручная сверка',
    risk:'пропуск',trigger:'перед выпуском',condition:'добавить тест'}).exit,0)
  const current=call(['resume',saveId]).data
  const msg={...handoff(current.snapshot,[],'Проверить восстановление'),task:'TASK-18'}
  const stored=record(msg)
  assert.equal(stored.exit,0)
  assert.equal(call(['resume','TASK-17']).data.handoff.status,'current')
  const lock=join(f.loc.state,'runs',saveId,'.running')
  save(lock,{runId:'interrupted'})
  const interrupted=call(['resume',saveId])
  assert.equal(interrupted.exit,3)
  assert.equal(interrupted.data.handoff.status,'changed')
  assert.equal(interrupted.data.handoff.next,msg.next)
  assert.notEqual(call(['verify',saveId,'--task','TASK-17']).exit,0)
  unlinkSync(lock)
  const next=call(['resume','TASK-18'])
  assert.equal(next.data.handoff.status,'current')
  assert.equal(next.data.review,current.review)
  assert.deepEqual(next.data.handoff.heads,[stored.data.recordId])
  assert.deepEqual(next.data.handoff.versions[0].runs,[attempt.runId])
  assert.equal(next.data.handoff.versions[0].author,'codex')
  assert.deepEqual(next.data.handoff.versions[0].obstacles,msg.obstacles)
  assert.equal(next.data.handoff.versions[0].remaining,msg.remaining)
  assert.equal(next.data.handoff.next,msg.next)
  assert.equal(next.data.debts[0].id,'DEBT-1')
  assert.equal(next.data.goal,f.work.goal)
  assert.deepEqual(next.data.paths,f.work.paths)
  assert.equal(next.data.lastCheck.status,'passed')
  assert.equal(call(['status']).data.works[0].next,msg.next)
  writeFileSync(join(f.root,'src','other.txt'),'irrelevant document body')
  const after=call(['resume',saveId])
  assert.equal(after.data.handoff.status,'changed')
  assert.deepEqual(after.data.handoff.versions[0].since,[{path:'src/other.txt',kind:'added'}])
  assert.equal(after.data.outcomes[0].status,'stale')
  assert.ok(!JSON.stringify(after).includes('irrelevant document body'))
  assert.ok(!JSON.stringify(after).includes('CONFIDENTIAL'))
  assert.equal(record({...msg,parents:[stored.data.recordId]}).exit,1)
  unlinkSync(join(f.loc.state,'runs',saveId,'000001.json'))
  assert.equal(call(['resume',saveId]).data.atHandoff,null)
  assert.match(spawnSync(process.execPath,[cli,...f.args,'status','--brief'],{encoding:'utf8'}).stdout,/Нет однозначной сводки/)
  assert.deepEqual(call(['resume',saveId]).data.handoff.versions[0].missingRuns,[attempt.runId])
})

test('AT-11: concurrent CLI writers never overwrite a continuation', async t=>{
  const f=fixture(t)
  const snap=f.inspectNow().data.snapshot
  function writer(text) {
    return new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[cli,...f.args,'record',id,'--author',text,'--input','-','--json'])
      let stdout=''
      child.stdout.on('data',b=>stdout+=b.toString())
      child.once('error',reject)
      child.once('close',code=>resolve({code,...JSON.parse(stdout)}))
      child.stdin.end(JSON.stringify(handoff(snap,[],text)))
    })
  }
  const results=await Promise.all([writer('first'),writer('second')])
  const stored=results.filter(r=>r.code===0)
  assert.ok(stored.length>=1)
  for(const item of results.filter(r=>r.code!==0)) assert.equal(item.reasons[0].code,'HANDOFF_CONFLICT')
  const view=resume(f)
  assert.deepEqual(view.data.handoff.heads,stored.map(r=>r.data.recordId).sort())
  assert.equal(view.exit,stored.length===2?3:0)
})

test('AT-11/27: merged branches require explicit reconciliation and cannot silently restore approval',t=>{
  const f=fixture(t,{external:false})
  f.set('after')
  f.observe()
  f.decide()
  const snap=f.inspectNow().data.snapshot
  const first=send(f,handoff(snap)).data.recordId
  cpSync(f.root,f.other,{recursive:true})
  const left=send(f,handoff(snap,[first],'Проверить заголовок')).data.recordId
  const right=send({args:['--root',f.other]},handoff(snap,[first],'Обсудить с командой'),'claude').data.recordId
  const row=key=>join(f.loc.state,'records',id,key+'.json')
  copyFileSync(join(f.other,'.devskills','records',id,right+'.json'),row(right))
  const view=resume(f)
  assert.equal(view.exit,3)
  assert.equal(view.data.handoff.status,'conflict')
  assert.equal(view.data.atHandoff,null)
  assert.deepEqual(view.data.handoff.heads,[left,right].sort())
  assert.equal(view.data.handoff.next,undefined)
  const list=run([...f.args,'status'])
  assert.equal(list.exit,3)
  assert.equal(list.data.stats.works.handoffConflicts,1)
  assert.equal(list.data.stats.works.withoutHandoff,0)
  assert.equal(list.data.stats.records.handoff,3)
  assert.equal(audit(f.loc,f.owner).exit,1)
  assert.equal(send(f,handoff(snap,[left])).exit,3)
  const combined=handoff(snap,[left,right])
  assert.equal(send(f,combined).exit,2)
  assert.equal(send(f,{...combined,reconciliation:'Согласован повтор перехода'},'developer').exit,0)
  assert.equal(resume(f).data.handoff.status,'current')
  assert.equal(resume(f).data.history.filter(r=>r.entry.kind==='handoff').length,4)
  unlinkSync(row(left))
  assert.notEqual(resume(f).exit,0)
})

test('AT-10/26: status sees drafts, references, notes and unannounced changes',t=>{
  const f=folders(t,false)
  const init=run([...f.args,'init'])
  run([...f.args,'init','--apply',init.data.planId])
  const card='backlog/tasks/TASK-3.md'
  save(f.file,{...work,card})
  const list=()=>run([...f.args,'status']).data.works
  assert.deepEqual(list(),[{id,goal:work.goal,card,started:false}])
  assert.equal(run([...f.args,'status',id]).result,'draft')
  assert.equal(run([...f.args,'resume',id,'--start']).exit,0)
  assert.equal(send(f,{kind:'note',text:'Поменять текст ссылки'}).exit,0)
  assert.equal(list()[0].handoff,'missing')
  const view=resume(f)
  assert.equal(view.data.history[0].entry.text,'Поменять текст ссылки')
  assert.equal(view.data.history[0].author,'codex')
  assert.equal(view.data.history[0].snapshot,view.data.snapshot)
  assert.equal(view.data.card,card)
})

test('AT-26: external execution writes only to disposable copy and rejects changed inputs',t=>{
  const f=folders(t)
  cpSync(new URL('../examples/save',import.meta.url),f.root,{recursive:true})
  save(join(f.loc.state,'project.json'),{...config(),root:f.root})
  save(join(f.loc.state,'work',saveId+'.json'),sample())
  const call=(...args)=>run([...f.args,...args])
  assert.equal(call('resume',saveId,'--start').exit,0)
  copyFileSync(new URL('../examples/save-fixed.mjs',import.meta.url),join(f.root,'src','save.mjs'))
  const args=['run',saveId,'--profile','local','--check','mixed']
  const execute=()=>call(...args,'--apply',call(...args).data.planId)
  assert.equal(execute().result,'passed')
  const script=join(f.root,'tools','report.mjs')
  writeFileSync(script,readFileSync(script,'utf8')+"\nwriteFileSync('unwanted.txt','side effect')")
  const result=execute()
  assert.equal(result.data.attempt.detail,'CHANGED_DURING_RUN')
  assert.equal(existsSync(join(f.root,'unwanted.txt')),false)
  assert.ok(!readdirSync(f.loc.state).some(name=>name.startsWith('run-copy-')))
})
