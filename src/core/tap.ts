import { parseReport } from './attempt.js'
import { requireData } from './model.js'

// Flat, numbered TAP 13. The producer echoes the nonce inside a TAP comment.
export function parseTap(text:string,runId:string) {
  const lines = text.split(/\r?\n/).map(s=>s.trimEnd()).filter(Boolean)
  requireData(lines.shift()==='TAP version 13' && lines.shift()==='# runId '+runId,
    'Ожидался TAP 13 с идентификатором этой попытки')
  const cases = []
  let count:number|undefined
  for (const line of lines) {
    if (/^#(?!\s*(?:runId|Subtest))/i.test(line)) continue
    const plan = /^1\.\.([1-9]\d*)$/.exec(line)
    if (plan) {
      requireData(count===undefined && (!cases.length || cases.length===Number(plan[1])),'Некорректный план TAP')
      count = Number(plan[1])
      continue
    }
    const point = /^(not ok|ok) ([1-9]\d*) - ([\w-]+)(?: +# *(SKIP|TODO)(?: +.*)?)?$/i.exec(line)
    requireData(point && Number(point[2])===cases.length+1,'Неизвестный или пропущенный случай TAP')
    cases.push({id:point[3],status:point[4]?'skipped':point[1]==='ok'?'passed':'failed',observed:line})
  }
  requireData(count===cases.length,'Не совпадает число случаев TAP')
  return parseReport({schemaVersion:1,runId,cases},runId)
}
