const test = require('brittle')
const Thread = require('bare-thread')
const Advertiser = require('../lib/advertiser')
const { isCI, TYPE, uniqueName, once, count, openDescriptors, dnssd } = require('./helpers')

const opts = { skip: isCI, timeout: 20000 }

test('advertiser checks its options', (t) => {
  const good = { type: TYPE, name: uniqueName(), port: 4000 }

  t.execution(() => new Advertiser(good).destroy())
  t.execution(() => new Advertiser({ ...good, txt: { tag: 'a1b2' } }).destroy())
  t.execution(() => new Advertiser({ ...good, unique: true }).destroy())

  t.exception.all(() => new Advertiser({ ...good, unique: 'yes' }), TypeError)

  t.exception.all(() => new Advertiser({ ...good, type: 'myapp' }), /INVALID_TYPE: type must be/)
  t.exception.all(
    () => new Advertiser({ ...good, name: 'é'.repeat(32) }),
    /INVALID_NAME: name must be/
  )
  t.exception.all(() => new Advertiser({ ...good, port: '80' }), /INVALID_PORT: port must be/)
  t.exception.all(() => new Advertiser({ ...good, txt: { 'a=b': 'c' } }), /INVALID_TXT: txt keys/)
  t.exception.all(() => new Advertiser(), /INVALID_TYPE/)
})

test('advertise fires with the registered name', opts, async (t) => {
  const name = uniqueName()
  const ad = createAdvertiser(t, { name })

  t.is(await once(ad, 'advertise'), name)
  t.is(ad.name, name)
})

test('unique skips initial probing and still registers the name', opts, async (t) => {
  const name = uniqueName()
  const ad = createAdvertiser(t, { name, unique: true })

  t.is(await once(ad, 'advertise'), name)
  t.is(ad.name, name)
})

test('dns-sd sees the advertisement with its port and txt', opts, async (t) => {
  const name = uniqueName()
  const ad = createAdvertiser(t, { name, txt: { tag: 'a1b2' } })

  await once(ad, 'advertise')

  const browsing = dnssd(['-B', TYPE])
  await browsing.waitFor(' Add ', name)
  await browsing.kill()
  t.pass('dns-sd -B lists it')

  const looking = dnssd(['-L', name, TYPE])
  await looking.waitFor(':4000')
  await looking.waitFor('tag=a1b2')
  await looking.kill()
  t.pass('dns-sd -L has the port and the txt')
})

test('destroy withdraws the advertisement', opts, async (t) => {
  const name = uniqueName()
  const ad = createAdvertiser(t, { name })

  await once(ad, 'advertise')

  const browsing = dnssd(['-B', TYPE])
  await browsing.waitFor(' Add ', name)

  ad.destroy()

  await browsing.waitFor(' Rmv ', name)
  await browsing.kill()
  t.pass('dns-sd -B saw it go')
})

// mDNSResponder doesn't count two registrations from one process as a
// conflict, so the other holder is dns-sd. Which of the two it renames
// depends on its tiebreak, so this checks what the network sees.
test('a name taken by another process ends up as two names', opts, async (t) => {
  const name = uniqueName()

  const other = dnssd(['-R', name, TYPE, 'local', '4001'])
  t.teardown(() => other.kill())

  await other.waitFor('Name now registered and active')

  const ad = createAdvertiser(t, { name, port: 4002 })
  const advertised = await once(ad, 'advertise')

  const browsing = dnssd(['-B', TYPE])
  await browsing.waitFor(' Add ', name + ' (2)')
  await browsing.waitFor(' Add ', new RegExp(' ' + name + '$'))
  await browsing.kill()

  t.ok(advertised === name || advertised === name + ' (2)', 'advertise has one of them')
  t.is(ad.name, advertised, 'ad.name follows')
})

// Over 64 KiB of txt, which TXTRecordSetValue refuses.
const TOO_MUCH_TXT = Object.fromEntries(
  Array.from({ length: 300 }, (_, i) => ['k' + i.toString().padStart(3, '0'), 'x'.repeat(250)])
)

test('a start failure arrives as error', opts, async (t) => {
  const ad = new Advertiser({ type: TYPE, name: uniqueName(), port: 4000, txt: TOO_MUCH_TXT })
  t.teardown(() => ad.destroy())

  const err = await once(ad, 'error')

  t.is(err.code, 'ADVERTISE_FAILED')
  t.ok(err.message.includes('DNSServiceRegister failed'), err.message)
})

test('destroy before a start failure lands silences it', opts, async (t) => {
  const ad = new Advertiser({ type: TYPE, name: uniqueName(), port: 4000, txt: TOO_MUCH_TXT })
  const counter = count(ad, ['advertise', 'error'])

  ad.destroy()

  // The failure was queued in the constructor, so it has run by now.
  await new Promise(queueMicrotask)

  t.is(counter.fired, 0)
})

test('double destroy does not crash', opts, async (t) => {
  const ad = createAdvertiser(t)

  await once(ad, 'advertise')

  ad.destroy()
  t.execution(() => ad.destroy())
})

test('destroy right after new emits nothing and frees its descriptor', opts, async (t) => {
  const before = openDescriptors()

  const ad = new Advertiser({ type: TYPE, name: uniqueName(), port: 4000 })
  const counter = count(ad, ['advertise', 'error'])

  ad.destroy()

  t.is(openDescriptors(), before, 'no descriptor left open')

  // Another advertisement's whole registration, which the first would have
  // finished in too.
  await once(createAdvertiser(t), 'advertise')

  t.is(counter.fired, 0, 'no event')
})

test(
  'stress: 150 rounds of new, advertise and destroy',
  { skip: isCI, timeout: 120000 },
  async (t) => {
    // Registrations probe for about a second, so ten run at a time.
    const ROUNDS = 150
    const BATCH = 10

    const before = openDescriptors()

    for (let i = 0; i < ROUNDS; i += BATCH) {
      const rounds = []

      for (let j = i; j < i + BATCH; j++) rounds.push(round(j))

      await Promise.all(rounds)
    }

    t.is(openDescriptors(), before, 'no descriptor left open')

    // Every third round destroys before the registration lands.
    async function round(i) {
      const ad = createAdvertiser(t)

      if (i % 3 !== 0) await once(ad, 'advertise')

      ad.destroy()
    }
  }
)

test('teardown on exit cleans up native resources', opts, (t) => {
  const thread = new Thread(require.resolve('./fixtures/teardown-advertise.js'))
  thread.join()

  t.pass('thread torn down without crashing')
})

function createAdvertiser(t, opts = {}) {
  const ad = new Advertiser({ type: TYPE, name: uniqueName(), port: 4000, ...opts })

  ad.on('error', (err) => t.fail(err.message))
  t.teardown(() => ad.destroy())

  return ad
}
