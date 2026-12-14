import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// Exercise the decision algorithm with synthetic evidence. This cannot test F.
export function simulate({root,kit,owner,id,data,repeat}) {
  const state = join(root,'.devskills')
  for (const dir of ['decisions',join('runs',id)]) mkdirSync(join(owner,dir),{recursive:true})
  const blockers = data.blockers.map(b=>b.hash)
  assert.equal(blockers.length,1)
  writeFileSync(join(owner,'target.json'),JSON.stringify({
    schemaVersion:1,projectId:data.projectId,root,state,workId:id,baseline:data.baseline,current:1,blockers
  }))
  writeFileSync(join(owner,'decisions','000001.json'),JSON.stringify({
    schemaVersion:1,sequence:1,decision:'accepted',review:data.review,reviewer:'test-fixture',
    time:new Date().toISOString(),observations:[],tasks:data.scope,assessment:'Named case reproduced',
    runs:[repeat.hash],resolved:blockers.map(hash=>({hash,reason:repeat.attempt.report.cases[0].observed}))
  }))
  const file = join(owner,'runs',id,'000001.json')
  copyFileSync(join(state,'repeats',id,'000001.json'),file)
  function check(exit) {
    const url = pathToFileURL(join(kit,'dist/project/audit.js')).href
    const cmd = spawnSync(process.execPath,['--permission','--allow-fs-read=*','--input-type=module','-e',
      `import {audit} from '${url}'
       const [loc,dir] = JSON.parse(process.argv[1])
       const {exit,result,issues} = audit(loc,dir)
       console.log(JSON.stringify({exit,result,codes:issues.map(i=>i.code)}))
       process.exitCode = exit`, JSON.stringify([{root,state,external:false},owner])],{encoding:'utf8'})
    assert.equal(cmd.status,exit,cmd.stderr || cmd.stdout)
    return JSON.parse(cmd.stdout)
  }
  const complete = check(0)
  assert.equal(complete.result,'accepted')
  unlinkSync(file)
  const missing = check(1)
  assert.ok(missing.codes.includes('REPEAT_REQUIRED') && missing.codes.includes('RUN_CONFLICT'))
  return {complete,missing}
}
