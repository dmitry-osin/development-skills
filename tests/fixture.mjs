import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { init, location, start, inspect, record } from '../dist/project/files.js'

export const cli = fileURLToPath(new URL('../dist/cli/main.js', import.meta.url))
export const work = JSON.parse(readFileSync(new URL('../examples/FIX-1.json', import.meta.url)))
export const id = work.id
export const observation = {criterion: 'AC-1', status: 'passed', observed: 'Ссылка открывает заголовок «Установка».'}

export function save(file, value) {
  mkdirSync(dirname(file), {recursive: true})
  writeFileSync(file, JSON.stringify(value))
}

export function run(args, input, nodeArgs = [],options = {}) {
  const cmd = spawnSync(process.execPath, [...nodeArgs, cli, ...args, '--json'],
    {encoding: 'utf8', input: JSON.stringify(input),...options})
  assert.equal(cmd.stderr, '')
  assert.ok(Number.isInteger(cmd.status), 'CLI did not exit normally')
  return {exit: cmd.status, ...JSON.parse(cmd.stdout)}
}

export function folders(t, external = true) {
  const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'ds-этап 1-')))
  t.after(() => rmSync(temp, {recursive:true, force:true}))
  const root = join(temp, 'A', 'Пример')
  const other = join(temp, 'B', 'Пример')
  const owner = join(temp, 'контроль')
  for (const dir of [root,other,owner]) mkdirSync(dir, {recursive:true})
  const readme = join(root, 'README.md')
  function set(name) {
    copyFileSync(new URL('./fixtures/FIX-1/' + name + '.md', import.meta.url), readme)
  }
  set('before')
  copyFileSync(readme, join(other,'README.md'))
  const loc = location(root,external ? join(temp,'state') : undefined)
  const args = ['--root',root,...(external ? ['--state',loc.state] : [])]
  const file = join(loc.state,'work',id + '.json')
  return {root, other, owner, loc, args, file, set, readme}
}

export function fixture(t, options = {}) {
  const f = folders(t, options.external)
  const {loc,owner,file} = f
  init(loc,init(loc).planId)
  save(file,options.work ?? work)
  const {baseline,projectId} = start(loc,id)
  const target = {schemaVersion:1,root:loc.root,state:loc.state,projectId,workId:id,baseline,current:0}
  const targetFile = join(owner,'target.json')
  save(targetFile,target)
  function inspectNow() { return inspect(loc,id) }
  function observe(item = observation) {
    record(loc,id,{kind:'manual', snapshot:inspectNow().data.snapshot, observation:item})
  }
  function decide(overrides = {}) {
    const sequence = ++target.current
    const decision = {schemaVersion:1,sequence,decision:'accepted',review:inspectNow().data.review,
      time:new Date().toISOString(),reviewer:'fixture-reviewer',observations:[observation],...overrides}
    const path = join(owner,'decisions',String(sequence).padStart(6,'0')+'.json')
    save(path,decision)
    save(targetFile,target)
    return path
  }
  return {...f,target,targetFile,inspectNow,observe,decide}
}
