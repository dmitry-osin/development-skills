import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { cli, folders, run, save, work } from './fixture.mjs'
import { inspect, manifest, parallel, start } from '../dist/project/files.js'
import { runCheck } from '../dist/project/run.js'

const id='APP'
const options={profile:'local',check:'build'}
const args=['run',id,'--profile','local','--check','build']
const output="fs.mkdirSync('build',{recursive:true}); fs.writeFileSync('build/result.txt','OK')"
const modes=['local','external','parallel']
function project(t,mode,body,excludeDirs=['build']) {
  const f=folders(t,mode==='external')
  const {root,loc}=f
  const path=name=>join(root,name)
  const state=(...segments)=>join(loc.state,...segments)
  const call=(...args)=>run([...f.args,...args])
  writeFileSync(path('source.txt'),'before')
  writeFileSync(path('probe.mjs'),`import fs from 'node:fs'
    if (fs.readFileSync('source.txt','utf8')!=='fixed') process.exit(41)
    ${body}\n`)
  save(state('project.json'),{schemaVersion:1,projectId:'outputs',root:loc.external?root:'.',excludeDirs,
    profiles:[{id:'local',cwd:'.',inputs:['source.txt','probe.mjs'],guards:['probe.mjs'],
      checks:[{id:'build',program:'node',args:['probe.mjs'],timeoutSeconds:10}]}]})
  save(state('work',id+'.json'),{...work,id,paths:['source.txt'],tasks:[{id:'T1'}],
    criteria:[{id:'AC-1',expected:'Build completes',checks:[{type:'command',task:'T1',...options}]}]})
  const {baseline}=start(loc,id)
  if(mode==='parallel') {
    save(state('work','PEER.json'),{...work,id:'PEER',paths:['peer.txt']})
    start(loc,'PEER')
    const ids=[id,'PEER']
    parallel(loc,ids,false,parallel(loc,ids,false).planId)
  }
  writeFileSync(path('source.txt'),'fixed')
  const view=()=>inspect(loc,id)
  const execute=async (repeat=false)=>{
    const args={...options,repeat}
    const {planId}=await runCheck(loc,id,args)
    return runCheck(loc,id,{...args,apply:planId})
  }
  return {...f,path,state,call,view,execute,baseline}
}
function checkCopy(f,original) {
  // Include excluded outputs in this comparison to catch writes to the original.
  assert.deepEqual(manifest(f.loc),original)
  assert.ok(!readdirSync(f.loc.state).some(name=>name.startsWith('run-copy-')))
  if(f.loc.external) assert.equal(existsSync(f.path('.devskills')),false)
}

for(const mode of modes) {
  test('S3 D12 '+mode+': excluded output passes via CLI, stays current and permits a repeat',async t=>{
    const f=project(t,mode,output)
    const original=manifest(f.loc)
    assert.equal(f.call('resume',id).data.baseline,f.baseline)
    const preview=f.call(...args)
    assert.equal(preview.exit,0)
    assert.deepEqual(preview.data.excludeDirs,['build'])
    assert.equal(preview.data.executionRoot===f.root,mode==='local')
    const result=f.call(...args,'--apply',preview.data.planId)
    assert.equal(result.exit,0,JSON.stringify(result.reasons))
    assert.equal(result.data.attempt.status,'passed')
    const verify=f.call('verify',id,'--brief')
    assert.equal(verify.exit,0)
    assert.equal(verify.data.snapshot,preview.data.snapshot)
    assert.equal(verify.data.summary.passed,1)
    const repeat=await f.execute(true)
    assert.equal(repeat.status,'passed')
    assert.equal(repeat.review,verify.data.review)
    assert.deepEqual(f.view().data.attempts,[result.data.attempt])
    if(mode==='local') assert.equal(readFileSync(f.path('build/result.txt'),'utf8'),'OK')
    else checkCopy(f,original)
  })

  test('S3 D12 '+mode+': old baseline without exclusions still rejects build output',async t=>{
    const f=project(t,mode,output,[])
    const base=f.state('baselines',id+'.json')
    const original=readFileSync(base,'utf8')
    assert.ok(!('excludeDirs' in JSON.parse(original)))
    assert.equal((await f.execute()).detail,'CHANGED_DURING_RUN')
    assert.equal(readFileSync(base,'utf8'),original)
    assert.equal(f.view().data.summary.passed,0)
  })

  test('S3 D12 '+mode+': an ordinary file is not an excluded directory',t=>{
    const f=project(t,mode,"fs.writeFileSync('build','wrong type')")
    const preview=f.call(...args)
    const result=spawnSync(process.execPath,[cli,...f.args,...args,'--apply',preview.data.planId],{encoding:'utf8'})
    assert.equal(result.status,3)
    assert.match(result.stdout,/обычные каталоги: build/)
    const attempt=JSON.parse(readFileSync(f.state('runs',id,'000001.json'),'utf8'))
    assert.equal(attempt.status,'error')
    assert.equal(attempt.exitCode,0)
    assert.equal(existsSync(f.path('build')),mode==='local')
  })

  for(const name of ['source.txt','build-sibling.txt']) {
    test('S3 D12 '+mode+': excluded output cannot hide a change to '+name,async t=>{
      const f=project(t,mode,output+"; fs.writeFileSync('"+name+"','unexpected')")
      const original=manifest(f.loc)
      const attempt=await f.execute()
      assert.equal(attempt.exitCode,0)
      assert.equal(attempt.status,'error')
      assert.equal(attempt.detail,'CHANGED_DURING_RUN')
      assert.equal(f.view().data.summary.passed,0)
      if(mode!=='local') checkCopy(f,original)
    })
  }
  test('S3 D12 '+mode+': dependency in an excluded folder is available only in the working tree',async t=>{
    const f=project(t,mode,"if(!fs.existsSync('cache/vendor/lib.txt')) process.exit(42); "+output,
      ['build','cache/vendor'])
    save(f.path('cache/vendor/lib.txt'),'local only')
    const original=manifest(f.loc)
    const attempt=await f.execute()
    if(mode==='local') {
      assert.equal(attempt.status,'passed')
      return
    }
    assert.equal(attempt.status,'failed')
    assert.equal(attempt.exitCode,42)
    assert.match(attempt.detail,/exit 42.*зависимости в копии/)
    assert.equal(f.view().data.summary.passed,0)
    assert.equal(f.view().data.attempts.length,1)
    checkCopy(f,original)
  })
}

for(const mode of ['external','parallel']) {
  test('S3 D12 '+mode+': a concurrent input change in the original invalidates a clean copy',async t=>{
    const f=project(t,mode,output)
    const {planId}=await runCheck(f.loc,id,options)
    // runCheck prepares the copy and starts the child before its first await.
    const pending=runCheck(f.loc,id,{...options,apply:planId})
    writeFileSync(f.path('source.txt'),'concurrent edit')
    const attempt=await pending
    assert.equal(attempt.exitCode,0)
    assert.equal(attempt.status,'error')
    assert.equal(attempt.detail,'CHANGED_DURING_RUN')
    assert.equal(readFileSync(f.path('source.txt'),'utf8'),'concurrent edit')
    assert.equal(existsSync(f.path('build')),false)
    assert.equal(f.view().data.summary.passed,0)
  })
}
