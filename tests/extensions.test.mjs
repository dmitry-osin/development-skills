import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fixture, folders, id, run, save } from './fixture.mjs'
import { setup, config, sample } from './save.mjs'
import { init, start, verify } from '../dist/project/files.js'
import { diagnose } from '../dist/project/audit.js'
import { parseTap } from '../dist/core/tap.js'

test('AT-23: bounded brief preserves blockers and links without changing full history',t=>{
  const f = fixture(t)
  const call = (args,entry)=>run([...f.args,...args],entry)
  const put = entry=>assert.equal(call(['record',id,'--input','-'],entry).exit,0)
  put({kind:'note',text:'Большая запись '.repeat(4000)})
  put({kind:'blocker',text:'Препятствие '.repeat(4000)})
  const brief = call(['resume',id,'--brief'])
  assert.ok(Buffer.byteLength(JSON.stringify(brief))<16384)
  assert.ok(brief.data.links.includes('status '+id))
  assert.equal(brief.data.blockerCount,1)
  assert.ok(brief.reasons.some(r=>r.code==='BLOCKER'))
  assert.equal(call(['resume',id]).data.history.length,2)
  assert.equal(call(['resume',id,'--brief','--start']).exit,2)
})

test('AT-23: batch diagnostics equal fresh task verification across shared work and changes',t=>{
  const f = setup(t)
  const task = 'TASK-17'
  const other = {...sample(),id:'OTHER'}
  save(join(f.loc.state,'work','OTHER.json'),other)
  start(f.loc,other.id)
  f.add({kind:'claim',task,status:'done'})
  for (const change of [()=>{},f.fix,()=>f.add({kind:'blocker',text:'Review'})]) {
    change()
    const direct = verify(f.loc,'SAVE-01',task)
    const batch = diagnose(f.loc)
    assert.deepEqual(batch.issues,direct.issues)
    assert.deepEqual(batch.claims[0].summary,direct.data.summary)
  }
})

test('AT-24: delivery is explicitly scoped, repeated evidence is idempotent and conflicts block',()=>{
  const base = {schemaVersion:1,projectId:'demo',build:'b'.repeat(64)}
  const target = os=>({work:'R-1',profile:'unit',check:'test',os,cases:['partial']})
  const report = os=>({...base,os,work:'R-1',profile:'unit',check:'test',exitCode:0,
    report:{schemaVersion:1,runId:'test-'+os,cases:[{id:'partial',status:'passed',observed:'partial'}]}})
  const win = report('windows'), linux = report('linux')
  const call = (reports,targets=['windows','linux'])=>run(['release','--input','-'],{
    schemaVersion:1,manifest:{...base,targets:targets.map(target)},reports})
  const full = call([win,linux])
  assert.equal(full.result,'coverage_only')
  assert.equal(full.data.passed,2)
  assert.deepEqual(full,call([linux,win,win]))
  assert.equal(call([win]).exit,1)
  assert.equal(call([win],['windows']).data.total,1)
  assert.equal(call([win,linux],['windows']).exit,1)
  assert.equal(call([win,linux,{...win,build:'c'.repeat(64)}]).reasons[0].code,'BUILD_MISMATCH')
  assert.equal(call([win,linux,{...win,exitCode:1}]).result,'blocked')
  const clash = call([win,{...linux,report:win.report}])
  assert.equal(clash.exit,1)
  assert.equal(clash.data.passed,0)
  assert.deepEqual(clash,call([{...linux,report:win.report},win]))
  assert.equal(call([win,linux,{...win,exitCode:1}]).data.passed,1)
  assert.equal(call([win,{...linux,exitCode:null}]).exit,1)
  assert.equal(call([linux],[]).exit,2)
  assert.equal(call([win],['windows','windows']).exit,2)
  for(const status of ['skipped','failed','unavailable']) {
    const changed = report('linux')
    changed.report.cases[0].status = status
    assert.equal(call([win,changed]).data.passed,1)
  }
})

for (const [format,key,section] of [
  ['speckit','FR-001','- **FR-001**: Return partial\n- **FR-002**: Unselected'],
  ['openspec','Save','### Requirement: Save\nMUST save\n#### Scenario: Mixed\n- THEN Return partial\n### Requirement: Other\nOther']
]) test('AT-25: '+format+' selective repeat, drift, deletion and stale plan preserve original scope',t=>{
  const f = folders(t,false)
  init(f.loc,init(f.loc).planId)
  const spec = {schemaVersion:1,format,source:'spec.md',paths:['README.md'],
    select:[{id,key,procedure:'Try two files'}]}
  const file = join(f.root,spec.source)
  const text = '~~~md\n'+section+'\n~~~\n'+section
  const sync = (apply,body=spec)=>run([...f.args,'import','--input','-',...(apply?['--apply',apply]:[])],body)
  writeFileSync(file,Buffer.from([0xc0,0xff]))
  const invalid=sync()
  assert.equal(invalid.exit,2)
  assert.match(invalid.reasons[0].message,/UTF-8/)
  writeFileSync(file,text)
  const preview = sync()
  assert.equal(preview.result,'preview')
  assert.equal(preview.data.changes.length,1)
  assert.ok(!preview.data.changes[0].criteria[0].expected.includes('Unselected'))
  writeFileSync(file,text+'\n')
  assert.equal(sync(preview.data.planId).exit,2)
  assert.equal(sync(sync().data.planId).result,'imported')
  assert.deepEqual(sync().data.changes,[])
  assert.equal(sync(sync().data.planId).exit,0)
  assert.deepEqual(readdirSync(join(f.loc.state,'work')),[id+'.json'])
  const original = readFileSync(f.file)
  const newId = {...spec,select:[{...spec.select[0],id:'OTHER'}]}
  assert.equal(sync(undefined,newId).exit,1)
  writeFileSync(file,text.replaceAll('partial','[NEEDS CLARIFICATION: which result?]'))
  assert.equal(sync().reasons[0].code,'OPEN_QUESTION')
  writeFileSync(file,text.replaceAll('partial','full'))
  assert.equal(sync().reasons[0].code,'CONFLICT')
  assert.throws(()=>start(f.loc,id))
  writeFileSync(file,text)
  start(f.loc,id)
  writeFileSync(file,'# Empty')
  assert.equal(sync().reasons[0].code,'REMOVED')
  assert.ok(verify(f.loc,id).issues.some(i=>i.code==='SOURCE_CHANGED'))
  assert.deepEqual(readFileSync(f.file),original)
  writeFileSync(file,section+'\n'+section)
  assert.equal(sync().exit,2)
})

test('AT-25: TAP 13 keeps skips in real attempts and refuses missing, repeated and foreign cases',async t=>{
  const project = config()
  project.profiles[0].checks[0].format='tap13'
  const source = `import {writeFileSync} from 'node:fs'
    const [file,id]=process.argv.slice(2)
    writeFileSync(file,'TAP version 13\\n# runId '+id+'\\n1..1\\nok 1 - partial # SKIP no display\\n')`
  const f = setup(t,undefined,project,source)
  f.fix()
  const skipped = await f.check()
  assert.equal(skipped.status,'skipped')
  assert.equal(skipped.report.cases[0].status,'skipped')
  assert.ok(f.view('TASK-17').issues.length)
  writeFileSync(f.adapter,source.replace(' # SKIP no display',''))
  assert.equal((await f.check()).status,'passed')
  const parse = lines=>parseTap('TAP version 13\n# runId test\n'+lines,'test')
  assert.equal(parse('not ok 1 - partial\n1..1').cases[0].status,'failed')
  assert.equal(parse('ok 1 - partial # TODO later\n1..1').cases[0].status,'skipped')
  for (const lines of ['1..2\nok 1 - partial','1..2\nok 1 - partial\nok 2 - partial',
    '1..1\nok 1 - partial\nBail out!', '1..1\nok 2 - partial']) assert.throws(()=>parse(lines))
  assert.throws(()=>parseTap('TAP version 13\n# runId old\n1..1\nok 1 - partial','test'))
})
