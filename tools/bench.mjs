// AT-23. Keep the synthetic inputs and raw measurements outside the tested tree.
import { mkdirSync, mkdtempSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { cpus, availableParallelism, totalmem, release } from 'node:os'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { version } from '../dist/core/check.js'
import { manifest, location } from '../dist/project/files.js'

mkdirSync('artifacts',{recursive:true})
const dir = realpathSync.native(mkdtempSync('artifacts/bench-'))
const root = join(dir,'project')
const state = join(root,'.devskills')
const probe = process.argv.includes('--probe')
console.log(dir)
function save(path,obj) {writeFileSync(join(state,path),JSON.stringify(obj))}
for (const name of ['work','baselines','records']) mkdirSync(join(state,name),{recursive:true})
const bytes = 10*1024*1024
for (let i=0;i<1000;i++)
  writeFileSync(join(root,'file-'+i),Buffer.alloc(Math.floor(bytes/1000)+(i<bytes%1000?1:0),i%256))
const files = manifest(location(root))
const projectId = 'performance'
const profiles = [{id:'local',cwd:'.',inputs:['file-0']}]
save('project.json',{schemaVersion:1,projectId,root:'.',profiles})
for (let i=0;i<300;i++) {
  const id = 'REQ-'+i, task = 'CARD-'+(i%150)
  const work = {schemaVersion:1,id,goal:'Проверить вариант '+i,paths:['file-0'],tasks:[{id:task}],
    criteria:[1,2].map(n=>({id:'AC-'+n,expected:'Ожидание '+n,checks:[
      {type:'manual',profile:'local',task,check:'read-'+n,procedure:'Сверить файл с ожидаемым результатом'}
    ]}))}
  save('work/'+id+'.json',work)
  save('baselines/'+id+'.json',{schemaVersion:1,projectId,work,profiles,files})
  mkdirSync(join(state,'records',id))
  const rows = [{kind:'claim',task,status:'done'},{kind:'blocker',text:'Нужно наблюдение'},
    {kind:'note',text:'Контекст '.repeat(1800)},{kind:'note',text:'Следующее действие'}]
  rows.forEach((entry,k)=>save('records/'+id+'/'+k+'.json',{schemaVersion:1,id:String(k),projectId,
    workId:id,entry,time:'2026-01-01T00:00:00Z'}))
}
writeFileSync(join(root,'file-0'),Buffer.alloc(Math.ceil(bytes/1000),1))
const result = {version,node:process.version,platform:process.platform,release:release(),cpu:cpus()[0].model,
  logical:availableParallelism(),ram:totalmem(),files:files.length,bytes,requirements:300,cards:150,
  obligations:600,records:1200,commands:[]}
for (const args of [['resume','REQ-0',...(probe?[]:['--brief'])],['audit','--done']]) {
  const ms = []
  let hash, size
  for (let i=0;i<(probe?1:33);i++) {
    const start = performance.now()
    const p = spawnSync(process.execPath,['dist/cli/main.js','--root',root,...args,'--json'],
      {timeout:probe?31000:65000,maxBuffer:16000000})
    const elapsed = Math.round(performance.now()-start)
    if (probe && p.error?.code==='ETIMEDOUT') {console.log(args,elapsed,'timeout');break}
    assert.equal(p.status,args[0]==='resume'?0:1,p.stderr.toString()+p.stdout.toString().slice(0,200))
    const row = JSON.parse(p.stdout)
    assert.ok(row.reasons.some(r=>r.code==='BLOCKER'))
    if (args[0]==='resume') {
      if (!probe) assert.ok(p.stdout.length<=16384 && row.data.links && row.data.blockers.length)
    } else assert.equal(row.data.claims.length,300)
    const current = createHash('sha256').update(p.stdout).digest('hex')
    hash ??= current
    assert.equal(current,hash)
    size = p.stdout.length
    ms.push(elapsed)
  }
  const p95 = ms.slice(3).sort((a,b)=>a-b)[28]
  result.commands.push({args,warmup:ms.slice(0,3),samples:ms.slice(3),p95,size,hash})
  console.log(args,{p95,size,first:ms[0]})
  writeFileSync(join(dir,'measurements.json'),JSON.stringify(result,null,2)+'\n')
  if (!probe) assert.ok(p95<=(args[0]==='resume'?5000:30000))
}
