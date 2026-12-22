const test = require('brittle')
const {
  checkType,
  checkName,
  checkPort,
  checkTxt,
  checkBoolean,
  checkFunction
} = require('../lib/check')
const BonjourError = require('../lib/errors')

// The same in every bare-bonjour package.

test('checkType accepts _<service>._udp and _<service>._tcp of 1 to 15 characters', (t) => {
  for (const value of [
    '_myapp._udp',
    '_myapp._tcp',
    '_a._udp',
    '_bb-test1._tcp',
    '_' + 'a'.repeat(15) + '._udp'
  ]) {
    t.execution(() => checkType(value, 'type'), value)
  }

  const bad = [
    undefined,
    null,
    1,
    {},
    '',
    'myapp',
    '_myapp',
    'myapp._udp',
    '_myapp.udp',
    '_myapp._sctp',
    '_myapp._UDP',
    '__myapp._udp',
    '_._udp',
    '_' + 'a'.repeat(16) + '._udp',
    '_my_app._udp',
    '_my app._udp',
    '_my.app._udp',
    '_cé._udp',
    '_myapp._udp.local'
  ]

  for (const value of bad) {
    t.exception.all(
      () => checkType(value, 'type'),
      /INVALID_TYPE: type must be _<service>._udp or _<service>._tcp/,
      String(value)
    )
  }
})

test('checkName accepts 1 to 63 bytes of UTF-8', (t) => {
  const good = [
    'a',
    'a'.repeat(63),
    'é'.repeat(31) + 'a', // 63 bytes
    '€'.repeat(21), // 63 bytes
    '😀'.repeat(15) + 'abc', // 63 bytes
    'Living room (2)'
  ]

  for (const value of good) t.execution(() => checkName(value, 'name'), value)

  const bad = [
    undefined,
    null,
    1,
    {},
    '',
    'a'.repeat(64),
    'é'.repeat(32), // 64 bytes
    'a'.repeat(62) + 'é', // 64 bytes
    '€'.repeat(21) + 'a', // 64 bytes
    '😀'.repeat(16) // 64 bytes
  ]

  for (const value of bad) {
    t.exception.all(
      () => checkName(value, 'name'),
      /INVALID_NAME: name must be 1 to 63 bytes of UTF-8/,
      String(value).slice(0, 16)
    )
  }
})

test('checkName refuses ".", "\\" and control characters', (t) => {
  for (const value of ['Bob.Phone', '.', 'a\\b', 'a\nb', 'a\u0000b', 'a\u007fb']) {
    t.exception.all(
      () => checkName(value, 'name'),
      /INVALID_NAME: name must not contain/,
      JSON.stringify(value)
    )
  }
})

test('checkPort accepts integers from 1 to 65535', (t) => {
  for (const value of [1, 80, 4000, 65535]) {
    t.execution(() => checkPort(value, 'port'), String(value))
  }

  for (const value of [undefined, null, 0, -1, 65536, 1.5, NaN, Infinity, '80', [80], {}]) {
    t.exception.all(
      () => checkPort(value, 'port'),
      /INVALID_PORT: port must be an integer from 1 to 65535/,
      String(value)
    )
  }
})

test('checkTxt accepts string values up to 255 bytes per key=value', (t) => {
  const good = [
    {},
    { tag: 'a1b2' },
    { flag: '' },
    { a: '1', b: '2', c: '3' },
    { k: 'x'.repeat(253) }, // 255 bytes
    { k: 'é'.repeat(126) + 'x' }, // 255 bytes
    { a: 'a'.repeat(253), b: 'b'.repeat(253) }, // the limit is per entry
    { 'key with spaces': 'v' }
  ]

  for (const value of good) {
    t.execution(() => checkTxt(value, 'txt'), JSON.stringify(value).slice(0, 32))
  }

  const bad = [
    undefined,
    null,
    'tag=a1b2',
    ['tag=a1b2'],
    { k: 'x'.repeat(254) }, // 256 bytes
    { k: 'é'.repeat(127) }, // 256 bytes
    { tag: 1 },
    { tag: null },
    { tag: true },
    { tag: {} },
    { 'a=b': 'c' },
    { '': 'empty key' },
    { ké: 'non-ASCII key' },
    { 'tab\tkey': 'control character' }
  ]

  for (const value of bad) {
    t.exception.all(
      () => checkTxt(value, 'txt'),
      /INVALID_TXT: txt /,
      String(JSON.stringify(value)).slice(0, 32)
    )
  }
})

test('checkTxt names what is wrong', (t) => {
  t.exception.all(() => checkTxt(null, 'txt'), /txt must be an object/)
  t.exception.all(() => checkTxt({ 'a=b': 'c' }, 'txt'), /txt keys must be printable ASCII/)
  t.exception.all(() => checkTxt({ a: 1 }, 'txt'), /txt values must be strings/)
  t.exception.all(
    () => checkTxt({ a: 'x'.repeat(254) }, 'txt'),
    /txt entries must be at most 255 bytes/
  )
})

test('checkBoolean and checkFunction throw a TypeError', (t) => {
  checkBoolean(true, 'unique')
  checkFunction(() => true, 'filter')

  t.exception.all(() => checkBoolean(1, 'unique'), TypeError)
  t.exception.all(() => checkFunction(null, 'filter'), TypeError)
})

test('errors are exactly the shared codes, each with a constructor', (t) => {
  const codes = [
    'INVALID_TYPE',
    'INVALID_NAME',
    'INVALID_PORT',
    'INVALID_TXT',
    'LOCAL_NETWORK_DENIED',
    'SERVICE_UNAVAILABLE',
    'ADVERTISE_FAILED',
    'BROWSE_FAILED'
  ]

  const statics = Object.getOwnPropertyNames(BonjourError).filter(
    (key) => typeof BonjourError[key] === 'function'
  )

  t.alike(statics.toSorted(), codes.toSorted())

  for (const code of codes) {
    const err = BonjourError[code]()

    t.ok(err instanceof Error, code)
    t.is(err.code, code)
    t.is(err.name, 'BonjourError')
    t.ok(err.message.startsWith(code + ': '))
    t.is(BonjourError[code]('custom').message, code + ': custom')
  }
})
