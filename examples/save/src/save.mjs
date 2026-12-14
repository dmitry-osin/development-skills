export function summarize(results) {
  // Исходная ошибка примера. Первый успех скрывает отмену второго документа.
  return {status:results.includes('saved') ? 'saved' : 'cancelled',results}
}
