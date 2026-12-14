import { summarize } from '../src/save.mjs'

export function mixed() {
  const {status,results} = summarize(['saved','cancelled'])
  const passed = status === 'partial' && results.length === 2 &&
    results[0] === 'saved' && results[1] === 'cancelled'
  return {id:'partial',status:passed ? 'passed' : 'failed',observed:[status,...results].join(' / ')}
}
