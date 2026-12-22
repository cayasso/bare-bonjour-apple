const b4a = require('b4a')
const errors = require('./errors')

// The same in every bare-bonjour package.
// Limits from RFC 6763: a service of 1 to 15 letters, digits or hyphens, an
// instance name of at most 63 bytes, and TXT keys of printable ASCII without
// "=" (§6.4), at most 255 bytes per key=value entry.

const TYPE = /^_[A-Za-z0-9-]{1,15}\._(udp|tcp)$/
const KEY = /^[\x20-\x3c\x3e-\x7e]+$/

exports.checkType = function checkType(value, name) {
  if (typeof value !== 'string' || !TYPE.test(value)) {
    throw errors.INVALID_TYPE(`${name} must be _<service>._udp or _<service>._tcp`)
  }
}

// '.' and '\' split or escape a name differently on each platform, and control
// characters break whatever shows the name.
const UNSAFE = /[.\\\u0000-\u001f\u007f]/

exports.checkName = function checkName(value, name) {
  if (typeof value !== 'string' || value === '' || b4a.byteLength(value) > 63) {
    throw errors.INVALID_NAME(`${name} must be 1 to 63 bytes of UTF-8`)
  }

  if (UNSAFE.test(value)) {
    throw errors.INVALID_NAME(`${name} must not contain '.', '\\' or control characters`)
  }
}

exports.checkPort = function checkPort(value, name) {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw errors.INVALID_PORT(`${name} must be an integer from 1 to 65535`)
  }
}

exports.checkTxt = function checkTxt(value, name) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw errors.INVALID_TXT(`${name} must be an object`)
  }

  for (const [key, entry] of Object.entries(value)) {
    if (!KEY.test(key)) {
      throw errors.INVALID_TXT(`${name} keys must be printable ASCII without "="`)
    }

    if (typeof entry !== 'string') throw errors.INVALID_TXT(`${name} values must be strings`)

    if (b4a.byteLength(key + '=' + entry) > 255) {
      throw errors.INVALID_TXT(`${name} entries must be at most 255 bytes as key=value`)
    }
  }
}

exports.checkBoolean = function checkBoolean(value, name) {
  if (typeof value !== 'boolean') throw new TypeError(`${name} must be a boolean`)
}

exports.checkFunction = function checkFunction(value, name) {
  if (typeof value !== 'function') throw new TypeError(`${name} must be a function`)
}
