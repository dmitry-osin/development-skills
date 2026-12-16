export const start = () => ({score:0, finished:false})

export function collect(round) {
  if (round.finished) return round
  const score = round.score + 1
  return {score, finished:score === 2}
}

if (import.meta.main) {
  const first = collect(start())
  for (const round of [start(), first, collect(first), start()])
    console.log(round.finished ? 'Итог' : 'Счёт', round.score)
}
