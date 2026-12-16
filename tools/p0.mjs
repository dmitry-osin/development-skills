// Release rehearsal only. Never publish or write any real owner policy.
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { createHash } from 'node:crypto'
import { release } from 'node:os'
import { execFileSync } from 'node:child_process'
import { cycle } from './p0/cycle.mjs'

const live = process.argv.includes('--codex')
assert.ok(process.env.npm_execpath && process.argv.slice(2).every(a=>a==='--codex'),
  'Use npm run check:p0 [-- --codex] from the source repository')
const read = path=>readFileSync(path,'utf8')
const {version,name} = JSON.parse(read('package.json'))
const sha = path=>createHash('sha256').update(readFileSync(path)).digest('hex')
const exec = (cwd,program,...args)=>execFileSync(program,args,{cwd,encoding:'utf8',maxBuffer:8*1024*1024}).trim()
const npm = (cwd,...args)=>exec(cwd,process.execPath,process.env.npm_execpath,...args)
mkdirSync('artifacts',{recursive:true})
const out = realpathSync.native(mkdtempSync(join('artifacts','p0-')))
console.log(out)
const source = join(out,'source')
const install = join(out,'kit')
// Build from source, never from an existing dist or node_modules.
const files = exec('.', 'git','ls-files','-z','--cached','--others','--exclude-standard',
  'src/**/*.ts','tests/*.mjs','tests/fixtures/FIX-1/*.md','examples/*.md','examples/*.mjs','examples/*.example','examples/*.json','skills/*/SKILL.md',
  'README.md','CHANGELOG.md','docs/*.md','pilot/README.md','pilot/policy.mjs','pilot/check.mjs','pilot/src/*.mjs',
  'pilot/test/*.mjs','tools/board.mjs','tools/bench.mjs','tools/sync-skills.mjs','tools/p0.mjs','tools/p0/*.mjs','package*.json','tsconfig.json').split('\0').filter(Boolean)
for (const path of files) {
  assert.ok(!/(^|\/)(node_modules|\.env[^/]*|\.git|\.devskills)(\/|$)/.test(path),path)
  mkdirSync(dirname(join(source,path)),{recursive:true})
  copyFileSync(path,join(source,path))
}
npm(source,'ci','--ignore-scripts','--no-fund','--no-audit','--prefer-offline')
npm(source,'run','build')
for (const path of files.filter(p=>p==='src/core/kit.ts' || p.startsWith('skills/')))
  assert.equal(sha(join(source,path)),sha(path),'Run npm run build to sync '+path)
function suite(dir) {
  const log = exec(source,process.execPath,'--test','--test-reporter=tap',dir+'/*.test.mjs')
  writeFileSync(join(out,dir.split('/')[0]+'.tap'),log+'\n')
  const count = key=>Number(log.match(new RegExp('^# '+key+' (\\d+)$','m'))?.[1])
  assert.ok(count('pass')>0 && count('tests')===count('pass'),dir+' skipped or incomplete')
  return count('pass')
}
const tests = suite('tests')
const pilot = suite('pilot/test')
const info = JSON.parse(npm(source,'pack','--json','--ignore-scripts','--pack-destination',out))
const pack = Array.isArray(info) ? info[0] : info[name]
const archive = join(out,pack.filename)
const expected = files.filter(p=>p!=='package-lock.json')
expected.push(...files.filter(p=>p.startsWith('src/')).map(p=>'dist/'+p.slice(4,-3)+'.js'))
assert.deepEqual(pack.files.map(f=>f.path).sort(),expected.sort())
mkdirSync(install)
npm(install,'install','--prefix',install,'--ignore-scripts','--no-fund','--no-audit','--offline','--no-save',archive)
const kit = join(install,'node_modules',name)
for (const path of expected) {
  assert.equal(sha(join(kit,path)),sha(join(source,path)),path)
  if (path.endsWith('.md')) {
    for (const [,link] of read(join(kit,path)).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(link)) continue
      assert.ok(expected.includes(posix.join(posix.dirname(path),decodeURIComponent(link))),path+' -> '+link)
    }
  }
}
assert.equal(exec(kit,process.execPath,'dist/cli/main.js','--version'),version)
const go = realpathSync.native(join(exec(out,'go','env','GOROOT'),'bin',process.platform==='win32'?'go.exe':'go'))
const results = {
  version, archive:pack.filename, sha256:sha(archive), files:expected.length,
  environment:[process.platform,release(),process.arch,process.version,'npm '+npm(source,'--version'),
    exec(out,'git','--version'),exec(out,go,'version')],
  tests,pilot, codex:live ? exec(out,'codex','--version') : null,
  authority:'fixture only', releaseApproved:false, cycles:{}
}
for (const label of ['D','C']) {
  console.log('Cycle',label)
  results.cycles[label] = cycle({label,kit,source,out,go,live:live && label==='C'})
}
writeFileSync(join(out,'report.json'),JSON.stringify(results,null,2)+'\n')
console.log('Local checks passed. Independent acceptance still required.',join(out,'report.json'))
