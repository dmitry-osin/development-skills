// Copied into the fixture before the baseline. Require the exact case, not just exit 0.
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const [report,runId,go,cache] = process.argv.slice(2)
let passed, observed
if (go) {
  const cmd = spawnSync(go,['test','-buildvcs=false','-count=1','-json','.'],{encoding:'utf8',
    env:{...process.env,GOCACHE:cache,GOENV:'off',GOTOOLCHAIN:'local',GOPROXY:'off',CGO_ENABLED:'0'}})
  const rows = cmd.stdout.trim().split('\n').filter(Boolean).map(s=>JSON.parse(s))
    .filter(r=>r.Test==='TestPartial')
  passed = cmd.status===0 && rows.at(-1)?.Action==='pass'
  observed = rows.find(r=>r.Output?.includes('summary='))?.Output.trim() ?? (cmd.stderr || 'TestPartial missing')
} else {
  const expected = JSON.parse(readFileSync('package.json')).version
  const cmd = spawnSync(process.execPath,['dist/cli/main.js','--version','--json'],{encoding:'utf8'})
  const result = JSON.parse(cmd.stdout)
  passed = cmd.status===0 && result.result==='version' && result.data.version===expected
  observed = String(result.data?.version ?? 'missing')+' / expected '+expected
}
writeFileSync(report,JSON.stringify({schemaVersion:1,runId,cases:[{
  id:go?'partial':'version',status:passed?'passed':'failed',observed
}]}))
