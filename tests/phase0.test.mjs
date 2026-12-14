import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { blockers, testProblems } from '../pilot/policy.mjs'
import { folders, work } from './fixture.mjs'
import { parseWork } from '../dist/core/model.js'

test('A: two empty Git roots, spaces and Cyrillic, no first commit', t => {
  const {root,other} = folders(t)
  for (const cwd of [root,other]) {
    const git = (...args) => execFileSync('git',args,{cwd,encoding:'utf8'}).trim()
    git('init','-q')
    assert.equal(git('rev-list','--all','--count'),'0')
    assert.equal(git('ls-files'),'')
  }
})

test('FIX-1 fixture agrees with the published manual contract', () => {
  const spec = readFileSync(new URL('../docs/contracts.md', import.meta.url),'utf8')
  const sample = JSON.parse(spec.split('```json')[1].split('```')[0])
  assert.deepEqual(parseWork(work),sample)
})

test('AT-17: document pilot limitations, without the Backlog CLI', () => {
  const ac = [{index:1,checked:true}]
  const parent = {id:'X',status:'Done',acceptanceCriteria:ac,definitionOfDone:ac,
    dependencies:['Y'],finalSummary:'Reviewed example'}
  const child = {id:'Y',status:'Done',labels:[],acceptanceCriteria:[],definitionOfDone:[],dependencies:[]}
  assert.deepEqual(blockers(parent,[child],'example'),[])
  assert.equal(blockers(child,[],undefined).length,3)
  assert.deepEqual(testProblems(ac, Array(2).fill({passed:true,name:'TASK-1 AC1: example'})),[])
})
