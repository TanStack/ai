import { createInterface } from 'node:readline'
import { localComputer } from '@tanstack/ai-computer-local'

if (
  process.platform !== 'win32' ||
  process.argv[2] !== '-Live' ||
  process.stdin.isTTY
) {
  throw new Error('Run windows-excel.check.ps1 -Live on Windows')
}

const computer = localComputer()
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
const keys = [
  ...'Workflow design\n2\n120\nWindows integration\n3\n150\nInvoice review\n1\n110\n',
]
console.log('ready')
for await (const signal of lines) {
  const key = keys.shift()
  if (signal !== 'next' || !key) throw new Error('Unexpected input request')
  if (key === '\n') await computer.press(['Enter'])
  else await computer.type(key)
  console.log('ok')
}
