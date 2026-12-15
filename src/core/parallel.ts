import { isAbsolute, relative, resolve, sep } from 'node:path'
import { changes } from './check.js'
import { digest, requireData, unique, type Baseline, type Manifest } from './model.js'

const lower = (path:string)=>path.toLowerCase()
const covers = (parent:string,path:string)=>path===parent || path.startsWith(parent+'/')
const overlaps = (a:string,b:string)=>covers(lower(a),lower(b)) || covers(lower(b),lower(a))

export function groupFor(bases:Baseline[]) {
  requireData(bases.length>=2,'Нужно не менее двух начатых работ')
  unique(bases.flatMap(({work})=>[work.id,...(work.tasks ?? []).map(t=>t.id)]))
  for (const [i,{work}] of bases.entries()) {
    for (const other of bases.slice(0,i))
      for (const p of work.paths)
        requireData(!other.work.paths.some(q=>overlaps(p,q)),
          'Пересечение путей '+work.id+' и '+other.work.id+' — '+p)
  }
  const members = bases.map(b=>({work:b.work.id,baseline:digest(b)}))
  return {schemaVersion:1,projectId:bases[0].projectId,members}
}

function protectedPaths(root:string,base:Baseline) {
  const {work}=base
  const profiles=base.profiles ?? []
  const used=new Set(work.criteria.flatMap(c=>c.checks.map(ch=>ch.profile)))
  const inputs = [
    ...(work.source ? [work.source.path] : []),
    ...(work.fileMap ?? []).flatMap(f=>[f.path,...f.dependsOn]),
    ...work.criteria.flatMap(c=>c.checks.flatMap(ch=>ch.artifact ? [ch.artifact] : [])),
    ...profiles.filter(p=>used.has(p.id)).flatMap(p=>p.inputs),
    // Keep the project-wide verifier boundary used by evaluate(), even for
    // manual work that does not invoke that particular profile.
    ...profiles.flatMap(p=>p.guards ?? (p.checks ? p.inputs : []))
  ]
  for (const p of profiles) for (const check of p.checks ?? []) {
    for (const value of [check.program,...check.args]) {
      const path=relative(root,resolve(root,p.cwd,value))
      if (path && !isAbsolute(path) && !path.startsWith('..'+sep))
        inputs.push(path.split(sep).join('/'))
    }
  }
  return inputs
}

// Scope exceptions must not hide a source, dependency or check input.
export function protectedInput(root:string,base:Baseline) {
  const inputs=protectedPaths(root,base)
  return (path:string)=>inputs.some(p=>overlaps(p,path))
}

// Only the intersection of two known starting states can be partitioned.
// Files already changed before a later work started stay in its context.
export function partition(root:string,base:Baseline,bases:Baseline[],files:Manifest,group:string) {
  const protectedPath=protectedInput(root,base)
  const original=new Map(base.files)
  const peers=bases.filter(b=>b.work.id!==base.work.id).map(b=>({
    work:b.work.id,paths:b.work.paths,map:b.work.fileMap,original:new Map(b.files)
  }))
  const owners=new Map<string,string>()
  for (const path of new Set([...original.keys(),...files.map(([p])=>p)])) {
    const peer=peers.find(other=>other.paths.some(p=>covers(p,path)))
    if (!peer || (peer.map?.length && !peer.map.some(f=>f.path===path)) || protectedPath(path) ||
        peer.original.get(path)!==original.get(path)) continue
    owners.set(path,peer.work)
  }
  const diff=changes(base.files,files)
  const foreign=diff.flatMap(row=>{
    const work=owners.get(row.path)
    return work ? [{...row,work}] : []
  })
  return {id:group,peers:peers.map(p=>p.work),foreign,
    files:files.filter(([path])=>!owners.has(path)),diff:diff.filter(d=>!owners.has(d.path))}
}

export type Partition = ReturnType<typeof partition>
