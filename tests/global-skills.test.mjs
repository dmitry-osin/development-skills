import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, cpSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { cli, fixture, folders, id, run, save } from './fixture.mjs'
import { skillHashes, version } from '../dist/core/kit.js'
import { checksum, skills, source } from '../dist/project/skills.js'

const path=(root,name)=>join(root,'skills','devskills-'+name,'SKILL.md')
function put(file,content) {
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,content)
}
function sandbox(f) {
  const home=f.other
  const codex=join(home,'custom home')
  const env={...process.env,HOME:home,USERPROFILE:home,CODEX_HOME:codex}
  const call=(...args)=>run([...f.args,...args],undefined,[],{env})
  return {home,codex,env,call}
}

test('version sync: one package version, five headers, unchanged bodies, fail before partial updates',t=>{
  const {root}=folders(t)
  const tool=join(root,'tools','sync-skills.mjs')
  mkdirSync(dirname(tool))
  copyFileSync(new URL('../tools/sync-skills.mjs',import.meta.url),tool)
  mkdirSync(join(root,'src/core'),{recursive:true})
  for (const name of skills) {
    const bytes=source(name)
    assert.equal(checksum(bytes),skillHashes[name])
    assert.ok(bytes.toString().startsWith('---\nname: devskills-'+name+'\n'))
    assert.ok(bytes.toString().includes('\nmetadata:\n  version: "'+version+'"\n---\n'))
    put(path(root,name),bytes)
  }
  const file=path(root,'work')
  const initial=readFileSync(file,'utf8').replace(/\nmetadata:\n  version: "[^"]+"/,'')
    .replaceAll('\n','\r\n')+'\r\nmetadata:\r\n  version: "keep"\r\n'
  const body=s=>s.split('\r\n---\r\n')[1]
  put(file,initial)
  const next='9.0.0-rc.12'
  save(join(root,'package.json'),{version:next})
  const sync=()=>spawnSync(process.execPath,[tool],{encoding:'utf8'})
  const result=sync()
  assert.equal(result.status,0,result.stderr)
  const kit=join(root,'src/core/kit.ts')
  const output=readFileSync(kit,'utf8')
  assert.ok(output.includes(JSON.stringify(next)))
  for(const name of skills) {
    const bytes=readFileSync(path(root,name))
    assert.ok(bytes.toString().split('---')[1].includes('  version: "'+next+'"'))
    assert.ok(output.includes(checksum(bytes)))
  }
  assert.equal(body(readFileSync(file,'utf8')),body(initial))
  const times=()=>[kit,...skills.map(s=>path(root,s))].map(p=>statSync(p).mtimeMs)
  const before=times()
  assert.equal(sync().status,0)
  assert.deepEqual(times(),before)
  save(join(root,'package.json'),{version:'9.0.0'})
  put(path(root,'audit'),'foreign')
  assert.notEqual(sync().status,0)
  assert.equal(readFileSync(kit,'utf8'),output)
  assert.ok(readFileSync(file,'utf8').includes(next))
})

test('global Codex: external project, partial, legacy, changed and mismatched copies stay diagnostic',t=>{
  const f=fixture(t)
  f.set('after')
  f.observe()
  const {home,codex,call,env}=sandbox(f)
  const before=call('verify',id)
  assert.equal(before.result,'ready_for_review')
  assert.equal(call('doctor').data.globalCodex.status,'not_installed')
  put(path(codex,'work'),source('work'))
  const template=source('spec').toString()
  put(path(codex,'spec'),template.replace(version,'0.1.0'))
  put(path(codex,'plan'),source('plan').toString().replace(/\nmetadata:\n  version: "[^"]+"/,''))
  put(path(codex,'review'),source('review').toString()+'extra\n')
  const full=call('doctor')
  assert.equal(full.exit,0)
  assert.equal(full.data.skills.status,'not_installed')
  const {resources,status}=full.data.globalCodex
  assert.equal(status,'attention')
  assert.deepEqual(resources.map(r=>r.status),['current','version_mismatch','unversioned','modified','missing'])
  assert.equal(resources[1].version,'0.1.0')
  assert.equal(resources[3].version,version)
  assert.notEqual(resources[3].hash,resources[3].desired)
  const brief=call('doctor','--brief').data.globalCodex
  assert.equal(brief.status,status)
  assert.equal(brief.resources[0].hash,undefined)
  assert.equal(brief.resources[0].resolved,undefined)
  const text=spawnSync(process.execPath,[cli,...f.args,'doctor'],{encoding:'utf8',env})
  assert.match(text.stdout,/Codex \(пользователь\)  1\/5/)
  assert.match(text.stdout,/spec  version_mismatch  0\.1\.0/)
  const short=spawnSync(process.execPath,[cli,...f.args,'doctor','--brief'],{encoding:'utf8',env})
  assert.match(short.stdout,/1\/5.*версия 0\.1\.0.*modified/)
  put(path(codex,'audit'),'---\nname: unrelated\n---\nmetadata:\n  version: "'+version+'"\n')
  assert.equal(call('doctor').data.globalCodex.resources[4].status,'invalid')
  put(path(join(home,'.agents'),'work'),source('work'))
  const both=call('doctor').data.globalCodex
  assert.equal(both.resources.length,10)
  assert.equal(both.resources[5].root,'agents')
  assert.deepEqual(call('verify',id),before)
})

test('global Codex: project and user installations are independent, including default home',t=>{
  const f=folders(t,false)
  const {home,call,env}=sandbox(f)
  delete env.CODEX_HOME
  const codex=join(home,'.codex')
  for (const skill of skills) put(path(codex,skill),source(skill))
  const plan=call('init','--agents','codex')
  assert.equal(call('init','--agents','codex','--apply',plan.data.planId).exit,0)
  assert.equal(call('doctor').data.globalCodex.status,'current')
  put(path(codex,'work'),'edit')
  const d=call('doctor').data
  assert.equal(d.skills.status,'current')
  assert.equal(d.globalCodex.status,'attention')
  assert.equal(call('update').result,'current')
  assert.equal(readFileSync(path(codex,'work'),'utf8'),'edit')
  put(path(join(f.root,'.agents'),'work'),'edit')
  assert.equal(call('doctor').data.skills.status,'conflict')
  assert.equal(call('update').exit,3)
})

test('global Codex: a symlink to the kit still uses the hashes compiled before an edit',t=>{
  const f=folders(t,false)
  const {codex,env}=sandbox(f)
  const kit=join(f.owner,'kit')
  cpSync(new URL('../dist',import.meta.url),join(kit,'dist'),{recursive:true})
  cpSync(new URL('../skills',import.meta.url),join(kit,'skills'),{recursive:true})
  save(join(kit,'package.json'),{type:'module'})
  const user=join(codex,'skills')
  mkdirSync(user,{recursive:true})
  const link=(name,target)=>symlinkSync(target,dirname(path(codex,name)),process.platform==='win32'?'junction':'dir')
  link('work',dirname(path(kit,'work')))
  link('spec',join(kit,'missing'))
  const local=(...args)=>spawnSync(process.execPath,[join(kit,'dist/cli/main.js'),...f.args,...args,'--json'],{encoding:'utf8',env})
  const read=()=>JSON.parse(local('doctor').stdout).data.globalCodex.resources
  assert.equal(read()[0].status,'current')
  assert.equal(read()[0].resolved,realpathSync.native(path(kit,'work')))
  assert.equal(read()[1].status,'unreadable')
  put(path(kit,'work'),source('work').toString()+'\n')
  assert.equal(read()[0].status,'modified')
  assert.notEqual(local('init','--agents','codex').status,0)
})
