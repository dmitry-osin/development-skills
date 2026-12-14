import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest, Failure, hashField, list, object, requireData, unique } from '../core/model.js'
import { version } from '../core/check.js'
import { init, plainPath, readJson, type Location } from './files.js'

const clients = ['codex','claude'] as const
type Agent = typeof clients[number]
type Entry = {agent:Agent,hash:string|null,previous?:string|null}
const source = fileURLToPath(new URL('../../skills/devskills-work/SKILL.md',import.meta.url))

function agent(value:unknown):Agent {
  requireData(value==='codex' || value==='claude','Допустимы codex и claude')
  return value
}

function pathFor(loc:Location, name:Agent) {
  return join(loc.root,name==='codex'?'.agents':'.claude','skills','devskills-work','SKILL.md')
}

function checksum(bytes:Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

// Check each segment even on a case-insensitive filesystem.
function current(root:string,path:string) {
  let dir = root
  for (const part of relative(root,path).split(sep)) {
    if (!existsSync(dir)) return null
    requireData(lstatSync(dir).isDirectory(),'Ожидался каталог ' + dir)
    const collision = readdirSync(dir).find(n => n !== part && n.toLowerCase() === part.toLowerCase())
    if (collision) throw new Failure(3,'CASE_CONFLICT','Конфликт регистра ' + join(dir,collision))
    dir = join(dir,part)
    plainPath(dir)
  }
  if (!existsSync(path)) return null
  requireData(lstatSync(path).isFile(),'Ожидался файл ' + path)
  return checksum(readFileSync(path))
}

function inventory(file:string,projectId?:string):Entry[] {
  const data = object(readJson(file),['schemaVersion','projectId','files'],'Установка')
  requireData(projectId && data.projectId===projectId,'Чужой комплект')
  const rows = list(data.files,'files',true).map(value => {
    const row = object(value,['agent','hash'],'Ресурс',['previous'])
    requireData(row.hash !== null || 'previous' in row,'Нет хеша ресурса')
    return {agent:agent(row.agent),hash:row.hash===null?null:hashField(row.hash),
      ...('previous' in row ? {previous:row.previous===null?null:hashField(row.previous)} : {})}
  })
  unique(rows.map(r=>r.agent))
  return rows
}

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

export function install(loc:Location,remove:boolean,selection?:string,apply?:string) {
  const selected = selection===undefined ? (remove ? [...clients] : []) : unique(selection.split(',')).map(agent)
  requireData(!loc.external || !selected.length,'Установка навыков требует внутреннего состояния')
  const stateRoot = loc.external ? dirname(loc.state) : loc.root
  const configHash = current(stateRoot,join(loc.state,'project.json'))
  const basic = init(loc)
  if (remove) requireData(configHash,'Проект ещё не подключён')
  const manifest = join(loc.state,'install.json')
  let previous = current(stateRoot,manifest)
  const rows = previous ? inventory(manifest,basic.projectId) : []
  const bytes = !remove && selected.length ? readFileSync(source) : Buffer.alloc(0)
  const desired = remove ? null : checksum(bytes)
  const changes = [...basic.changes]
  const conflicts:string[] = []
  const observed = []
  const operations = []
  for (const name of selected.sort()) {
    const row = rows.find(r=>r.agent===name)
    if (remove && !row) continue
    const path = pathFor(loc,name)
    const hash = current(loc.root,path)
    observed.push({path,hash})
    if (hash !== null && (!row || (row.hash!==hash && row.previous!==hash))) {
      conflicts.push(path)
      continue
    }
    if (row && hash===desired && row.hash===desired && !('previous' in row)) continue
    if (hash!==desired) changes.push(path)
    operations.push({name,path,hash})
  }
  if (operations.length) changes.push(manifest)
  const planId = digest([version,loc,remove,selected,configHash,previous,observed,desired])
  const plan = {...loc,projectId:basic.projectId,changes,conflicts,agents:selected}
  if (conflicts.length) return {...plan,changes:[]}
  if (apply===undefined) return changes.length ? {...plan,planId} : plan
  requireData(apply===planId,'Устаревший план подключения')
  const projectId = basic.projectId ?? init(loc,basic.planId).projectId
  function save() {
    const content = Buffer.from(JSON.stringify({schemaVersion:1,projectId,files:rows},null,2)+'\n')
    replace(stateRoot,manifest,previous,content)
    previous = checksum(content)
  }
  for (const {name,path,hash} of operations) {
    // Persist both possible hashes first. An interrupted write can be
    // resumed only from a new preview of one of those two states.
    const index = rows.findIndex(r=>r.agent===name)
    if (index!==-1) rows.splice(index,1)
    rows.push({agent:name,hash:desired,previous:hash})
    save()
    if (hash!==desired) {
      if (remove) {
        if (current(loc.root,path)!==hash) throw new Failure(3,'INSTALL_CONFLICT','Файл изменён ' + path)
        unlinkSync(path)
      } else replace(loc.root,path,hash,bytes)
    }
    rows.pop()
    if (desired) rows.push({agent:name,hash:desired})
    save()
  }
  return {...plan,projectId}
}
