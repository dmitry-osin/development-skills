import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cli, fixture, id, run } from './fixture.mjs'
import { setup, id as saveId } from './save.mjs'

test('AT-21: package version and exit classes match in text and JSON', t=>{
  const f = fixture(t)
  function compare(args,exit,node=[]) {
    const row = run(args,undefined,node)
    const text = spawnSync(process.execPath,[...node,cli,...args],{encoding:'utf8'})
    assert.equal(row.exit,exit)
    assert.equal(text.status,exit)
    assert.equal(text.stderr,'')
    for (const reason of row.reasons) assert.ok(text.stdout.includes(reason.code))
    return {row,text:text.stdout.trim()}
  }
  const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version
  const info = compare(['--version'],0)
  assert.equal(info.row.data.version,version)
  assert.equal(info.text,version)
  assert.ok(compare([...f.args,'verify',id],1).row.reasons.some(r=>r.code==='NO_CHANGE'))
  compare(['verify',id,'--version'],2)
  compare(['verify',id,'--help'],2)
  compare([...f.args,'--root',f.other,'verify',id],2)
  assert.equal(compare([...f.args,'audit','--required'],3).row.reasons[0].code,'NO_AUTHORITY')
  const fault = "import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';" +
    "fs.readdirSync=()=>{throw new Error('test failure')};syncBuiltinESMExports()"
  assert.equal(compare([...f.args,'verify',id],4,
    ['--import','data:text/javascript,'+encodeURIComponent(fault)]).row.reasons[0].code,'INTERNAL')
})

test('AT-22: ambient test value is absent in child, CLI and saved evidence',t=>{
  const f = setup(t,undefined,undefined,`
    import {writeFileSync} from 'node:fs'
    const [report,runId] = process.argv.slice(2)
    const observed = process.env.DS_TEST_MARKER || 'isolated'
    console.log(observed)
    writeFileSync(report,JSON.stringify({schemaVersion:1,runId,cases:[{id:'partial',status:'passed',observed}]}))
  `)
  const marker = 'synthetic-only-51'
  const call = args => run([...f.args,...args],undefined,[],{env:{...process.env,DS_TEST_MARKER:marker}})
  const args = ['run',saveId,'--profile','local','--check','mixed']
  const preview = call(args)
  const result = call([...args,'--apply',preview.data.planId])
  assert.equal(result.exit,0)
  assert.equal(result.data.attempt.report.cases[0].observed,'isolated')
  assert.ok(!JSON.stringify([preview,result,call(['resume',saveId])]).includes(marker))
})
