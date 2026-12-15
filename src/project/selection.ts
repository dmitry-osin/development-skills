import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Failure, failureOf } from '../core/model.js'
import { plainPath, readJson } from './json.js'

type Names={tasks?:{id?:string,dependsOn?:string[],kind?:string}[]}

export function taskDefinition(task:{id:string,dependsOn?:string[],kind?:string}) {
  return JSON.stringify([task.id,[...(task.dependsOn ?? [])].sort(),task.kind])
}

// Index only known names. Draft criteria may still be empty. Started work
// keeps its approved names even when the working file is edited or missing.
export function checkNames(state:string) {
  const names=new Map<string,Map<string,string>>()
  function add(id:string,source:string,definition:string) {
    const key=id.toUpperCase()
    const matches=names.get(key) ?? new Map<string,string>()
    matches.set(source,definition)
    names.set(key,matches)
  }
  const started=new Set<string>()
  for(const scope of ['baselines','work']) {
    const dir=join(state,scope)
    plainPath(dir)
    if(!existsSync(dir)) continue
    for(const file of readdirSync(dir).sort()) {
      if(!file.endsWith('.json') || started.has(file)) continue
      const id=file.slice(0,-5)
      add(id,id,'work:'+id)
      let work:Names
      try {
        const raw=readJson(join(dir,file)) as Names & {work?:Names}
        work=scope==='work'?raw:raw?.work ?? {}
      } catch(error) {
        // Invalid files are reported by inventory/inspect. They must not
        // hide unrelated rows. The filename still reserves the work ID.
        if (failureOf(error).exit!==4) continue
        throw error
      }
      if(scope==='baselines') started.add(file)
      if(!Array.isArray(work?.tasks)) continue
      for(const task of work.tasks) {
        if(typeof task?.id!=='string') continue
        const dependsOn=Array.isArray(task.dependsOn)?task.dependsOn.filter(d=>typeof d==='string'):[]
        add(task.id,id+' --task '+task.id,taskDefinition({id:task.id,dependsOn,kind:task.kind}))
      }
    }
  }
  return (id:string)=>{
    const matches=names.get(id.toUpperCase())
    if(matches && new Set(matches.values()).size>1)
      throw new Failure(3,'AMBIGUOUS_ID','Несовместимые определения '+id+': '+[...matches.keys()].join(', '))
  }
}
