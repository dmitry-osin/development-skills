import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { folders, id, work, observation, cli, run, save } from './fixture.mjs'
import { init, inspect, record, start } from '../dist/project/files.js'

const call=(f,...args)=>run([...f.args,...args])
const advice=(f,...args)=>call(f,...args).data.directoryAdvice
const paths=a=>a.directories.map(d=>[d.path,d.status])
const cfg=f=>join(f.loc.state,'project.json')
const configure=(f,settings)=>save(cfg(f),{...JSON.parse(readFileSync(cfg(f))),...settings})
function prepare(t,external) {
  const f=folders(t,external)
  init(f.loc,init(f.loc).planId)
  save(f.file,work)
  return f
}

test('S14: preview and doctor identify only exact directories without applying advice',t=>{
  const f=folders(t,false)
  const check=(...args)=>run([...f.args,...args],undefined,[],{env:{...process.env,PATH:''}})
  const first=check('init')
  assert.deepEqual(first.data.directoryAdvice.directories,[])
  assert.match(first.data.directoryAdvice.notice,/новых каталогов/)
  for(const name of ['.idea','.godot','Build-other','nested/build']) mkdirSync(join(f.root,name),{recursive:true})
  writeFileSync(join(f.root,'build'),'ordinary file')
  writeFileSync(join(f.root,'.gitignore'),'.idea\n')
  for(const args of [['init'],['doctor'],['doctor','--brief']]){
    const a=check(...args).data.directoryAdvice
    assert.deepEqual(paths(a),[['.idea','included'],['.godot','included']])
    assert.deepEqual(a.excludeDirs,[])
  }
  assert.equal(existsSync(f.loc.state),false)
  const applied=check('init','--apply',first.data.planId)
  assert.equal(applied.exit,0)
  assert.equal(JSON.parse(readFileSync(cfg(f))).excludeDirs,undefined)
})

test('S14: protect draft, profile, frozen and unknown inputs without walking generated files',t=>{
  const f=prepare(t,true)
  for(const dir of ['build','.idea','.godot']) mkdirSync(join(f.root,dir))
  save(f.file,{...work,paths:['README.md','build/source']})
  configure(f,{profiles:[{id:'p',cwd:'.',inputs:['.idea']}],excludeDirs:['.godot']})
  const expected=[['.idea','protected'],['.godot','excluded'],['build','protected']]
  for(const cmd of ['doctor','init'])assert.deepEqual(paths(advice(f,cmd)),expected)
  const text=spawnSync(process.execPath,[cli,...f.args,'doctor','--brief'],{encoding:'utf8'}).stdout
  assert.match(text,/Исключены +\.godot/)
  assert.match(text,/Смена excludeDirs блокирует/)
  assert.match(text,/build +.*Не исключайте/)
  save(join(f.root,'.idea','input.json'),1)
  start(f.loc,id)
  save(f.file,work)
  configure(f,{profiles:undefined})
  assert.deepEqual(paths(advice(f,'doctor')),expected)
  configure(f,{excludeDirs:['build']})
  assert.equal(paths(advice(f,'doctor')).at(-1)[1],'conflict')
  save(f.file,{...work,id:'bad'})
  assert.ok(advice(f,'doctor').directories.every(d=>d.status==='unknown'))
})

for(const excluded of [true,false]) test('AT-28: staged files, ignore rules and IDE metadata, excluded='+excluded,t=>{
  const f=prepare(t,false)
  const git=(...args)=>execFileSync('git',['-C',f.root,...args])
  save(f.file,{...work,fileMap:[{kind:'existing',path:'README.md',criterion:'AC-1',owner:'editor',dependsOn:[]}]})
  git('init','-q')
  const ignore=join(f.root,'.gitignore')
  const workspace=join(f.root,'.idea','workspace.xml')
  writeFileSync(ignore,'.idea\n')
  if(excluded)configure(f,{excludeDirs:['.idea']})
  start(f.loc,id)
  f.set('after')
  const snapshot=inspect(f.loc,id).data.snapshot
  record(f.loc,id,{kind:'manual',snapshot,observation})
  record(f.loc,id,{kind:'handoff',snapshot,parents:[],completed:'Checked',remaining:'Review',obstacles:[],next:'Read'})
  git('add','README.md')
  const status=()=>call(f,'status',id)
  const staged=status().data
  assert.equal(staged.handoff.status,'git_changed')
  assert.equal(staged.snapshot,snapshot)
  assert.equal(staged.summary.passed,1)
  writeFileSync(ignore,'.idea\nbuild\n')
  const changed=status()
  assert.notEqual(changed.data.snapshot,snapshot)
  assert.ok(changed.reasons.some(i=>i.code==='OUT_OF_SCOPE' && i.ref==='.gitignore'))
  writeFileSync(ignore,'.idea\n')
  mkdirSync(join(f.root,'.idea'))
  writeFileSync(workspace,'generated')
  const current=status()
  assert.equal(current.data.snapshot===snapshot,excluded)
  assert.equal(current.data.summary.passed,Number(excluded))
  assert.equal(call(f,'verify',id).exit,excluded?0:1)
  if(!excluded)assert.deepEqual(current.reasons.map(i=>i.code).sort(),['OUT_OF_SCOPE','STALE','UNPLANNED_FILE'])
  writeFileSync(f.readme,'edited again')
  assert.equal(call(f,'verify',id).exit,1)
  assert.ok(status().reasons.some(i=>i.code==='STALE'))
})
