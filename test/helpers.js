const os = require('bare-os')
const fs = require('bare-fs')
const { spawn } = require('bare-subprocess')

exports.isCI = !!os.getEnv('CI')

exports.TYPE = '_bbtest._udp'

exports.uniqueName = function uniqueName(prefix = 'bbtest-') {
  return prefix + Math.random().toString(16).slice(2, 10)
}

// Resolves with the first event that passes filter. The test's own timeout
// bounds the wait.
exports.once = function once(emitter, name, filter = () => true) {
  return new Promise((resolve) => {
    emitter.on(name, function listener(value) {
      if (!filter(value)) return

      emitter.off(name, listener)
      resolve(value)
    })
  })
}

// Counts every event the emitter fires from now on.
exports.count = function count(emitter, names) {
  const counter = { fired: 0 }

  for (const name of names) emitter.on(name, () => counter.fired++)

  return counter
}

exports.openDescriptors = function openDescriptors() {
  return fs.readdirSync('/dev/fd').length
}

// Runs macOS's own `dns-sd`. waitFor(...parts) resolves once a line of its
// output holds every given string and matches every given RegExp.
exports.dnssd = function dnssd(args) {
  const child = spawn('dns-sd', args, { stdio: ['ignore', 'pipe', 'inherit'] })
  const waiting = new Set()

  let output = ''

  child.stdout.on('data', (data) => {
    output += data.toString()

    for (const wait of waiting) {
      if (!matches(output, wait.parts)) continue

      waiting.delete(wait)
      wait.resolve()
    }
  })

  const exited = new Promise((resolve) => child.on('exit', resolve))

  return {
    waitFor(...parts) {
      return new Promise((resolve) => {
        if (matches(output, parts)) resolve()
        else waiting.add({ parts, resolve })
      })
    },
    kill() {
      child.kill()
      return exited
    }
  }
}

function matches(output, parts) {
  return output
    .split('\n')
    .some((line) =>
      parts.every((part) => (part instanceof RegExp ? part.test(line) : line.includes(part)))
    )
}
