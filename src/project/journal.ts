import {digest, Failure, reason, type Entry, type Reason} from '../core/model.js'

type Named = Extract<Entry, {kind:'debt'|'defect'}>
type Item = {recordId:string, fingerprint:string}

// A slot is local to one project's work. Its filename must not depend on the
// payload: concurrent writers of conflicting values must contend for one path.
export function slot(entry:Named) {
  return digest([entry.kind,entry.id.toUpperCase()])
}

function fingerprint(entry:Named,author:string) {
  return digest([author,{...entry,id:entry.id.toUpperCase()}])
}

// Older releases used UUIDs. Keep every physical row in history, but project
// just one logical item into totals. A divergent group cannot be accepted.
export class JournalIndex {
  private items = new Map<string,Item>()
  readonly conflicts:Reason[] = []

  include(entry:Entry, author:string, recordId:string) {
    if (entry.kind!=='defect' && entry.kind!=='debt') return true
    const key=slot(entry)
    const prior=this.items.get(key)
    const hash=fingerprint(entry,author)
    if (!prior) {
      this.items.set(key,{recordId,fingerprint:hash})
      return true
    }
    if (prior.fingerprint!==hash)
      this.conflicts.push(reason('RECORD_CONFLICT',entry.id,
        'Разные записи '+entry.kind+' в истории: '+prior.recordId+' и '+recordId))
    return false
  }

  previous(entry:Named,author:string) {
    const prior=this.items.get(slot(entry))
    if (prior && prior.fingerprint!==fingerprint(entry,author))
      throw new Failure(3,'RECORD_CONFLICT','Отличаются данные или автор '+entry.kind+' '+entry.id+' ('+prior.recordId+')')
    return prior?.recordId
  }

  requireConsistent() {
    if (this.conflicts.length) throw new Failure(3,'RECORD_CONFLICT',this.conflicts[0].message)
  }
}
