import type { overview } from './files.js'
import { version } from '../core/check.js'

// One accumulator per status list. Only successfully read works contribute.
// Never feed this projection back to verification or independent acceptance.
export function projectStats(projectId:string) {
  const works={drafts:0,started:0,withoutHandoff:0,withoutReview:0,handoffConflicts:0}
  const checks={total:0,passed:0,counts:{} as Record<string,number>}
  const records={manual:0,review:0,handoff:0,defect:0}
  const runs={total:0,repeated:0}
  const issuesByCode:Record<string,number>={}

  function add({data,issues}:ReturnType<typeof overview>) {
    works.started++
    if (data.handoff.status==='missing') works.withoutHandoff++
    if (data.handoff.status==='conflict') works.handoffConflicts++
    // reviewSummary also covers related requirements. The journal is local.
    if (!data.reviews.length) works.withoutReview++
    // totals() already projects a single outcome per (work,key). Every readable
    // work has its own full row, so skip copies reached via shared tasks.
    for (const {work,status} of data.outcomes) {
      if (work!==data.id) continue
      checks.total++
      if (status==='passed') checks.passed++
      checks.counts[status]=(checks.counts[status] ?? 0)+1
    }
    for (const code of new Set(issues.map(i=>i.code)))
      issuesByCode[code]=(issuesByCode[code] ?? 0)+1

    // File IDs are unique. Legacy journals can have several files for one defect.
    const defects=new Set<string>()
    for (const {entry} of data.history) {
      const kind=entry.kind
      if (kind==='defect') defects.add(entry.id.toUpperCase())
      else if (kind==='manual' || kind==='review' || kind==='handoff') records[kind]++
    }
    records.defect+=defects.size
    // readHistory has already validated unique local run IDs for this work.
    const seen=new Set<string>()
    for (const a of data.attempts) {
      const group=JSON.stringify([a.profile,a.check,a.command,a.snapshot])
      if (seen.has(group)) runs.repeated++
      seen.add(group)
      runs.total++
    }
  }

  return {add,draft(){works.drafts++},result(complete:boolean) {
    const scope={projectId,version,complete}
    if (!complete && !works.started && !works.drafts) return scope
    return {...scope,works,checks,records,runs,issuesByCode}
  }}
}
