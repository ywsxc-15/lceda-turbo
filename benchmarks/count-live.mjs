// Preloaded only in the four Turbo CLI processes. Count attempts, including retries.
import childProcess from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const file = process.env.TURBO_LIVE_COUNT
if (file) {
  const original = childProcess.execFileSync
  childProcess.execFileSync = function (command, ...args) {
    if (command === (process.env.LCEDA_CLI || 'lceda-pro')) appendFileSync(file, '+')
    return original.call(this, command, ...args)
  }
  syncBuiltinESMExports()
}
