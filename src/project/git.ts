import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'
import { digest, parseGit, type GitState } from '../core/model.js'
import type { Location } from './files.js'

// Look for installed executables only. Never resolve a tool from the project
// directory, a relative PATH entry or a shell.
export function executable(name:string, root:string) {
  const names = process.platform === 'win32' ? [name+'.exe', name+'.cmd'] : [name]
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue
    for (const file of names) {
      try {
        const path = realpathSync.native(join(dir,file))
        const part = relative(root,path)
        if ((isAbsolute(part) || part.startsWith('..'+sep)) && lstatSync(path).isFile()) return path
      } catch { /* not installed here */ }
    }
  }
}

function blob(bytes:Buffer, hash:string) {
  return createHash(hash.length === 64 ? 'sha256' : 'sha1')
    .update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
}

// Compare bytes directly. Git status/diff may run user-defined clean filters
// or update the index. A checkout with CRLF conversion can differ in bytes.
export function gitState(loc:Location): GitState | undefined {
  const marker = lstatSync(join(loc.root,'.git'),{throwIfNoEntry:false})
  if (!marker) return
  const unavailable: GitState = {available:false}
  const git = executable('git',loc.root)
  if (marker.isSymbolicLink() || !git || (process.permission && !process.permission.has('child'))) return unavailable
  function read(args:string[],optional=false) {
    const result = spawnSync(git!,['--no-optional-locks','--no-pager','-c','core.fsmonitor=false',
      '-c','core.untrackedCache=false',...args],{cwd:loc.root,encoding:'utf8',timeout:10000,
      maxBuffer:32*1024*1024,windowsHide:true,env:{SystemRoot:process.env.SystemRoot,
        HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1'}})
    if (result.status === 0) return result.stdout
    if (optional && result.status === 1) return ''
    throw new Error('Git unavailable')
  }
  const include = (p:string) => p && (loc.external || !p.startsWith('.devskills/'))
  try {
    const head = read(['rev-parse','--verify','--quiet','HEAD'],true).trim() || null
    const branch = read(['symbolic-ref','-q','--short','HEAD'],true).trim() || null
    if (!head && !branch) return unavailable
    const index = new Map<string,string>()
    const tree = new Map<string,string>()
    const unstaged = new Set<string>()
    const conflicts = new Set<string>()
    const lineEndings:string[] = []
    if (head) for (const row of read(['ls-tree','-r','-z',head]).split('\0')) {
      const path = row.slice(row.indexOf('\t')+1)
      if (!include(path)) continue
      const [mode,,oid] = row.split('\t',1)[0].split(' ')
      tree.set(path,mode+' '+oid)
    }
    for (const row of read(['ls-files','--stage','-z']).split('\0')) {
      const path = row.slice(row.indexOf('\t')+1)
      if (!include(path)) continue
      const [mode,oid,stage] = row.split('\t',1)[0].split(' ')
      if (stage !== '0') conflicts.add(path)
      index.set(path,mode+' '+oid)
      const file = join(loc.root,path)
      let current = loc.root
      for (const part of path.split('/')) {
        current = join(current,part)
        if (lstatSync(current,{throwIfNoEntry:false})?.isSymbolicLink()) return unavailable
      }
      if (!lstatSync(file,{throwIfNoEntry:false})?.isFile()) {
        unstaged.add(path)
        continue
      }
      const bytes = readFileSync(file)
      if (blob(bytes,oid) === oid) continue
      if (!bytes.includes(0) && bytes.includes('\r\n') &&
          blob(Buffer.from(bytes.toString('latin1').replaceAll('\r\n','\n'),'latin1'),oid) === oid)
        lineEndings.push(path)
      else unstaged.add(path)
    }
    const staged = [...new Set([...tree.keys(),...index.keys()])].filter(p=>tree.get(p)!==index.get(p)).sort()
    const untracked = read(['ls-files','--others','--exclude-standard','-z']).split('\0').filter(include).map(p=>p.replace(/\/$/,'')).sort()
    return parseGit({available:true,head,branch,index:digest([...index]),staged,unstaged:[...unstaged].sort(),
      untracked,conflicts:[...conflicts].sort(),lineEndings})
  } catch { return unavailable }
}
