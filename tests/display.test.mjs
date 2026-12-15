import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { cli, fixture, folders, id, run, save, work } from './fixture.mjs'
import { setup, id as saveId } from './save.mjs'
import { init, record } from '../dist/project/files.js'
import { install } from '../dist/project/install.js'

function text(f,args,exit=0,env=process.env) {
  const cmd=spawnSync(process.execPath,[cli,...f.args,...args],{encoding:'utf8',env})
  assert.equal(cmd.status,exit,cmd.stdout+cmd.stderr)
  assert.equal(cmd.stderr,'')
  assert.doesNotMatch(cmd.stdout,/"schemaVersion"|"projectId"|"snapshot"/)
  return cmd.stdout.trim()
}
const git=(f,...args)=>execFileSync('git',['-c','core.hooksPath='+join(f.root,'.git','unused'),
  '-c','user.name=fixture','-c','user.email=test@example.invalid','-c','commit.gpgsign=false',
  '-c','core.autocrlf=false',...args],{cwd:f.root,encoding:'utf8'})
const handoff=snapshot=>({kind:'handoff',parents:[],snapshot,completed:'Изменено оглавление',
  remaining:'Ревью',obstacles:[],next:'Открыть ссылку'})
const resume=f=>run([...f.args,'resume',id]).data

test('doctor: show installed skills independently from PATH, keep JSON keys and a compact brief',t=>{
  const f=folders(t,false)
  const env={...process.env,PATH:''}
  assert.match(text(f,['doctor','--brief'],0,env),/Проект не подключён/)
  const p=install(f.loc,'init','codex')
  install(f.loc,'init','codex',p.planId)
  const brief=text(f,['doctor','--brief'],0,env)
  assert.match(brief,/Codex 5\/5/)
  assert.match(brief,/CLI в PATH.*Codex нет/)
  assert.match(brief,/Codex Desktop/)
  assert.match(brief,/репозиторий не найден/)
  assert.ok(brief.split('\n').length<=7)
  const full=text(f,['doctor'],0,env)
  assert.match(full,/codex \/ audit  current/)
  for(const args of [[],['--brief']]) {
    const d=run([...f.args,'doctor',...args],undefined,[],{env})
    assert.equal(d.result,'diagnosis')
    const {tools,skills}=d.data
    assert.equal(skills.status,'current')
    for(const name of ['codex','claude']) {
      assert.equal(tools[name+'Cli'],false)
      assert.equal(tools[name],tools[name+'Cli'])
    }
  }
  writeFileSync(join(f.root,'.agents/skills/devskills-work/SKILL.md'),'changed')
  assert.match(text(f,['doctor','--brief']),/Codex 4\/5.*конфликт/)
  assert.match(text(f,['doctor']),/work  modified/)
})

test('status: empty project, draft and external state, preserve structured output',t=>{
  const f=folders(t,true)
  init(f.loc,init(f.loc).planId)
  assert.match(text(f,['status']),/Работ пока нет/)
  save(f.file,work)
  const list=text(f,['status'])
  assert.match(list,/внешнее состояние/)
  assert.match(list,/FIX-1 +— +Черновик/)
  assert.match(text(f,['status',id]),/Открытые вопросы/)
  assert.equal(run([...f.args,'status',id]).result,'draft')
  assert.equal(run([...f.args,'status']).data.works[0].started,false)
})

test('status: a claim and passed counts cannot hide NO_CHANGE or a blocker, show debt and safe text',t=>{
  const f=fixture(t,{external:false})
  f.observe()
  record(f.loc,id,{kind:'claim',task:id,status:'done'})
  record(f.loc,id,{kind:'debt',task:id,id:'D-1',owner:'editor',reason:'ручная сверка',
    risk:'пропуск',due:'2000-01-01',condition:'добавить тест'})
  assert.match(text(f,['status']),/FIX-1 +1\/1 +Заблокировано +Нет передачи/)
  assert.match(text(f,['status',id]),/NO_CHANGE/)
  f.set('after')
  f.observe()
  record(f.loc,id,{kind:'blocker',text:'первая\n\u001b[31mвторая'})
  const result=text(f,['status'])
  assert.match(result,/Заблокировано работ  1/)
  assert.match(result,/просрочено 1/)
  assert.match(result,/BLOCKER/)
  assert.doesNotMatch(result,/Готово к ревью/)
  const detail=text(f,['status',id])
  assert.match(detail,/D-1 \(просрочен\)/)
  assert.doesNotMatch(detail,/\u001b/)
  assert.equal(run([...f.args,'verify',id]).exit,1)
  assert.equal(run([...f.args,'status',id]).data.history.length,5)
})

test('handoff: commit changes only Git, interrupted check, review and snapshot changes take precedence',t=>{
  const f=fixture(t,{external:false})
  git(f,'init','-q')
  f.set('after')
  f.observe()
  const before=resume(f)
  record(f.loc,id,handoff(before.snapshot))
  assert.equal(resume(f).handoff.status,'current')
  git(f,'add','README.md')
  git(f,'commit','-qm','record observed bytes')
  const after=resume(f)
  assert.equal(after.handoff.status,'git_changed')
  assert.equal(after.snapshot,before.snapshot)
  assert.equal(after.review,before.review)
  assert.deepEqual(after.handoff.versions[0].since,[])
  assert.equal(run([...f.args,'status']).data.works[0].handoff,'git_changed')
  assert.equal(run([...f.args,'resume',id,'--brief']).data.handoff.status,'git_changed')
  assert.equal(run([...f.args,'verify',id]).result,'ready_for_review')
  assert.match(text(f,['status']),/1\/1 +Готово к ревью +Изменился Git/)
  assert.match(text(f,['status',id]),/git_changed[\s\S]+HEAD — → [0-9a-f]{7}[\s\S]+Открыть ссылку/)
  assert.match(text(f,['status',id],0,{...process.env,PATH:''}),/доступность данных Git/)
  const lock=join(f.loc.state,'runs',id,'.running')
  save(lock,{runId:'interrupted'})
  assert.equal(resume(f).handoff.status,'changed')
  assert.match(text(f,['status'],3),/RUN_CONFLICT/)
  assert.match(text(f,['status',id],3),/Конфликт/)
  unlinkSync(lock)
  record(f.loc,id,{kind:'blocker',text:'проверить'})
  assert.equal(resume(f).handoff.status,'changed')
  assert.equal(resume(f).handoff.versions[0].reviewChanged,true)
  f.set('before')
  assert.equal(resume(f).handoff.versions[0].snapshotChanged,true)
  assert.match(text(f,['status']),/STALE/)
})

test('handoff: missing attempt after Git change is never explained as Git alone',async t=>{
  const f=setup(t)
  git(f,'init','-q')
  f.fix()
  const attempt=await f.check()
  assert.equal(attempt.status,'passed')
  f.add(handoff(f.view().data.snapshot))
  git(f,'add','src/save.mjs')
  const file=join(f.loc.state,'runs',saveId,'000001.json')
  assert.equal(JSON.parse(readFileSync(file)).runId,attempt.runId)
  unlinkSync(file)
  const r=run([...f.args,'status',saveId])
  assert.equal(r.data.handoff.status,'changed')
  assert.deepEqual(r.data.handoff.versions[0].missingRuns,[attempt.runId])
  assert.match(text(f,['status',saveId]),/Утрачено запусков  1/)
  assert.doesNotMatch(text(f,['status','TASK-17']),/Готово к ревью/)
})
