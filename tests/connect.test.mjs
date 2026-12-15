import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { folders, id, run, save, work, observation } from './fixture.mjs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const git=(cwd,...args)=>execFileSync('git',['-c','core.hooksPath='+join(cwd,'.git','unused-hooks'),'-c','core.autocrlf=false','-c','commit.gpgsign=false',
  '-c','user.name=fixture','-c','user.email=test@example.invalid',...args],{cwd,encoding:'utf8'}).trim()
function put(path,text) {
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,text)
}
function hashes(root,dir=root,files={}) {
  for (const item of readdirSync(dir,{withFileTypes:true})) {
    const path=join(dir,item.name)
    if (item.isDirectory()) hashes(root,path,files)
    else files[path]=sha(readFileSync(path))
  }
  return files
}
const skill=(root,client)=>join(root,client==='codex'?'.agents':'.claude','skills','devskills-work','SKILL.md')
function apply(f,args) {
  const view=run([...f.args,...args])
  assert.equal(view.result,'preview',JSON.stringify(view))
  const result=run([...f.args,...args,'--apply',view.data.planId])
  assert.equal(result.exit,0,JSON.stringify(result))
  return result
}

test('AT-01: no marker, explicit root, empty repo, nested repo, local config and missing git binary',t=>{
  const f=folders(t,false)
  const nested=join(f.root,'вложенный')
  const sub=join(nested,'go','cmd')
  mkdirSync(sub,{recursive:true})
  const call=(args,env=process.env)=>run(args,undefined,[],{cwd:sub,env})
  assert.equal(call(['doctor']).data.via,'cwd')
  assert.equal(call(['init']).reasons[0].code,'ROOT_REQUIRED')
  git(f.root,'init','-q')
  const before=hashes(f.root)
  assert.equal(call(['doctor']).data.git.head,null)
  assert.equal(call(['doctor']).data.root,f.root)
  assert.deepEqual(hashes(f.root),before)
  git(nested,'init','-q')
  assert.equal(call(['doctor']).data.root,nested)
  assert.equal(call(['doctor','--root',f.root]).data.root,f.root)
  apply(f,['init'])
  save(f.file,work)
  assert.equal(run([...f.args,'resume',id,'--start']).exit,0)
  assert.equal(run([...f.args,'resume',id]).exit,0)
  const noGit=call(['doctor'],{SystemRoot:process.env.SystemRoot,PATH:''})
  assert.equal(noGit.data.tools.git,false)
  assert.equal(noGit.data.git.available,false)
  const local=dirname(sub)
  apply({args:['--root',local]},['init'])
  assert.equal(call(['doctor']).data.root,local)
  assert.equal(call(['doctor']).data.via,'config')
  assert.equal(call(['status']).exit,0)
})

test('AT-01/02/04: detached mixed Go and JS project, existing board and staged changes stay intact',t=>{
  const f=folders(t,false)
  git(f.root,'init','-q')
  const sub=join(f.root,'web')
  for(const [path,text] of Object.entries({
    'AGENTS.md':'руководство','CLAUDE.md':'claude','.agents/skills/custom/SKILL.md':'user skill',
    'backlog/tasks/TASK-3.md':'Done','go.mod':'module example.test/cli\r\n','cmd/main.go':'package main\n',
    'web/test.mjs':"throw Error('must never run')",'web/package.json':'{"scripts":{"test":"exit 3"}}'
  })) put(join(f.root,path),text)
  put(join(f.root,'web/test.mjs'),"throw Error('must never run')\n")
  git(f.root,'add','.')
  git(f.root,'commit','-qm','base')
  git(f.root,'checkout','--detach','-q')
  put(join(f.root,'cmd/main.go'),'package main\n// staged\n')
  git(f.root,'add','cmd/main.go')
  put(join(f.root,'cmd/main.go'),'package main\n// working\n')
  put(join(f.root,'local.txt'),'LOCAL_ONLY')
  put(join(f.root,'AGENTS.md'),'руководство')
  put(join(f.root,'web/test.mjs'),"throw Error('must never run')\r\n")
  const before=hashes(f.root)
  const call=(...args)=>run(args,undefined,[],{cwd:sub})
  const diag=call('doctor')
  assert.equal(diag.data.git.branch,null)
  assert.equal(diag.data.git.head,git(f.root,'rev-parse','HEAD'))
  assert.deepEqual(diag.data.git.staged,['cmd/main.go'])
  assert.deepEqual(diag.data.git.lineEndings,['web/test.mjs'])
  assert.ok(diag.data.git.unstaged.includes('cmd/main.go'))
  assert.ok(diag.data.git.untracked.includes('local.txt'))
  const plan=call('init','--agents','claude,codex')
  assert.equal(plan.result,'preview')
  assert.deepEqual(hashes(f.root),before)
  assert.equal(call('init','--agents','codex,claude','--apply',plan.data.planId).exit,0)
  const installed=hashes(f.root)
  assert.deepEqual(Object.keys(installed).filter(p=>!before[p]).sort(),plan.data.changes.sort())
  for(const path in before) assert.equal(installed[path],before[path],path)
  assert.deepEqual(call('init','--agents','codex,claude').data.changes,[])
  assert.deepEqual(hashes(f.root),installed)
  assert.deepEqual(readFileSync(skill(f.root,'claude')),readFileSync(skill(f.root,'codex')))
  save(f.file,work)
  const started=call('resume',id,'--start')
  assert.equal(started.exit,0,JSON.stringify(started))
  assert.deepEqual(started.data.git.staged,['cmd/main.go'])
  f.set('after')
  const snap=call('resume',id)
  assert.equal(snap.data.handoff.status,'missing')
  const message={kind:'handoff',parents:[],snapshot:snap.data.snapshot,completed:'Изменено оглавление',
    remaining:'Нужен просмотр',next:'Проверить переход',obstacles:['Нет сборки']}
  assert.equal(run(['record',id,'--input','-','--author','agent-a'],message,[],{cwd:sub}).exit,0)
  git(f.root,'switch','-q','-c','follow-up')
  const resumed=call('resume',id)
  assert.equal(resumed.data.handoff.status,'git_changed',JSON.stringify(resumed))
  assert.equal(resumed.data.handoff.versions[0].gitChanged,true)
  assert.equal(resumed.data.git.branch,'follow-up')
  assert.equal(resumed.data.initialGit.branch,null)
  assert.equal(resumed.data.handoff.next,message.next)
  assert.equal(resumed.data.snapshot,snap.data.snapshot)
  assert.equal(JSON.stringify(resumed).includes('LOCAL_ONLY'),false)
  const current=hashes(f.root)
  const uninstall=call('uninstall')
  assert.equal(call('uninstall','--apply',uninstall.data.planId).exit,0)
  assert.equal(existsSync(skill(f.root,'codex')),false)
  assert.equal(call('status',id).data.handoff.next,message.next)
  const after=hashes(f.root)
  for(const path in current) if(!uninstall.data.changes.includes(path)) assert.equal(after[path],current[path],path)
})

test('AT-03/22: stale plan, unknown file, changed copy, case conflict and partial update',t=>{
  const f=folders(t,false)
  const codex=skill(f.root,'codex'),claude=skill(f.root,'claude')
  const args=[...f.args,'init','--agents','codex,claude']
  const view=run(args)
  put(claude,'mine')
  assert.notEqual(run([...args,'--apply',view.data.planId]).exit,0)
  assert.equal(existsSync(f.loc.state),false)
  assert.equal(existsSync(codex),false)
  assert.equal(readFileSync(claude,'utf8'),'mine')
  unlinkSync(claude)
  apply(f,['init','--agents','codex'])
  const original=readFileSync(codex)
  const manifest=join(f.loc.state,'install.json')
  const inv=JSON.parse(readFileSync(manifest))
  writeFileSync(codex,'user')
  const refusal=run([...f.args,'uninstall'])
  assert.equal(refusal.exit,3)
  assert.deepEqual(refusal.data.conflicts,[codex])
  assert.equal(readFileSync(codex,'utf8'),'user')
  // An earlier release was interrupted before replacing its tracked copy.
  writeFileSync(codex,'v0')
  inv.files[0]={agent:'codex',previous:sha('v0'),hash:sha(original)}
  save(manifest,inv)
  apply(f,['init','--agents','codex'])
  assert.deepEqual(readFileSync(codex),original)
  // Previous install stopped after publishing the file but before finalizing inventory.
  inv.files[0].previous=null
  save(manifest,inv)
  apply(f,['init','--agents','codex'])
  assert.deepEqual(run([...f.args,'init','--agents','codex']).data.changes,[])
  apply(f,['init','--agents','claude'])
  apply(f,['uninstall','--agents','codex'])
  assert.equal(existsSync(codex),false)
  assert.equal(existsSync(claude),true)
  const g=folders(t,false)
  put(join(g.root,'.Agents','skills','mine','SKILL.md'),'other')
  assert.equal(run([...g.args,'init','--agents','codex']).reasons[0].code,'CASE_CONFLICT')
  assert.equal(existsSync(g.loc.state),false)
})

test('AT-04/26: external read-only source, history available without write access or Git',t=>{
  const f=folders(t,true)
  put(join(f.root,'.devskills','foreign.json'),'{}')
  const before=hashes(f.root)
  apply(f,['init'])
  assert.equal(run([...f.args,'init','--agents','codex']).exit,2)
  save(f.file,work)
  const limited=['--permission','--allow-fs-read=*','--allow-fs-write='+f.loc.state]
  const call=(args,input)=>run([...f.args,...args],input,limited)
  const diag=call(['doctor'])
  assert.equal(diag.data.rootWritable,false)
  assert.equal(diag.data.stateWritable,true)
  assert.equal(diag.data.capabilities.skills,false)
  assert.equal(call(['resume',id,'--start']).exit,0)
  const snapshot=call(['resume',id]).data.snapshot
  const send=entry=>call(['record',id,'--input','-'],entry)
  assert.equal(send({kind:'manual',snapshot,observation}).exit,0)
  assert.equal(send({kind:'handoff',snapshot,parents:[],completed:'Проверен текст',remaining:'Исправить',
    next:'Обновить заголовок',obstacles:[]}).exit,0)
  const ro=['--permission','--allow-fs-read=*']
  const status=run([...f.args,'status',id],null,ro)
  assert.equal(status.data.handoff.status,'current')
  assert.equal(status.data.lastCheck.entry.observation.observed,observation.observed)
  assert.equal(run([...f.args,'record',id,'--input','-'],{kind:'note',text:'x'},ro).exit,3)
  assert.deepEqual(hashes(f.root),before)
  const file=join(f.loc.state,'project.json')
  save(file,{...JSON.parse(readFileSync(file)),schemaVersion:9})
  const previous=hashes(f.loc.state)
  assert.equal(call(['doctor']).exit,2)
  assert.equal(send({kind:'note',text:'x'}).exit,2)
  assert.deepEqual(hashes(f.loc.state),previous)
})

test('AT-03: interrupted first install resumes without overwriting an unknown replacement',t=>{
  const f=folders(t,false)
  const args=[...f.args,'init','--agents','claude,codex']
  mkdirSync(f.loc.state)
  mkdirSync(join(f.root,'.claude'))
  const view=run(args)
  const limited=['--permission','--allow-fs-read=*','--allow-fs-write='+f.loc.state,
    '--allow-fs-write='+join(f.root,'.claude')]
  const stopped=run([...args,'--apply',view.data.planId],undefined,limited)
  assert.equal(stopped.exit,3)
  assert.equal(existsSync(skill(f.root,'claude')),true,JSON.stringify(stopped))
  const target=skill(f.root,'codex')
  assert.equal(existsSync(target),false)
  put(target,'local')
  assert.equal(run(args).exit,3)
  assert.equal(readFileSync(target,'utf8'),'local')
  unlinkSync(target)
  apply(f,['init','--agents','claude,codex'])
  assert.deepEqual(run(args).data.changes,[])
})
