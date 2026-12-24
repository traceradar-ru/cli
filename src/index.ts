#!/usr/bin/env node
import { homedir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { main } from './main.js'

// traceradar … | head: читатель закрыл канал — это не ошибка
process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(0)
  throw e
})

process.exitCode = await main(process.argv.slice(2), {
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  env: process.env,
  home: homedir(),
  platform: process.platform,
  fetch,
  sleep: (ms) => sleep(ms),
})
