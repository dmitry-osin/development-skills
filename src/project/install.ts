import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { digest, Failure, requireData, unique } from '../core/model.js'
import { version } from '../core/check.js'
import { init, plainPath, type Location } from './files.js'
import { clients, skills, source, agent, pathFor, checksum, current, inventory, resourceStatus } from './skills.js'

function replace(root:string,path:string,before:string|null,bytes:Buffer) {
  plainPath(path)
  mkdirSync(dirname(path),{recursive:true})
  const tmp = path+'.'+randomUUID()+'.tmp'
  writeFileSync(tmp,bytes,{flag:'wx'})
  try {
    if (current(root,path)!==before) throw new Failure(3,'INSTALL_CONFLICT','Путь изменён ' + path)
    renameSync(tmp,path)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}

export function install(loc:Location,action:'init'|'update'|'uninstall',selection?:string,apply?:string) {
  const remove=action==='uninstall'
  requireData(!loc.external || (action==='init' && selection===undefined),'Установка навыков требует внутреннего состояния')
  const stateRoot = loc.external ? dirname(loc.state) : loc.root
  const configHash = current(stateRoot,join(loc.state,'project.json'))
  const basic = init(loc)
  if (remove) requireData(configHash,'Проект ещё не подключён')
  const manifest = join(loc.state,'install.json')
  let previous = current(stateRoot,manifest)
  const rows = previous ? inventory(manifest,basic.projectId) : []
  const installed = [...new Set(rows.map(r=>r.agent))]
  const selected = selection!==undefined ? unique(selection.split(',')).map(agent) :
    remove ? [...clients] : action==='update' ? installed : []
  if (action==='update') requireData(selected.length && selected.every(a=>installed.includes(a)),
    'Для нового клиента сначала выполните init --agents')
  const changes = [...basic.changes]
  const conflicts:string[] = []
  const observed = []
  const operations = []
  for (const name of selected.sort()) for (const item of skills) {
    const row = rows.find(r=>r.agent===name && r.skill===item)
    if (remove && !row) continue
    const bytes = remove ? Buffer.alloc(0) : source(item)
    const desired = remove ? null : checksum(bytes)
    const path = pathFor(loc,name,item)
    const hash = current(loc.root,path)
    const status=resourceStatus(row,path,hash,desired)
    observed.push({path,hash,desired,status})
    if (status==='unmanaged' || status==='modified') {
      conflicts.push(path)
      continue
    }
    if (row && hash===desired && row.hash===desired && row.version===version && !('previous' in row)) continue
    if (hash!==desired) changes.push(path)
    operations.push({name,item,path,hash,bytes,desired})
  }
  if (operations.length) changes.push(manifest)
  const planId = digest([version,loc,action,selected,configHash,previous,observed])
  const plan = {...loc,projectId:basic.projectId,changes,conflicts,agents:selected,version,resources:observed}
  if (conflicts.length) return {...plan,changes:[]}
  if (apply===undefined) return changes.length ? {...plan,planId} : plan
  requireData(apply===planId,'Устаревший план подключения')
  const projectId = basic.projectId ?? init(loc,basic.planId).projectId
  function save() {
    const content = Buffer.from(JSON.stringify({schemaVersion:1,projectId,files:rows},null,2)+'\n')
    replace(stateRoot,manifest,previous,content)
    previous = checksum(content)
  }
  for (const {name,item,path,hash,bytes,desired} of operations) {
    // Persist both possible hashes first. An interrupted write can be
    // resumed only from a new preview of one of those two states.
    const index = rows.findIndex(r=>r.agent===name && r.skill===item)
    if (index!==-1) rows.splice(index,1)
    rows.push({agent:name,skill:item,version,hash:desired,previous:hash})
    save()
    if (hash!==desired) {
      if (remove) {
        if (current(loc.root,path)!==hash) throw new Failure(3,'INSTALL_CONFLICT','Файл изменён ' + path)
        unlinkSync(path)
      } else replace(loc.root,path,hash,bytes)
    }
    rows.pop()
    if (desired) rows.push({agent:name,skill:item,version,hash:desired})
    save()
  }
  return {...plan,projectId}
}
