import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// S11. Use the same input with the fixture helpers of each kit so each
// run has that kit's own snapshot, command identity and execution history.
export async function chain(t,{setup,sample}) {
  const w=sample()
  const ids=['PRESETS','RUNNER','FLOW','REGRESS']
  w.tasks=ids.map((id,i)=>i ? {id,kind:'verification',dependsOn:[ids[i-1]]} : {id})
  const auto={...w.criteria[0].checks[0],task:ids.at(-1)}
  w.criteria=ids.map((task,i)=>({id:'AC-'+(i+1),expected:'Observe both paths for '+task,
    checks:['open','close'].map(check=>({type:'manual',task,profile:'local',check,procedure:'Observe '+check}))}))
  w.criteria.at(-1).checks.push(auto)
  const f=setup(t,w)
  f.fix()
  for (let round=1;round<=3;round++) {
    writeFileSync(join(f.root,'src','round.txt'),String(round))
    for (const o of f.view().data.outcomes.filter(o=>o.type==='manual'))
      f.observe({criterion:o.criterion,key:o.key,status:'passed',observed:'Sample observation '+round+' '+o.key})
  }
  writeFileSync(join(f.root,'src','round.txt'),'4')
  await f.check()
  for (const task of ids) f.add({kind:'claim',task,status:'done'})
  f.add({kind:'handoff',parents:[],snapshot:f.view().data.snapshot,completed:'Ran mixed',
    remaining:'Repeat manual checks',obstacles:[],next:'Observe PRESETS'})
  return f
}
