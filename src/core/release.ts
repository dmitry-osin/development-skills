import { digest, hashField, identifier, list, object, reason, requireData, unique, type Reason } from './model.js'
import { parseReport, verdict } from './attempt.js'

// Compare one explicitly scoped delivery. This is coverage, never an owner decision.
function key(row:Record<string,unknown>) {
  return [row.work,row.os,row.profile,row.check].map(identifier).join('/')
}

export function combine(input:unknown) {
  const bundle = object(input,['schemaVersion','manifest','reports'],'Поставка')
  const manifest = object(bundle.manifest,['schemaVersion','projectId','build','targets'],'Манифест')
  const projectId = identifier(manifest.projectId)
  const build = hashField(manifest.build)
  const targets = list(manifest.targets,'targets').map(v=>{
    const row = object(v,['work','os','profile','check','cases'],'Область')
    return {key:key(row),cases:unique(list(row.cases,'cases').map(identifier)).sort()}
  })
  unique(targets.map(t=>t.key))
  const issues:Reason[] = []
  const runs = new Map<string,{key:string,hash:string}>()
  const conflicts = new Set<string>()
  const results = new Map<string,{runId:string,status:string,hash:string}>()
  for (const value of list(bundle.reports,'reports',true)) {
    const row = object(value,['schemaVersion','projectId','build','work','os','profile','check','exitCode','report'],'Результат')
    const ref = key(row)
    if (identifier(row.projectId)!==projectId || hashField(row.build)!==build) {
      issues.push(reason('BUILD_MISMATCH',ref,'Другой проект или сборка'))
      continue
    }
    const target = targets.find(t=>t.key===ref)
    if (!target) {
      issues.push(reason('OUT_OF_SCOPE',ref,'Нет в манифесте'))
      continue
    }
    const runId = identifier((row.report as {runId?:unknown}|null)?.runId)
    const report = parseReport(row.report,runId)
    requireData(row.exitCode===null || Number.isSafeInteger(row.exitCode),'Ожидается код выхода')
    const hash = digest([ref,report,row.exitCode])
    const prior = results.get(ref)
    const run = runs.get(runId)
    if (run && run.hash!==hash) {
      conflicts.add(run.key)
      conflicts.add(ref)
    }
    if (prior && prior.hash!==hash) conflicts.add(ref)
    const status = row.exitCode===0 ? verdict(report,target.cases) : 'failed'
    runs.set(runId,{key:ref,hash})
    results.set(ref,{runId,status,hash})
  }
  const rows = targets.map(t=>{
    if (conflicts.has(t.key)) {
      issues.push(reason('REPORT_CONFLICT',t.key,'Разные результаты одной проверки или попытки'))
      return {...t,status:'conflict'}
    }
    const result = results.get(t.key)
    if (result?.status!=='passed') issues.push(reason('RESULT_REQUIRED',t.key,result?.status ?? 'missing'))
    return {...t,...result,status:result?.status ?? 'missing'}
  })
  return {issues,data:{projectId,build,targets:rows,total:rows.length,
    passed:rows.filter(r=>r.status==='passed').length,diagnosticOnly:true}}
}
