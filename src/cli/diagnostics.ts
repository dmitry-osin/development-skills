import {reason,type Reason} from '../core/model.js'

// Keep the original issue list for the verdict and the full JSON response.
export function compact(issues:Reason[],id:string) {
  const rest:Reason[]=[]
  const paths=new Map<string,Set<string>>()
  const counts:Record<string,number>={}
  for (const issue of issues) {
    const {code,ref}=issue
    if (code!=='OUT_OF_SCOPE' && code!=='UNPLANNED_FILE') {
      rest.push(issue)
      continue
    }
    counts[code]=(counts[code] ?? 0)+1
    const codes=paths.get(ref) ?? new Set<string>()
    codes.add(code)
    paths.set(ref,codes)
  }
  if (!paths.size) return {reasons:issues,rest,fileIssues:undefined,paths}
  const groups=new Map<string,{path:string,codes:string[],count:number}>()
  for (const [ref,set] of paths) {
    const path=ref.slice(0,ref.lastIndexOf('/')+1) || ref
    const codes=[...set].sort()
    const key=JSON.stringify([path,codes])
    const group=groups.get(key) ?? {path,codes,count:0}
    group.count++
    groups.set(key,group)
  }
  const top=[...groups.values()].sort((a,b)=>b.count-a.count || a.path.localeCompare(b.path)).slice(0,6)
  const other=paths.size-top.reduce((n,g)=>n+g.count,0)
  const fileIssues={paths:paths.size,counts,groups:top.map(g=>({...g,
    path:g.path.length>96 ? g.path.slice(0,95)+'…' : g.path})),other}
  const reasons=Object.keys(counts).sort().map(code=>
    reason(code,id,'Причин '+counts[code]+'. Все пути — status '+id+' --json'))
  return {fileIssues,rest,reasons:[...rest,...reasons],paths}
}
