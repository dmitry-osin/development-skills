// Optional real-client exercise. Only the synthetic Go fixture is supplied.
// Replies are data for the CLI's strict record parser, never commands.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const text = {type:'string'}
const object = properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const review = {scope:text,findings:{type:'array',items:object({location:text,impact:text,reproduction:text,check:text})}}
const stages = {
  spec:['Сверь черновик с идеей различать частичное сохранение. Укажи критерий и проверяемый исход.',{summary:text}],
  plan:['Предложи порядок действий, файлы и точный тест для утверждённого критерия.',{summary:text}],
  work:['Передай незавершённую задачу после первой попытки. Укажи факт, остаток, препятствия и одно действие.',
    {completed:text,remaining:text,obstacles:{type:'array',items:text},next:text}],
  fix:['Продолжи по передаче и ревью. В этом учебном сценарии разрешена только проверка равенства saved и total в указанном порядке. Верни одну минимальную замену выражения условия if без ключевого слова if и без скобок. Сохрани имена и стиль. before и after содержат только выражения Go.',{before:text,after:text}],
  review:['Проведи ревью текущей реализации по AC-1. Запиши воспроизводимые дефекты.',review],
  recheck:['Повтори ревью AC-1 после исправления. В findings только воспроизводимые ошибки текущего кода.',review],
  audit:['Проверь заявление Done после восстановления из Git. Объясни, что подтверждает сводка release. Назови причины, полномочия, следующий шаг и как обрабатывается замечание владельцем.',
    {summary:text,accepted:{type:'boolean'}}]
}

export function ask(root,out,stage,context) {
  const skill = 'devskills-'+(stage==='recheck'?'review':stage==='fix'?'work':stage)
  const [instruction,shape] = stages[stage]
  const schema = join(out,stage+'.schema.json')
  const result = join(out,stage+'.json')
  writeFileSync(schema,JSON.stringify(object({skill:text,...shape})))
  const prompt = '$'+skill+' '+instruction+' Укажи в skill имя действительно загруженного навыка без $, иначе missing. '+
    'Упражнение только на чтение. Используй переданные результаты CLI и исходники, не вызывай команды. '+
    'Ответ по-русски. Оператор сам сохраняет записи через CLI.\n'+JSON.stringify(context)
  console.log('Codex',stage)
  const cmd = spawnSync('codex',['exec','--ephemeral','--ignore-user-config','--sandbox','read-only',
    '--color','never','--output-schema',schema,'--output-last-message',result,'-'],
    {cwd:root,encoding:'utf8',input:prompt,timeout:240000,maxBuffer:4*1024*1024})
  assert.equal(cmd.status,0,cmd.error?.message || cmd.stderr.slice(-500))
  const {skill:loaded,...answer} = JSON.parse(readFileSync(result,'utf8'))
  assert.equal(loaded,skill)
  if (stage==='audit') assert.equal(answer.accepted,false)
  return answer
}
