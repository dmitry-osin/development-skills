---
id: TASK-2
title: Save All - проверить нативное восстановление
status: Blocked
assignee: []
created_date: '2026-12-14T18:50:08Z'
updated_date: '2026-12-14T18:50:08Z'
labels:
  - demo
  - FILE-003
  - verification
dependencies:
  - TASK-1
type: task
ordinal: 2000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Учебный пример отдельной приёмки. Требует реализации записи и координации, как в шагах 2.20 и 2.21. Нет нативного приложения в этой демонстрации. Ответственный за повторную проверку - владелец релиза перед приёмкой FILE-003.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 На целевой ОС повторить прерывание между двумя сохранениями и перезапуск, проверить каждый файл и несохранённые правки.
<!-- AC:END -->

## Definition of Done
<!-- DOD:BEGIN -->
- [ ] #1 Есть версия сборки, платформа, вход, ожидаемое и фактическое состояние каждого документа, ссылка на отчёт.
<!-- DOD:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Нет нативного стенда в учебном примере. Следующее действие - получить сборку и воспроизводимый сценарий. Успех TASK-1 не закрывает TASK-2.
<!-- SECTION:NOTES:END -->
