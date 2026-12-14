export function summarize(results) {
  const status = new Set(results).size > 1 ? 'partial' : results[0]
  return {status,results}
}
