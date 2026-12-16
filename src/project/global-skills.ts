import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { skillHashes, version } from '../core/kit.js'
import { checksum, skills } from './skills.js'

// Read only our published header format. A label alone never establishes a match.
function metadata(bytes:Buffer,skill:string) {
  const text=bytes.toString('utf8').replaceAll('\r\n','\n')
  if (!text.startsWith('---\nname: devskills-'+skill+'\n')) return
  const end=text.indexOf('\n---\n',4)
  if (end<0) return
  const header=text.slice(0,end)
  return /^metadata:\n  version: "([\w.+-]{1,128})"$/m.exec(header)?.[1] ?? null
}

// User installations may be symlinks. Never pass these paths to the project installer.
function inspect(dir:string,skill:keyof typeof skillHashes) {
  const folder=join(dir,'devskills-'+skill)
  const path=join(folder,'SKILL.md')
  try {
    if (!lstatSync(folder,{throwIfNoEntry:false})) return {status:'missing'}
    if (!statSync(folder).isDirectory()) return {status:'invalid'}
    const resolved=realpathSync.native(path)
    const file=statSync(resolved)
    if (!file.isFile()) return {status:'invalid'}
    const bytes=readFileSync(resolved)
    const hash=checksum(bytes)
    const label=metadata(bytes,skill)
    const status=hash===skillHashes[skill] ? 'current' : label===undefined ? 'invalid' :
      label===null ? 'unversioned' : label===version ? 'modified' : 'version_mismatch'
    return {status,hash,version:label,resolved}
  } catch {
    return {status:'unreadable'}
  }
}

export function globalCodex(brief=false) {
  const home=homedir()
  const roots=[...new Set([resolve(process.env.CODEX_HOME || join(home,'.codex'),'skills'),
    join(home,'.agents','skills')])]
  const resources=roots.flatMap((dir,index)=>{
    const rows=skills.map(skill=>{
      const {status,version,hash,resolved}=inspect(dir,skill)
      return {root:index===0?'codex':'agents',skill,status,version:version ?? null,
        ...(!brief ? {path:join(dir,'devskills-'+skill,'SKILL.md'),resolved,hash,desired:skillHashes[skill]} : {})}
    })
    return rows.some(r=>r.status!=='missing') ? rows : []
  })
  const status=!resources.length ? 'not_installed' :
    resources.every(r=>r.status==='current') ? 'current' : 'attention'
  return {status,roots,resources}
}
