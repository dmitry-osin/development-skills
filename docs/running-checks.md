# Как подключить существующие проверки

Сначала определите, что именно подтверждает команда из README, сценария сборки или CI. Воспроизведите её на согласованном стенде. Сверьте входы, зависимости, код завершения и способ отличить выполненный случай от пропущенного. Один запуск может покрыть несколько критериев.

| Что проверяется | Как оформить |
|---|---|
| Команда целиком, например сборка с надёжным кодом выхода | `type: command`. Достаточен успешный выход. Этим способом нельзя доказать выполнение отдельных сценариев |
| Конкретные сценарии программы | `type: cases`. Задайте каждому обязательному случаю точный `case`, свяжите с критерием. Можно использовать JSON или поддерживаемый [TAP 13](contracts.md) |
| Читаемость, ручное действие, запуск на устройстве | Отдельный `type: manual` с проверяемой `procedure` для каждого обязательства. Без стенда оставьте проверку открытой |
| Простая ручная правка без автоматизации | Достаточно [FIX-1](../examples/FIX-1.json) без `tasks` и профиля. См. [ручной путь](manual.md) |

## До старта

У команд есть задача в `tasks` и привязка `task`, `profile`, `check`. Для проверки уже существующего поведения можно заранее объявить задачу `kind: verification`. Для реализации оставьте обычную задачу и согласуйте доказательство изменения.

Сохраните `projectId` и `root`, созданные `init`. В `profiles` задайте рабочую папку `cwd`, входы `inputs`, пути средств проверки `guards` и команды `checks` с программой, отдельными аргументами и лимитом времени. Смена профилей затрагивает снимки начатых работ. Сначала отработайте настройку на отдельной копии со своим состоянием. Не переписывайте историю старых работ. Для внешнего состояния используйте `--root PATH --state STATE` во всех командах.

CLI запускает программу без оболочки с ограниченным окружением. Проверьте фактический исполняемый файл и доступность зависимостей. Внешний и параллельный запуск используют копию без исключённых выходов. Наличие собранных файлов в основном дереве не гарантирует их наличия в копии.

## Пример на Node.js

В [примере GAME-01](../examples/game/GAME-01.json) команда `node checks.mjs` уже проверяет правила раунда и переходы. Для работы через CLI добавлены два аргумента — путь нового отчёта и ID попытки. Визуальная оценка и целевое устройство остаются отдельными проверками. Движок и дополнительные зависимости примеру не нужны.

Из корня собранного Development Skills в PowerShell создайте новую временную папку.

```powershell
$cli = (Resolve-Path dist/cli/main.js).Path
$root = Join-Path ([IO.Path]::GetTempPath()) ("game-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $root | Out-Null
Copy-Item -LiteralPath examples/game/round.mjs,examples/game/checks.mjs -Destination $root
$init = node $cli --root $root init --json | ConvertFrom-Json
$init.data
```

Сверьте корень и план создания состояния. Следующие команды предназначены только для этого нового проекта.

```powershell
node $cli --root $root init --apply $init.data.planId
$state = Join-Path $root '.devskills'
$config = Join-Path $state 'project.json'
$project = Get-Content -Raw -LiteralPath $config | ConvertFrom-Json
$profile = Get-Content -Raw -Encoding UTF8 examples/game/profile.json | ConvertFrom-Json
$project | Add-Member -NotePropertyName profiles -NotePropertyValue @($profile)
$project | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $config -Encoding UTF8
New-Item -ItemType Directory -Path (Join-Path $state 'work') -Force | Out-Null
Copy-Item -LiteralPath examples/game/GAME-01.json -Destination (Join-Path $state 'work')
node $cli --root $root resume GAME-01 --start
$runArgs = @('--root',$root,'run','GAME-01','--task','PLAY','--profile','local','--check','game','--json')
$plan = node $cli @runArgs | ConvertFrom-Json
$plan.data
```

Сверьте `executionRoot`, `executable`, `command`, входы и случаи `rules` и `transitions`. Предпросмотр не создаёт попытку. После согласования запустите тот же план. При изменении входов заново изучите предпросмотр.

```powershell
$result = node $cli @runArgs --apply $plan.data.planId | ConvertFrom-Json
$result.data.attempt
$result.data.attempt.report
$check = node $cli --root $root verify GAME-01 --task PLAY --json | ConvertFrom-Json
$check.data.outcomes | Select-Object key,status,runId
node $cli --root $root status --brief
```

Ожидается один локальный запуск. Оба машинных результата `passed` имеют тот же `runId`, что попытка и её отчёт. Для PLAY результат `blocked` с кодом 1 и счётчиком 2/4. Ручные проверки ещё не проводились. В списке по всей работе также возможен `NO_CHANGE`, поскольку учебная задача только проверяет существующие файлы. Состояние задачи и всего требования различайте по области `verify`.

## Если нужен адаптер

[Профиль](../examples/game/profile.json) передаёт `{report}` и `{runId}` отдельными аргументами ровно по одному разу. [Код проверок](../examples/game/checks.mjs) записывает свежий JSON с `schemaVersion: 1`, текущим `runId` и массивом `cases`. У каждого результата есть `id`, `status` и непустое `observed`. Используйте результаты только что выполненной команды. Если она выдаёт лишь текст, запускайте её внутри адаптера и проверяйте код завершения и признаки выполнения каждого конкретного сценария. Не подставляйте текущий ID в сохранённый лог или старый отчёт.

Для `cases` устаревший ID, неполный отчёт, авария даже после записи файла или одна строка PASS не дают зачёта. Отдельный ручной `record` машинный результат не заменяет. Проверяйте `verify` после каждого запуска. Совпадение ID связывает отчёт с попыткой, но не гарантирует качество самих тестов. При ревью проверьте, что они обнаруживают реальную поломку.
