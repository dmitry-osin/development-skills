import { writeFileSync } from 'node:fs'
import { mixed } from '../tests/mixed.mjs'

const [, , file, runId] = process.argv
writeFileSync(file, JSON.stringify({schemaVersion:1,runId,cases:[mixed()]}),{flag:'wx'})
