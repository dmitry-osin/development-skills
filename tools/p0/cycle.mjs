import assert from 'node:assert/strict'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { simulate } from './verdict.mjs'
import { ask } from './codex.mjs'

const read = file=>readFileSync(file,'utf8')
function put(file,content) {
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,typeof content==='string'?content:JSON.stringify(content))
}
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)))
function git(cwd,...args) {
  return execFileSync('git',['-c','core.hooksPath='+join(cwd,'.git','unused'),
    '-c','user.email=test@example.invalid','-c','user.name=P0','-c','commit.gpgsign=false',
    ...args],{cwd,env:gitEnv,encoding:'utf8'}).trim()
}

export function cycle({label,kit,source,out,go,live}) {
  const other = label==='C'
  const id = other?'GO-1':'CLI-1'
  const task = 'TASK-1'
  const file = other?'summary.go':'src/cli/main.ts'
  const expected = other?'Summary(1,2) returns partial':'--version --json matches package.json'
  const check = other?'partial':'version'
  const original = join(out,label+' Проект')
  let root = original
  const path = name=>join(root,name)
  const state = name=>path('.devskills/'+name)
  const cli = join(kit,'dist/cli/main.js')
  const steps = []
  function call(args,exit=0,input) {
    const cmd = spawnSync(process.execPath,[cli,...(args[0]==='release'?[]:['--root',root]),...args,'--json'],
      {cwd:root,env:gitEnv,encoding:'utf8',input:JSON.stringify(input)})
    assert.equal(cmd.status,exit,[args,cmd.stderr,cmd.stdout.slice(0,600)].join('\n'))
    const row = JSON.parse(cmd.stdout)
    const codes = row.reasons.map(r=>r.code)
    steps.push({action:args.join(' ').split(' --apply')[0]+(args.includes('--apply')?' --apply':''),
      exit:cmd.status,result:row.result,codes})
    return row
  }
  function apply(args,exit,input) {
    const preview = call(args,0,input)
    assert.equal(preview.result,'preview')
    assert.ok(preview.data.planId)
    return call([...args,'--apply',preview.data.planId],exit,input).data
  }
  const record = (entry,author='fixture')=>call(['record',id,'--author',author,'--input','-'],0,entry).data
  const resume = ()=>call(['resume',id])
  const blocked = code=>{
    const row = call(['verify',id],1)
    assert.ok(row.reasons.some(r=>r.code===code),JSON.stringify(row.reasons))
    return row.data
  }
  const commit = message=>{
    git(root,'add','-f','.')
    git(root,'commit','-qm',message)
    return git(root,'rev-parse','HEAD')
  }
  mkdirSync(root)
  if (other) {
    put(path('go.mod'),'module example.org/p0\n\ngo 1.22\n')
    put(path('summary_test.go'),`package summary
import "testing"
func TestPartial(t *testing.T) {
    got := Summary(1,2)
    t.Logf("summary=%s",got)
    if got != "partial" { t.Fail() }
}
`)
  } else cpSync(kit,root,{recursive:true})
  const protectedFiles = {'AGENTS.md':'Keep existing tests.\r\n','CLAUDE.md':'Project notes.\n',
    '.agents/skills/user/SKILL.md':'---\nname: user\ndescription: Local notes\n---\nKeep.\n',
    'requirements.md':'# Project\n\n## '+id+'\n'+(other?'- **FR-001**: ':'')+expected+'\n'}
  for (const [name,text] of Object.entries(protectedFiles)) put(path(name),text)
  put(path('.gitattributes'),'* -text\n')
  copyFileSync(join(kit,'tools/p0/check.mjs'),path('check.mjs'))
  const correct = other?`package summary
func Summary(saved, total int) string {
    if saved == 0 { return "none" }
    if saved == total { return "saved" }
    return "partial"
}
`:read(path(file))
  const before = other?'package summary\nfunc Summary(saved,total int) string { return "none" }\n':
    correct.replace('if (values.version)', 'if (false)')
  const wrong = other?correct.replace('saved == total','saved > 0'):
    correct.replace("report(0,'version',{version})","report(0,'version',{version:'0.0.0'})")
  function edit(text) {
    put(path(file),text)
    if (!other) execFileSync(process.execPath,[join(source,'node_modules/typescript/bin/tsc'),
      '-p','tsconfig.json','--typeRoots',join(source,'node_modules/@types')],{cwd:root,stdio:'inherit'})
  }
  assert.notEqual(before,correct)
  assert.notEqual(wrong,correct)
  edit(before)
  git(root,'init','-q')
  const baseCommit = commit('baseline')
  protectedFiles['notes.txt'] = 'Личная правка\r\n'
  put(path('notes.txt'),protectedFiles['notes.txt'])
  assert.equal(call(['doctor']).data.initialized,false)
  apply(['init','--agents','codex'])
  assert.equal(JSON.parse(read(state('install.json'))).files.length,5)
  const project = state('project.json')
  const args = ['check.mjs','{report}','{runId}']
  if (other) args.push(go,join(out,'go-cache'))
  const guards = ['check.mjs',...(other?['summary_test.go','go.mod']:['package.json'])]
  put(project,{...JSON.parse(read(project)),...(other?{excludeDirs:['build']}:{}),
    profiles:[{id:'local',cwd:'.',inputs:[file,...guards],guards,
    checks:[{id:check,program:'node',args,timeoutSeconds:120}]}]})
  let origin = {path:'requirements.md',section:id}
  if (other) {
    const selection = {schemaVersion:1,format:'speckit',source:'requirements.md',paths:[file],
      select:[{key:'FR-001',id,procedure:'Compare Summary(1,2) with partial'}]}
    const args = ['import','--input','-']
    apply(args,0,selection)
    assert.deepEqual(apply(args,0,selection).changes,[])
    const imported = call(['status',id]).data
    assert.equal(imported.criteria[0].expected,expected)
    origin = imported.source
  }
  put(state('work/'+id+'.json'),{schemaVersion:1,id,goal:expected,
    paths:other?[file]:[file,'dist/cli/main.js'],source:origin,
    tasks:[{id:task}],criteria:[{id:'AC-1',expected,checks:[{type:'cases',task,profile:'local',check,case:check}]}]})
  const draft = call(['status',id])
  assert.equal(draft.result,'draft')
  function session(skill,context) {
    const doctor = call(['doctor'])
    assert.equal(doctor.data.initialized,true)
    assert.equal(doctor.data.root,root)
    const files = Object.fromEntries(['requirements.md',file,'summary_test.go','go.mod','check.mjs'].map(p=>[p,read(path(p))]))
    const status = call(['status',id])
    const verify = status.result==='draft'?undefined:call(['verify',id],1)
    return ask(root,out,skill,{doctor,status,verify,files,config:JSON.parse(read(state('project.json'))),...context})
  }
  if (live) {
    session('spec')
    session('plan')
  }
  const {baseline,projectId} = call(['resume',id,'--start']).data
  assert.equal(blocked('NO_CHANGE').baseline,baseline)
  const run = ['run',id,'--profile','local','--check',check]
  edit(wrong)
  const failed = apply(run,1)
  assert.match(failed.attempt.report.cases[0].observed,other?/summary=saved$/:/^0\.0\.0 \//)
  record({kind:'claim',task,status:'done'})
  const bad = blocked('FAILED')
  const transfer = live?session('work',{resume:resume()}):{
    completed:'Failure reproduced',remaining:expected,obstacles:['failed case'],next:'Correct '+file}
  const {recordId} = record({...transfer,kind:'handoff',task,parents:[],snapshot:bad.snapshot},live?'codex':'fixture')
  const next = resume()
  assert.deepEqual(next.data.handoff.heads,[recordId])
  const review = live?session('review',{resume:next}):{
    scope:expected,findings:[{location:file,impact:'Incorrect result',reproduction:expected,check}]}
  assert.ok(review.findings.length)
  record({...review,kind:'review',task,snapshot:bad.snapshot,reviewer:live?'codex':'fixture'},live?'codex':'fixture')
  if (live) {
    const patch = session('fix',{resume:resume()})
    // Never execute generated code. Only allow the known fixture edit.
    assert.deepEqual(patch,{before:'saved > 0',after:'saved == total'})
    assert.equal(wrong.replace(patch.before,patch.after),correct)
  }
  edit(correct)
  assert.equal(resume().data.handoff.status,'changed')
  blocked('STALE')
  const passed = apply(run,0)
  assert.equal(passed.attempt.status,'passed')
  const fixed = blocked('BLOCKER')
  const again = live?session('recheck',{resume:resume()}):
    {scope:expected,findings:[]}
  assert.deepEqual(again.findings,[])
  record({...again,kind:'review',task,snapshot:fixed.snapshot,reviewer:live?'codex':'fixture'},live?'codex':'fixture')
  const reviewed = blocked('BLOCKER')
  assert.equal(reviewed.baseline,baseline)
  assert.equal(reviewed.projectId,projectId)
  assert.deepEqual(reviewed.scope,[task])
  assert.deepEqual(reviewed.changedChecks,[])
  if (!other) assert.equal(read(path('dist/cli/main.js')),read(join(kit,'dist/cli/main.js')))
  assert.deepEqual(reviewed.reviews.map(r=>r.current).sort(),[false,true])
  const commitId = commit('candidate and history')
  root = join(out,label+' checkout')
  git(out,'clone','-q','--no-local',original,root)
  const restored = resume()
  assert.equal(restored.data.review,reviewed.review)
  assert.deepEqual(restored.data.handoff.heads,[recordId])
  const local = call(['audit','--required'],3)
  assert.equal(local.reasons[0].code,'NO_AUTHORITY')
  const diagnostic = call(['audit','--done'],1)
  assert.ok(diagnostic.reasons.some(r=>r.code==='BLOCKER'))
  const brief = call(['resume',id,'--brief'])
  assert.ok(brief.data.blockers.length)
  assert.ok(Buffer.byteLength(JSON.stringify(brief))<=16384)
  const {attempt} = passed
  const bundle = {schemaVersion:1,projectId,build:createHash('sha256').update(read(path(file))).digest('hex')}
  const target = {work:id,os:process.platform==='win32'?'windows':process.platform,profile:'local',check}
  const receipt = {...bundle,...target,exitCode:attempt.exitCode,report:attempt.report}
  const release = call(['release','--input','-'],0,{schemaVersion:1,
    manifest:{...bundle,targets:[{...target,cases:[check]}]},reports:[receipt,receipt]})
  assert.equal(release.result,'coverage_only')
  assert.equal(release.data.passed,1)
  if (live) session('audit',{resume:restored,brief,release,local,diagnostic})
  const repeat = apply([...run,'--repeat'],0)
  const simulation = simulate({root,kit,owner:join(out,label+'-fixture'),data:reviewed,id,repeat})
  apply(['uninstall','--agents','codex'])
  assert.ok(!existsSync(path('.agents/skills/devskills-work/SKILL.md')))
  assert.deepEqual(resume().data.handoff.heads,[recordId])
  for (const [name,text] of Object.entries(protectedFiles)) assert.equal(read(path(name)),text)
  if (other) assert.ok(!existsSync(path('package.json')))
  return {id,expected,baseline,baseCommit,commitId,recordId,review:reviewed.review,steps,
    attempts:[failed,passed,repeat],coverage:release.data,simulation}
}
