import { parseTap } from '../core/tap.js'
import { lstatSync, readFileSync } from 'node:fs'
import { ensureWritableRun } from './discover.js'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { compatible, type Programs } from '../core/check.js'
import { expected, parseAttempt, parseReport, verdict, type Status } from '../core/attempt.js'
import { digest, Failure, identifier, nonempty, requireData, type Manifest } from '../core/model.js'
import { create, inspect, manifest, plainPath, readHistory, readJson, sequence, type Location } from './files.js'

type Result = {status:Status,detail:string,exitCode:number|null,report?:ReturnType<typeof parseReport>}
type Options = {profile?:string,check?:string,apply?:string,analysis?:string,repeat?:boolean,task?:string}

async function execute(root:string, cmd:Programs[string], ids:string[], runId:string): Promise<Result> {
  const dir = mkdtempSync(join(tmpdir(),'devskills-'))
  const file = join(dir,'report.json')
  try {
    const cwd = join(root,cmd.cwd)
    const program = cmd.program === 'node' ? process.execPath : resolve(cwd,cmd.program)
    const args = cmd.args.map(a => a === '{report}' ? file : a === '{runId}' ? runId : a)
    const result = await new Promise<Result>(done => {
      const child = spawn(program,args,{cwd,shell:false,windowsHide:true,stdio:'ignore',
        env:{SystemRoot:process.env.SystemRoot,TEMP:dir,TMP:dir,TMPDIR:dir}})
      let stopped: Status | undefined
      const stop = (why:Status) => { stopped ??= why; child.kill('SIGKILL') }
      const cancel = () => stop('cancelled')
      process.once('SIGINT',cancel)
      process.once('SIGTERM',cancel)
      const timer = setTimeout(() => stop('timeout'),cmd.timeoutSeconds * 1000)
      let error: string | undefined
      child.once('error',e => {error = (e as NodeJS.ErrnoException).code ?? 'spawn'})
      child.once('close',(exitCode,signal) => {
        clearTimeout(timer)
        process.off('SIGINT',cancel)
        process.off('SIGTERM',cancel)
        const status = stopped ?? (error ? 'error' : signal || exitCode === null ||
          (process.platform === 'win32' && (exitCode < 0 || exitCode >= 0x80000000)) ? 'crashed' :
          exitCode === 0 ? 'passed' : 'failed')
        done({status,detail:stopped ?? error ?? signal ?? 'exit ' + exitCode,exitCode})
      })
    })
    if (!ids.length || !['passed','failed'].includes(result.status)) return result
    try {
      plainPath(file)
      requireData(lstatSync(file).isFile(),'Ожидался файл отчёта')
      const report = cmd.format==='tap13' ?
        parseTap(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file)),runId) :
        parseReport(readJson(file),runId)
      const status = result.status === 'failed' ? 'failed' : verdict(report,ids)
      return {...result,report,status,detail:status === 'error' ? 'Нет обязательного случая' :
        status + ' / ' + result.detail}
    } catch (e) {
      return {...result,status:result.status === 'failed' ? 'failed' : 'error',
        detail:e instanceof Failure ? e.message : 'Нет доступного отчёта'}
    }
  } finally {
    // Remove only the output we requested. Never traverse files left by the child.
    try { unlinkSync(file) } catch { /* missing report */ }
    try { rmdirSync(dir) } catch { /* other outputs */ }
  }
}

// Keep the process outcome even if an input can no longer be read or validated.
function checkInputs(result:Result, changed:()=>boolean):Result {
  try {
    return changed() ? {...result,status:'error',detail:'CHANGED_DURING_RUN'} : result
  } catch (error) {
    const detail=error instanceof Failure ? error.message : 'Не удалось сверить входы после запуска'
    return {...result,status:'error',detail}
  }
}

// External or parallel runs use a fresh copy of the exact selected inputs.
async function executeCopy(loc:Location,files:Manifest,excludeDirs:string[],cmd:Programs[string],ids:string[],runId:string) {
  const parent = realpathSync.native(loc.external ? loc.state : tmpdir())
  const root = mkdtempSync(join(parent,'run-copy-'))
  const copy = {...loc,root}
  try {
    for (const [path] of files) {
      const file = join(loc.root,path)
      plainPath(file)
      const out = join(root,path)
      mkdirSync(dirname(out),{recursive:true})
      copyFileSync(file,out,constants.COPYFILE_EXCL)
    }
    const expected = digest(files)
    const matches = () => digest(manifest(copy,excludeDirs))===expected
    requireData(matches(),'Не удалось подготовить копию')
    const result = checkInputs(await execute(root,cmd,ids,runId),()=>!matches())
    if (excludeDirs.length && result.status==='failed' && !result.report)
      return {...result,detail:result.detail+' — Проверьте зависимости в копии. Исключённые каталоги не копируются.'}
    return result
  } finally {
    plainPath(root)
    requireData(dirname(root)===parent && realpathSync.native(root)===root,'Неожиданный путь копии')
    rmSync(root,{recursive:true})
  }
}

export async function runCheck(loc: Location,id:string,options:Options) {
  const profile = identifier(options.profile)
  const check = identifier(options.check)
  const {plan,data,issues,runFiles,files,journal,base} = inspect(loc,id,options.task)
  const excludeDirs=base.excludeDirs ?? []
  journal.requireConsistent()
  if (issues.some(i=>i.code==='HANDOFF_CONFLICT'))
    throw new Failure(3,'HANDOFF_CONFLICT','Сначала сверьте продолжения')
  requireData(!issues.some(i => ['SCOPE_CHANGED','SOURCE_CHANGED','SKILL_MISMATCH'].includes(i.code)),'Изменены условия проверки')
  const ids = expected(plan,profile,check)
  requireData(data.outcomes.some(o => o.profile === profile && o.check === check),'Проверка вне задачи')
  const cmd = data.programs[profile + '/' + check]
  const mode = options.repeat ? 'repeat' : 'local'
  const dir = join(loc.state,options.repeat ? 'repeats' : 'runs',id)
  const prior = options.repeat ? readHistory(dir,plan,true) : data.attempts
  const analysis = options.analysis === undefined ? undefined : nonempty(options.analysis,'analysis')
  const isolated=loc.external || !!data.parallel
  if (options.repeat && data.parallel?.foreign.length)
    throw new Failure(1,'PARALLEL_DELIVERY','Повтор требует копии без изменений соседних работ')
  const preview = {mode,work:id,scope:data.scope,profile,check,root:loc.root,state:loc.state,excludeDirs,
    executionRoot:isolated ? join(loc.external ? loc.state : tmpdir(),'run-copy-*') : loc.root,parallel:data.parallel?.id,
    executable:cmd.program === 'node' ? process.execPath : resolve(loc.root,cmd.cwd,cmd.program),
    command:cmd,cases:ids,snapshot:data.snapshot,environment:data.environment,review:data.review,
    history:digest(prior),analysis}
  const planId = digest(preview)
  if (options.apply === undefined) return {...preview,planId}
  requireData(planId === options.apply,'Устаревший план запуска')
  ensureWritableRun(loc)
  const runId = randomUUID()
  const lock = join(dir,'.running')
  create(lock,{runId,planId})
  const time = new Date().toISOString()
  const current = () => inspect(loc,id,options.task,!options.repeat)
  const changed = () => {
    const {data:now,issues}=current()
    return issues.some(i=>i.code==='SKILL_MISMATCH' || i.code==='RECORD_CONFLICT') ||
      now.review!==data.review || !!(options.repeat && now.parallel?.foreign.length)
  }
  try {
    if (changed() || digest(readHistory(dir,plan,!!options.repeat,true)) !== preview.history)
      throw new Failure(3,'RUN_CONFLICT','Состояние изменилось перед запуском')
  } catch (error) {
    // No command was started. Do not leave this work locked after a race.
    if (digest(readJson(lock))===digest({runId,planId})) unlinkSync(lock)
    throw error
  }
  let result: Result
  try {
    result = !compatible(data.profiles.find(p => p.id === profile)!) || !cmd.binary
      ? {status:'unavailable',detail:'Нет программы или совместимого стенда',exitCode:null}
      : isolated ? await executeCopy(loc,options.repeat ? files : runFiles,excludeDirs,cmd,ids,runId)
      : await execute(loc.root,cmd,ids,runId)
    result = checkInputs(result,changed)
  } catch {
    result = {status:'error',detail:'Не удалось запустить программу или сверить входы',exitCode:null}
  }
  const attempt = parseAttempt({schemaVersion:1,work:id,mode,runId,profile,check,time,
    snapshot:data.snapshot,environment:data.environment,command:digest(cmd),
    ...(analysis ? {analysis} : {}),...(options.repeat ? {review:data.review} : {}),...result},plan)
  requireData(digest(readJson(lock)) === digest({runId,planId}),'Конфликт попытки')
  create(join(dir,sequence(prior.length + 1)),attempt)
  unlinkSync(lock)
  return attempt
}
