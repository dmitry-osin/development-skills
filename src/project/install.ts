import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest, Failure, hashField, nonempty, list, object, requireData, unique } from '../core/model.js'
import { version } from '../core/check.js'
import { init, plainPath, readJson, type Location } from './files.js'

const clients = ['codex','claude'] as const
type Agent = typeof clients[number]
const skills = ['work','spec','plan','review','audit'] as const
type Skill = typeof skills[number]
type Entry = {agent:Agent,skill:Skill,hash:string|null,previous?:string|null,version?:string}

function skill(value:unknown): Skill {
  const match = skills.find(name=>name===value)
  requireData(match,'Неизвестный навык')
  return match
}

function source(name:Skill) {
  const file = fileURLToPath(new URL('../../skills/devskills-'+name+'/SKILL.md',import.meta.url))
  const bytes = readFileSync(file)
  requireData(bytes.toString('utf8').replaceAll('\r\n','\n').startsWith('---\nname: devskills-'+name+'\n'),
    'Некорректный навык ' + name)
  return bytes
}

function agent(value:unknown):Agent {
  requireData(value==='codex' || value==='claude','Допустимы codex и claude')
  return value
}

function pathFor(loc:Location, name:Agent,skill:Skill) {
  return join(loc.root,name==='codex'?'.agents':'.claude','skills','devskills-'+skill,'SKILL.md')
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
    const row = object(value,['agent','hash'],'Ресурс',['previous','skill','version'])
    requireData(row.hash !== null || 'previous' in row,'Нет хеша ресурса')
    // The first kit only contained devskills-work.
    return {agent:agent(row.agent),skill:skill(row.skill===undefined?'work':row.skill),
      hash:row.hash===null?null:hashField(row.hash),
      ...(row.version!==undefined ? {version:nonempty(row.version,'version')} : {}),
      ...('previous' in row ? {previous:row.previous===null?null:hashField(row.previous)} : {})}
  })
  unique(rows.map(r=>r.agent+'/'+r.skill))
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
    observed.push({path,hash,desired})
    if (hash !== null && (!row || (row.hash!==hash && row.previous!==hash))) {
      conflicts.push(path)
      continue
    }
    if (row && hash===desired && row.hash===desired && row.version===version && !('previous' in row)) continue
    if (hash!==desired) changes.push(path)
    operations.push({name,item,path,hash,bytes,desired})
  }
  if (operations.length) changes.push(manifest)
  const planId = digest([version,loc,remove,selected,configHash,previous,observed])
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
