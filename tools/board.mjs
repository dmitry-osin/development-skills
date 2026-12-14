// AT-08 uses the optional, pinned pilot dependency. Do not write to the pilot.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, writeFileSync } from 'node:fs'

const cli = resolve('dist/cli/main.js')
const backlog = realpathSync.native('pilot/node_modules/backlog.md/cli.js')
const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>! /^(GIT_|BACKLOG_)/i.test(k)))
mkdirSync('artifacts',{recursive:true})
const dir = realpathSync.native(mkdtempSync('artifacts/board-'))
const mapping = {schemaVersion:1,items:[{task:'B',title:'Second',status:'Queue'},{task:'A',title:'First',status:'Queue'}]}
const work = {schemaVersion:1,id:'FEATURE',goal:'Two changes',paths:['main.go'],tasks:[{id:'B',dependsOn:['A']},{id:'A'}],
  criteria:[{id:'AC',expected:'Both work',checks:['A','B'].map(task=>({
    type:'manual',task,profile:'local',check:'read',procedure:'Read result'}))}]}
const results = []
for (const prefix of ['TASK','ISSUE']) {
  const root = join(dir,prefix)
  mkdirSync(root)
  const exec = (program,...args)=>execFileSync(program,args,{cwd:root,env,encoding:'utf8'}).trim()
  const bl = (...args)=>exec(process.execPath,backlog,...args)
  const git = (...args)=>exec('git',...args)
  const ds = (args,exit=0,node=[])=>{
    const cmd = spawnSync(process.execPath,[...node,cli,'--root',root,...args,'--json'],
      {env,encoding:'utf8',input:JSON.stringify(mapping)})
    assert.equal(cmd.status,exit,cmd.stderr || cmd.stdout.slice(0,600))
    return cmd.stdout && JSON.parse(cmd.stdout)
  }
  git('init','-q')
  bl('init','Example','--no-git','--integration-mode','none','--task-prefix',prefix.toLowerCase(),'--defaults')
  const config = join(root,'backlog/config.yml')
  const settings = readFileSync(config,'utf8').replaceAll('To Do','Queue').replaceAll('In Progress','Working')
  writeFileSync(config,settings)
  ds(['init','--apply',ds(['init']).data.planId])
  const project = join(root,'.devskills/project.json')
  writeFileSync(project,JSON.stringify({...JSON.parse(readFileSync(project)),
    profiles:[{id:'local',cwd:'.',inputs:['main.go']}]}))
  mkdirSync(join(root,'.devskills/work'))
  writeFileSync(join(root,'.devskills/work/FEATURE.json'),JSON.stringify(work))
  writeFileSync(join(root,'main.go'),'package main\n')
  const args = ['board','FEATURE','--cli',backlog,'--input','-']
  const preview = ds(args).data
  assert.equal(JSON.parse(bl('task','list','--json')).tasks.length,0)
  // Exit immediately after CLI creation, before the adapter can publish the binding.
  const fault = `import cp from 'node:child_process'
    import {syncBuiltinESMExports} from 'node:module'
    const spawn = cp.spawnSync
    cp.spawnSync = (bin,argv,opts)=>{
      const result = spawn(bin,argv,opts)
      if (argv[2]==='create' && result.status===0) process.exit(77)
      return result
    }
    syncBuiltinESMExports()`
  ds([...args,'--apply',preview.planId],77,['--import','data:text/javascript,'+encodeURIComponent(fault)])
  assert.equal(JSON.parse(bl('task','list','--json')).tasks.length,1)
  ds([...args,'--apply',preview.planId],2)
  const sync = ()=>ds([...args,'--apply',ds(args).data.planId]).data.items
  const created = sync()
  assert.deepEqual(created.map(i=>i.current.id),[prefix+'-1',prefix+'-2'])
  assert.deepEqual(created[1].current.dependencies,[prefix+'-1'])
  assert.deepEqual(sync(),created)
  assert.equal(JSON.parse(bl('task','list','--json')).tasks.length,2)
  bl('task','edit',prefix+'-1','--status','Done','--plain')
  bl('task','archive',prefix+'-1')
  const linked = sync()
  assert.ok(linked[0].current.archived && linked[0].current.status==='Done')
  assert.equal(JSON.parse(bl('task','list','--json')).tasks.length,1)
  assert.equal(git('rev-list','--all','--count'),'0')
  assert.equal(git('ls-files'),'')
  assert.equal(readFileSync(config,'utf8'),settings)
  ds(['resume','FEATURE','--start'])
  ds(['board','FEATURE','--cli',join(dir,'missing.js'),'--input','-'],3)
  const verify = ds(['verify','FEATURE'],1)
  assert.equal(verify.data.summary.total,2)
  assert.equal(verify.data.summary.passed,0)
  assert.equal(ds(['audit','--required'],3).reasons[0].code,'NO_AUTHORITY')
  results.push({prefix,afterStop:1,afterRetry:created.length,archived:linked[0].current.id,
    dependencies:linked[1].current.dependencies,commits:0,withoutAdapter:verify.data.summary})
}
console.log(JSON.stringify({version:'1.57.4',results},null,2))
