// Exercise: each document has an id and a status (saved, cancelled, failed).
export function summarize(documents) {
  const saved = documents.filter(item => item.status === 'saved').length
  const outcome = saved === 0 ? 'none' : saved === documents.length ? 'saved' : 'partial'
  return { outcome, documents: documents.map(item => ({ ...item })) }
}
