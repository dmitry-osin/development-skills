import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Failure, hashField, nonempty, list, object, requireData, unique } from '../core/model.js'
import { version } from '../core/check.js'
import type { Location } from './files.js'
import { plainPath, readJson } from './json.js'

export const clients = ['codex','claude'] as const
type Agent = typeof clients[number]
export const skills = ['work','spec','plan','review','audit'] as const
type Skill = typeof skills[number]
type Entry = {agent:Agent,skill:Skill,hash:string|null,previous?:string|null,version?:string}

function skill(value:unknown): Skill {
  const match = skills.find(name=>name===value)
  requireData(match,'Неизвестный навык')
  return match
}

export function source(name:Skill) {
  const file = fileURLToPath(new URL('../../skills/devskills-'+name+'/SKILL.md',import.meta.url))
  const bytes = readFileSync(file)
  requireData(bytes.toString('utf8').replaceAll('\r\n','\n').startsWith('---\nname: devskills-'+name+'\n'),
    'Некорректный навык ' + name)
  return bytes
}

export function agent(value:unknown):Agent {
  requireData(value==='codex' || value==='claude','Допустимы codex и claude')
  return value
}

export function pathFor(loc:Location, name:Agent,skill:Skill) {
  return join(loc.root,name==='codex'?'.agents':'.claude','skills','devskills-'+skill,'SKILL.md')
}

export function checksum(bytes:Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

// Check each segment even on a case-insensitive filesystem.
export function current(root:string,path:string) {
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

export function inventory(file:string,projectId?:string):Entry[] {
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

export function resourceStatus(row:Entry|undefined,file:string,hash:string|null,desired:string|null) {
  if (hash!==null && !row) return 'unmanaged'
  if (hash!==null && row) {
    if (hash!==row.hash && hash!==row.previous) {
      // Only offer explicit repair when undoing Git's CRLF conversion restores
      // the exact registered bytes. Never accept the converted copy as current.
      if (desired && (row.hash===desired || row.version!==version)) {
        const bytes=readFileSync(file)
        if (checksum(bytes)===hash && checksum(Buffer.from(bytes.toString('latin1').replaceAll('\r\n','\n'),'latin1'))===row.hash)
          return 'line_endings'
      }
      return 'modified'
    }
    if (desired && row.version===version && !('previous' in row) && hash!==desired) return 'modified'
  }
  if (row && 'previous' in row) return 'interrupted'
  if (hash===null) return 'missing'
  return hash!==desired ? 'outdated' : 'current'
}

export function skillState(loc:Location,projectId?:string) {
  const file=join(loc.state,'install.json')
  const rows=!loc.external && current(loc.root,file) ? inventory(file,projectId) : []
  // A deleted registration does not turn an installed copy into a trusted one.
  const agents=clients.filter(name=>!loc.external && (rows.some(r=>r.agent===name) ||
    skills.some(item=>existsSync(pathFor(loc,name,item))))).sort()
  const resources=agents.flatMap(name=>skills.map(item=>{
    const row=rows.find(r=>r.agent===name && r.skill===item)
    const file=pathFor(loc,name,item)
    const path=relative(loc.root,file).split(sep).join('/')
    const hash=current(loc.root,file)
    const desired=checksum(source(item))
    const status=resourceStatus(row,file,hash,desired)
    return {agent:name,skill:item,path,status,version:row?.version,hash,desired}
  }))
  const status=!resources.length ? 'not_installed' :
    resources.some(r=>r.status==='modified' || r.status==='unmanaged') ? 'conflict' :
    resources.some(r=>r.status!=='current' || r.version!==version) ? 'update_available' : 'current'
  return {status,agents,resources}
}
