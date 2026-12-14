import { nonempty, requireData } from './model.js'

// Deliberately narrow Markdown readers. Keep the scenarios under each requirement.
export function requirements(text:string,format:string) {
  requireData(format==='speckit' || format==='openspec','Ожидается speckit или openspec')
  const result = new Map<string,string>()
  let key:string|undefined, body:string[] = [], fence = '', removed = false
  function flush() {
    if (key) {
      requireData(!result.has(key),'Повтор требования '+key)
      result.set(key,nonempty(body.join('\n').trim(),'Текст '+key))
    }
    key = undefined
    body = []
  }
  for (const line of text.split(/\r?\n/)) {
    if (fence) {
      if (key) body.push(line)
      if (line.trim().startsWith(fence) && !line.trim().split(fence[0]).join('')) fence = ''
      continue
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (opening) {
      fence = opening[1]
      if (key) body.push(line)
      continue
    }
    if (format==='speckit') {
      const match = /^ {0,3}[-*]\s+\*\*(FR-\d+)\*\*:\s*(.*)$/.exec(line)
      if (match || /^(?:#{1,6}\s|[-*]\s)/.test(line)) flush()
      if (match) { key = match[1]; body.push(match[2]); continue }
    } else {
      if (/^#{1,3}\s/.test(line)) flush()
      if (/^##\s/.test(line)) removed = /^##\s+(REMOVED|RENAMED)\s+Requirements/i.test(line)
      const match = /^###\s+Requirement:\s+(.+)$/.exec(line)
      if (match && !removed) { key = match[1].trim(); continue }
    }
    if (key) body.push(line)
  }
  requireData(!fence,'Незакрытый блок Markdown')
  flush()
  return result
}
