import { copyFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { folders, save } from './fixture.mjs'
import { inspect, record, start, readHistory } from '../dist/project/files.js'
import { runCheck } from '../dist/project/run.js'
import { audit } from '../dist/project/audit.js'
import { digest } from '../dist/core/model.js'

const example = name => new URL('../examples/' + name,import.meta.url)
export const sample = () => JSON.parse(readFileSync(example('SAVE-01.json')))
export const config = () => JSON.parse(readFileSync(example('save-project.json')))
export const id = 'SAVE-01'
export const options = {check:'mixed',profile:'local'}
export const manual = {criterion:'AC-2',key:'AC-2/TASK-18/native/restart',status:'passed',
  observed:'Фикстура с перезапуском — прочитано «черновик»'}

export function setup(t,work=sample(),project=config(),script,source) {
  const f = folders(t,false)
  const {root,loc,owner} = f
  cpSync(example('save'),root,{recursive:true})
  const adapter = join(root,'tools','report.mjs')
  if (source) writeFileSync(join(root,'docs','save.md'),source)
  if (script) writeFileSync(adapter,script)
  const workFile = join(loc.state,'work',id+'.json')
  const projectFile = join(loc.state,'project.json')
  save(workFile,work)
  save(projectFile,project)
  const {baseline,projectId} = start(loc,id)
  const target = {schemaVersion:1,root,state:loc.state,projectId,workId:id,baseline,current:0}
  const view = task => inspect(loc,id,task)
  const add = entry => record(loc,id,entry)
  const observe = (observation=manual) => add({kind:'manual',snapshot:view().data.snapshot,observation})
  const fix = () => copyFileSync(example('save-fixed.mjs'),join(root,'src','save.mjs'))
  async function check(overrides={},place=loc) {
    const args = {...options,...overrides}
    const {planId} = await runCheck(place,id,args)
    return runCheck(place,id,{...args,apply:planId})
  }
  const runs = join(owner,'runs',id)
  async function repeat(task,place=loc,overrides={}) {
    const row = await check({task,repeat:true,...overrides},place)
    cpSync(join(place.state,'repeats',id),runs,{recursive:true})
    return row
  }
  function decide(task,overrides={}) {
    target.task = task
    const {data} = view(task)
    const sequence = ++target.current
    const decision = {schemaVersion:1,sequence,decision:'accepted',review:data.review,
      time:new Date().toISOString(),reviewer:'fixture-reviewer',tasks:data.scope,
      assessment:'Проверены случаи смешанного результата, состав задач и изменения тестов',
      rationale:'Сопоставлены оба исхода, данные проверены в пределах выбранной задачи',
      observations:[],runs:readHistory(runs,work,true).map(digest),...overrides}
    save(join(owner,'decisions',String(sequence).padStart(6,'0')+'.json'),decision)
    save(join(owner,'target.json'),target)
  }
  const gate = () => audit(loc,owner)
  const codes = () => gate().issues.map(i=>i.code)
  return {...f,work,project,workFile,projectFile,adapter,target,runs,fix,add,observe,view,
    check,repeat,decide,gate,codes}
}
