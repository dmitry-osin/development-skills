import { lstatSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { Failure, requireData } from '../core/model.js'

// Reject links, including junctions and dangling links, before touching managed paths.
export function plainPath(path: string,hint='') {
  let current = resolve(path)
  while (true) {
    const stat = lstatSync(current, {throwIfNoEntry: false})
    requireData(!stat?.isSymbolicLink(), 'Ссылка в пути: ' + current + hint)
    const parent = dirname(current)
    if (parent === current) return
    current = parent
  }
}

// JSON.parse keeps the last value for duplicate keys. Reject ambiguous records,
// including escaped spellings of a key, before using that parsed value.
function rejectDuplicateKeys(text: string) {
  const stack: Set<string>[] = []
  for (const token of text.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/g)) {
    const part = token[0]
    if (part === '{') stack.push(new Set())
    else if (part === '}') stack.pop()
    else if (part.endsWith(':')) {
      const key = JSON.parse(part.slice(0,-1))
      const keys = stack.at(-1)!
      requireData(!keys.has(key),'Повтор ключа JSON')
      keys.add(key)
    }
  }
}

export function readJson(path: string | 0): unknown {
  if (path !== 0) {
    plainPath(path)
    requireData(lstatSync(path).isFile(), 'Ожидался файл: ' + path)
  }
  const bytes = readFileSync(path)
  try {
    const text = new TextDecoder('utf-8', {fatal:true}).decode(bytes)
    const result = JSON.parse(text)
    rejectDuplicateKeys(text)
    return result
  } catch {
    throw new Failure(2, 'INVALID_JSON', 'Некорректный JSON UTF-8: ' + (path || 'stdin'),path || undefined)
  }
}
