import { skillState } from './skills.js'
import { accessSync, constants, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Failure, requireData } from '../core/model.js'
import { version } from '../core/check.js'
import { location, plainPath, config, protectedDirectories, type Location } from './files.js'
import { executable, gitState } from './git.js'

export function discover(root?: string, state?: string, diagnostic=false) {
  if (root !== undefined) return {loc:location(root,state),via:'explicit'}
  let dir = realpathSync.native(process.cwd())
  while (true) {
    const local = join(dir,'.devskills')
    const entry = lstatSync(local,{throwIfNoEntry:false})
    if (entry?.isSymbolicLink() || (entry?.isDirectory() &&
        lstatSync(join(local,'project.json'),{throwIfNoEntry:false})))
      return {loc:location(dir,state),via:'config'}
    if (lstatSync(join(dir,'.git'),{throwIfNoEntry:false}))
      return {loc:location(dir,state),via:'git'}
    const parent = dirname(dir)
    if (dir === parent) break
    dir = parent
  }
  if (!diagnostic) throw new Failure(2,'ROOT_REQUIRED','Укажите --root для этой папки')
  return {loc:location(process.cwd(),state),via:'cwd'}
}

export function writable(path:string) {
  try {
    if (process.permission && !process.permission.has('fs.write',path)) return false
    while (!lstatSync(path,{throwIfNoEntry:false})) {
      if (path===dirname(path)) return false
      path = dirname(path)
    }
    accessSync(path,constants.W_OK)
    return true
  } catch { return false }
}

// Advisory only. Never traverse candidate directories or follow a link.
export function directoryAdvice(loc:Location,settings?:ReturnType<typeof config>) {
  const excludeDirs=settings?.excludeDirs ?? []
  const notice='Файлы новых каталогов тоже попадут в снимок, если путь не исключён. .gitignore не меняет excludeDirs.'+
    ' Смена excludeDirs блокирует проверку работ с прежними исключениями. История доступна через status ID.'
  const messages={
    included:'Изменения делают проверки неактуальными. До старта проверьте, можно ли исключить каталог без потери входов.',
    protected:'Путь нужен работе или профилю. Не исключайте его.',
    unknown:'Не удалось проверить все входы. Не меняйте исключения до сверки.',
    excluded:'Каталог исключён из снимка.',
    conflict:'Исключение пересекается с известным входом. Проверьте конфигурацию и базы.'
  }
  const names=new Set(readdirSync(loc.root))
  const found=['.idea','.godot','build'].filter(dir=>names.has(dir) &&
    lstatSync(join(loc.root,dir),{throwIfNoEntry:false})?.isDirectory())
  let protectedDirs:Set<string>|undefined
  try {
    protectedDirs=settings && found.length ? protectedDirectories(loc,settings,found) : new Set()
  } catch {
    // A broken draft must not stop doctor or produce an unsafe recommendation.
  }
  const directories=found.map(path=>{
    const excluded=excludeDirs.includes(path)
    const status=!protectedDirs?'unknown':protectedDirs.has(path)?(excluded?'conflict':'protected'):
      excluded?'excluded':'included'
    return {path,status,message:messages[status]}
  })
  return {excludeDirs,directories,notice}
}

export function doctor(loc:Location,via:string,brief=false,state=gitState(loc),includeAdvice=true) {
  const file = join(loc.state,'project.json')
  plainPath(file)
  const known = !!lstatSync(file,{throwIfNoEntry:false})
  const settings = known ? config(loc) : undefined
  const projectId = settings?.projectId
  const stateEntry = lstatSync(loc.state,{throwIfNoEntry:false})
  const stateWritable = writable(loc.state)
  const rootWritable = writable(loc.root)
  const occupied = !known && !!stateEntry && (!stateEntry.isDirectory() || !!readdirSync(loc.state).length)
  const git = brief && state?.available ? {available:true as const,branch:state.branch,head:state.head,
    counts:{staged:state.staged.length,unstaged:state.unstaged.length,untracked:state.untracked.length,
      conflicts:state.conflicts.length,lineEndings:state.lineEndings.length}} : state
  const kit=skillState(loc,projectId)
  const tools = Object.fromEntries(['git','codex','claude','backlog'].map(tool =>
    [tool,!!executable(tool,loc.root)]))
  // Keep the original JSON keys for existing consumers.
  tools.codexCli=tools.codex
  tools.claudeCli=tools.claude
  return {...loc,via,version,projectId,excludeDirs:settings?.excludeDirs,initialized:known,tools,git:git ?? null,
    occupied,rootWritable,stateWritable,directoryAdvice:includeAdvice?directoryAdvice(loc,settings):undefined,
    skills:brief ? {...kit,resources:kit.resources.map(({agent,skill,status,version})=>({agent,skill,status,version}))} : kit,
    capabilities:{explicitRootRequired:via==='cwd',read:known,record:known && stateWritable,
      skills:!occupied && !loc.external && rootWritable && stateWritable && writable(join(loc.root,'.agents')) && writable(join(loc.root,'.claude')),
      run:known && (loc.external || rootWritable) && stateWritable && (!process.permission || process.permission.has('child'))}}
}

export function ensureWritableRun(loc: Location) {
  if ((!loc.external && !writable(loc.root)) || !writable(loc.state))
    throw new Failure(3,'READ_ONLY','Для запуска проверки нужна отдельная доступная для записи копия')
  requireData(!process.permission || process.permission.has('child'),'Запуск процессов недоступен')
}
