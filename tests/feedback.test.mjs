import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { cli, fixture, id, run, save } from './fixture.mjs'
import { setup, id as saveId } from './save.mjs'
import { version } from '../dist/core/check.js'
import { audit } from '../dist/project/audit.js'

const input={work:id,severity:'medium',title:'Теряется контекст',
  observed:'Следующий шаг обрезан',impact:'Нужен повторный запрос',
  reproduction:'Открыть длинную историю',expected:'Виден следующий шаг'}
const add=(f,row=input)=>run([...f.args,'feedback','add','--input','-'],row)
const list=f=>run([...f.args,'feedback','list'])
const dir=f=>join(f.loc.state,'feedback')

test('feedback: idempotent, creates nothing on empty read and never satisfies a check or resolves a blocker',t=>{
  const f=fixture(t,{external:false})
  const verify=()=>run([...f.args,'verify',id])
  assert.equal(list(f).data.total,0)
  assert.ok(!existsSync(dir(f)))
  const before=verify()
  const first=add(f)
  assert.equal(first.result,'recorded')
  assert.equal(add(f).result,'duplicate')
  assert.deepEqual(readdirSync(dir(f)),[first.data.id+'.json'])
  assert.deepEqual(verify(),before)
  assert.equal(before.exit,1)
  f.set('after')
  f.observe()
  f.decide()
  const ready=verify()
  assert.equal(ready.result,'ready_for_review')
  const record=entry=>run([...f.args,'record',id,'--input','-'],entry)
  assert.equal(record({kind:'handoff',parents:[],snapshot:ready.data.snapshot,completed:'A',
    remaining:'B',obstacles:[],next:'C'}).exit,0)
  assert.equal(add(f,{...input,severity:'critical',observed:'Второй случай'}).exit,0)
  assert.deepEqual(verify(),ready)
  assert.equal(run([...f.args,'resume',id]).data.handoff.status,'current')
  assert.equal(audit(f.loc,f.owner).exit,0)
  assert.equal(record({kind:'blocker',text:'Требуется воспроизведение'}).exit,0)
  assert.equal(add(f,{...input,severity:'low'}).exit,0)
  assert.ok(verify().reasons.some(r=>r.code==='BLOCKER'))
  assert.notEqual(audit(f.loc,f.owner).exit,0)
})

test('feedback: collect explicit roots, deduplicate clones, show frequency, scope and highest severity',t=>{
  const a=fixture(t,{external:false}), b=fixture(t,{external:false})
  assert.equal(add(a).exit,0)
  cpSync(a.root,a.other,{recursive:true})
  assert.equal(add(b,{...input,severity:'high',title:'  теряется   КОНТЕКСТ ',workaround:'Открыть полный вывод'}).exit,0)
  assert.equal(add(b,{...input,title:'Другой случай',severity:'low'}).exit,0)
  const args=['feedback','collect',b.root,a.root,a.other,a.root]
  const result=run(args)
  assert.equal(result.exit,0)
  const {projects,groups,total}=result.data
  assert.equal(projects.length,2)
  assert.equal(projects.find(p=>p.projectId===a.target.projectId).roots.length,2)
  assert.equal(total,3)
  assert.equal(groups.length,2)
  assert.equal(groups[0].count,2)
  assert.equal(groups[0].projects,2)
  assert.equal(groups[0].severity,'high')
  assert.equal(groups[0].entries[0].version,version)
  assert.equal(groups[0].entries.length,2)
  assert.ok(!JSON.stringify(result.data).includes('README.md'))
  assert.equal(run([...args,'--brief']).data.groups[0].entries,undefined)
  assert.equal(run(['feedback','collect']).exit,2)
  assert.equal(run([...args,'--root',a.root]).exit,2)
  assert.notEqual(run([...args,join(a.root,'missing')]).exit,0)
  assert.equal(list(a).data.total,1)
  const permissions=['--permission','--allow-fs-read=*']
  assert.deepEqual(run(args,undefined,permissions).data,result.data)
  assert.equal(run([...a.args,'feedback','add','--input','-'],{...input,severity:'low'},permissions).exit,3)
  assert.equal(list(a).data.total,1)
})

test('feedback: external state and unlinked observations, no implicit project source',t=>{
  const f=fixture(t)
  const {work,...free}=input
  assert.equal(add(f,free).exit,0)
  assert.equal(list(f).data.groups[0].entries[0].work,undefined)
  assert.equal(existsSync(join(f.root,'.devskills')),false)
  const args=['feedback','collect','--input','-']
  const result=run(args,[{root:f.root,state:f.loc.state}])
  assert.deepEqual(result.data,list(f).data)
  assert.equal(run(args,[]).exit,2)
  assert.equal(run(args,[{state:f.loc.state}]).exit,2)
  assert.equal(run([...args,f.root],[{root:f.root}]).exit,2)
})

test('feedback: reject malformed data, bogus links, foreign or altered records and unsafe paths',t=>{
  const f=fixture(t,{external:false}), other=fixture(t,{external:false})
  for (const bad of [{severity:'urgent'},{impact:' '},{observed:7},{title:'a\nb'},{work:'unknown'},
    {task:'missing'},{work:undefined,task:id},{id:'claimed'},{version:'1'},{status:'done'},{expected:''}]){
    assert.equal(add(f,{...input,...bad}).exit,2,JSON.stringify(bad))
  }
  assert.equal(existsSync(dir(f)),false)
  const r=add(f)
  const file=join(dir(f),r.data.id+'.json')
  const saved=JSON.parse(readFileSync(file))
  mkdirSync(dir(other))
  copyFileSync(file,join(dir(other),r.data.id+'.json'))
  assert.equal(run(['feedback','collect',f.root,other.root]).exit,2)
  save(file,{...saved,observed:'подмена'})
  assert.equal(list(f).exit,2)
  assert.equal(add(f).exit,2)
  writeFileSync(file,'{"id":"a","id":"b"}')
  assert.equal(list(f).exit,2)
  const g=fixture(t,{external:false})
  symlinkSync(g.other,dir(g),'junction')
  assert.equal(add(g).exit,2)
  assert.equal(list(g).exit,2)
})

test('feedback: concurrent writers keep one observation and validate the referenced task',async t=>{
  const f=setup(t)
  const data={...input,work:saveId,task:'TASK-17'}
  assert.equal(add(f,{...data,task:'TASK-99'}).exit,2)
  function write() {
    return new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[cli,...f.args,'feedback','add','--input','-','--json'])
      let output=''
      child.stdout.setEncoding('utf8').on('data',s=>output+=s)
      child.once('error',reject)
      child.once('close',code=>code===0 ? resolve(JSON.parse(output).result) : reject(Error(output)))
      child.stdin.end(JSON.stringify(data))
    })
  }
  assert.deepEqual((await Promise.all([write(),write()])).sort(),['duplicate','recorded'])
  const entries=list(f).data.groups[0].entries
  assert.equal(entries.length,1)
  assert.equal(entries[0].task,'TASK-17')
})
