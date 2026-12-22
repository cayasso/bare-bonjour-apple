const test = require('brittle')
const Thread = require('bare-thread')
const binding = require('../binding')
const Advertiser = require('../lib/advertiser')
const Browser = require('../lib/browser')
const { isCI, TYPE, uniqueName, once, count, openDescriptors, dnssd } = require('./helpers')

const opts = { skip: isCI, timeout: 30000 }

test('browser checks its options', (t) => {
  t.execution(() => new Browser({ type: TYPE }).destroy())

  for (const type of [undefined, '_myapp', 'myapp._udp', '_myapp._sctp']) {
    t.exception.all(() => new Browser({ type }), /INVALID_TYPE: type must be/)
  }

  t.exception.all(() => new Browser(), /INVALID_TYPE/)

  t.execution(() => new Browser({ type: TYPE, filter: () => true }).destroy())

  for (const filter of [null, 'name', {}, true]) {
    t.exception.all(() => new Browser({ type: TYPE, filter }), TypeError)
  }
})

test('browse finds an advertisement in the same process', opts, async (t) => {
  const browser = createBrowser(t)
  const ad = createAdvertiser(t, { txt: { tag: 'a1b2' } })

  const service = await up(browser, ad.name)

  t.is(service.type, TYPE)
  t.is(service.port, 4000)
  t.alike(service.txt, { tag: 'a1b2' })
  t.ok(typeof service.host === 'string' && service.host.length > 0)
  t.ok(service.addresses.length > 0)

  const linkLocal = service.addresses.filter((address) => address.startsWith('fe80:'))
  t.ok(
    linkLocal.every((address) => /%[a-z0-9]+$/.test(address)),
    'link local addresses carry their interface'
  )

  const gone = down(browser, ad.name)

  ad.destroy()

  t.alike(await gone, { name: ad.name, type: TYPE })
})

test('browse finds a service registered with dns-sd -R', opts, async (t) => {
  const name = uniqueName()
  const browser = createBrowser(t)

  const found = up(browser, name)
  const gone = down(browser, name)

  const registered = dnssd(['-R', name, TYPE, 'local', '4321', 'tag=c3d4', 'flag'])

  const service = await found

  t.is(service.port, 4321)
  t.alike(service.txt, { tag: 'c3d4', flag: '' })

  await registered.kill()

  t.alike(await gone, { name, type: TYPE })
})

test('many services come up and go down in order', opts, async (t) => {
  const browser = createBrowser(t)
  const ads = []

  for (let i = 0; i < 20; i++) ads.push(createAdvertiser(t, { port: 5000 + i }))

  const services = await Promise.all(ads.map((ad) => up(browser, ad.name)))

  t.alike(
    services.map((service) => service.port),
    ads.map((ad) => ad.port),
    'each came up with its own port'
  )

  const names = ads.map((ad) => ad.name)
  const downs = []

  // Only ours: another suite on this machine may use the same type.
  browser.on('down', (service) => {
    if (names.includes(service.name)) downs.push(service.name)
  })

  for (const ad of ads) {
    const gone = down(browser, ad.name)
    ad.destroy()
    await gone
  }

  t.alike(downs, names, 'each went down as it was destroyed')
})

test(
  'a browser holds one descriptor whatever it finds, resolves from SRV directly and shares host lookups',
  opts,
  async (t) => {
    const ads = []

    for (let i = 0; i < 40; i++) ads.push(createAdvertiser(t))

    await Promise.all(ads.map((ad) => once(ad, 'advertise')))

    const lookups = spy(t, ['getAddrInfo'])
    const before = openDescriptors()
    const browser = createBrowser(t)

    await Promise.all(ads.map((ad) => up(browser, ad.name)))

    t.is(openDescriptors(), before + 1, 'only the shared connection')
    t.is(lookups.started, 1, 'one shared address lookup for the host')
  }
)

test(
  'a flood of names that never resolve costs no descriptor or lookup, and only 128 are held',
  opts,
  (t) => {
    const browser = createBrowser(t)
    const lookups = spy(t, ['getAddrInfo'])
    const before = openDescriptors()

    // As mDNSResponder reports the names anyone on the network makes up.
    for (let i = 0; i < 300; i++) browser._onbrowse(true, 0, 'ghost-' + i, TYPE, 'local.')

    t.is(openDescriptors(), before, 'no descriptor')
    t.is(lookups.started, 0, 'no lookup without SRV records')
    t.is(browser._services.size, 128)
  }
)

test('a repeated txt key keeps the first, any case, and __proto__ too', opts, async (t) => {
  const name = uniqueName()
  const browser = createBrowser(t)
  const found = up(browser, name)

  const registered = dnssd([
    '-R',
    name,
    TYPE,
    'local',
    '4321',
    'tag=first',
    'tag=second',
    'TAG=third',
    'b=x',
    '__proto__=p'
  ])
  t.teardown(() => registered.kill())

  t.alike(
    (await found).txt,
    Object.fromEntries([
      ['tag', 'first'],
      ['b', 'x'],
      ['__proto__', 'p']
    ])
  )
})

test(
  'a service that loses every address goes down, and up again when one is back',
  opts,
  async (t) => {
    const browser = createBrowser(t)
    const ad = createAdvertiser(t)
    const service = await up(browser, ad.name)
    const tracked = browser._services.get(ad.name)

    const ups = []
    const downs = []

    browser.on('up', (service) => {
      if (service.name === ad.name) ups.push(service)
    })
    browser.on('down', (service) => {
      if (service.name === ad.name) downs.push(service)
    })

    // As mDNSResponder reports each address gone, as when the host leaves.
    for (const address of service.addresses) tracked._host._onaddress(false, address)
    browser._onflush()

    t.alike(downs, [{ name: ad.name, type: TYPE }])

    tracked._host._onaddress(true, service.addresses[0])
    browser._onflush()

    t.alike(
      ups.map((service) => service.addresses),
      [[service.addresses[0]]]
    )
  }
)

test('filter: a name it refuses starts no request and takes no slot', opts, (t) => {
  const seen = []
  const browser = createBrowser(t, {
    filter(name) {
      seen.push(name)
      return name === 'refused' ? false : 0
    }
  })
  const requests = spy(t, ['queryRecord', 'getAddrInfo'])

  for (let i = 0; i < 200; i++) browser._onbrowse(true, 0, 'refused', TYPE, 'local.')

  browser._onbrowse(false, 0, 'refused', TYPE, 'local.')
  browser._onbrowse(true, 0, 'kept', TYPE, 'local.')

  t.is(seen.length, 201)
  t.is(requests.started, 2, 'only the kept one, its SRV and TXT queries')
  t.alike([...browser._services.keys()], ['kept'], 'anything but false goes on')
})

test('filter: a refused name never comes up', opts, async (t) => {
  const kept = createAdvertiser(t)
  const refused = createAdvertiser(t)

  let onrefused
  const asked = new Promise((resolve) => (onrefused = resolve))

  const browser = createBrowser(t, {
    filter(name) {
      if (name !== refused.name) return true

      onrefused()
      return false
    }
  })

  const names = []
  browser.on('up', (service) => names.push(service.name))

  await Promise.all([up(browser, kept.name), asked])

  t.ok(names.includes(kept.name))
  t.absent(names.includes(refused.name))
  t.absent(browser._services.has(refused.name))
})

test('double destroy does not crash', opts, (t) => {
  const browser = new Browser({ type: TYPE })

  browser.destroy()
  t.execution(() => browser.destroy())
})

test('destroy right after new emits nothing and frees its descriptor', opts, async (t) => {
  const before = openDescriptors()

  const browser = new Browser({ type: TYPE })
  const counter = count(browser, ['up', 'down', 'error'])

  browser.destroy()

  t.is(openDescriptors(), before, 'no descriptor left open')

  // A live browser sees a service come and go, which the first would have
  // heard too.
  const witness = createBrowser(t)
  const ad = createAdvertiser(t)

  await up(witness, ad.name)

  const gone = down(witness, ad.name)
  ad.destroy()
  await gone

  t.is(counter.fired, 0, 'no event')
})

test('no events after destroy', opts, async (t) => {
  const browser = new Browser({ type: TYPE })
  const witness = createBrowser(t)

  browser.destroy()

  // Count from here on: before destroy() it may hear other services of this type.
  const counter = count(browser, ['up', 'down', 'error'])

  const ad = createAdvertiser(t)

  await up(witness, ad.name)

  const gone = down(witness, ad.name)
  ad.destroy()
  await gone

  t.is(counter.fired, 0, 'the destroyed browser heard nothing the live one did')
})

test('destroy frees the requests of the services it found', opts, async (t) => {
  const ad = createAdvertiser(t)

  // A first round, so that state made once per process already exists.
  const first = createBrowser(t)
  await up(first, ad.name)
  first.destroy()

  const before = openDescriptors()

  for (let i = 0; i < 3; i++) {
    const browser = createBrowser(t)
    await up(browser, ad.name)
    browser.destroy()
  }

  t.is(openDescriptors(), before, 'no descriptor left open')
})

test('teardown on exit cleans up a browse', opts, (t) => {
  const thread = new Thread(require.resolve('./fixtures/teardown-browse.js'))
  thread.join()

  t.pass('thread torn down without crashing')
})

test('destroy on exit does not double-free', opts, (t) => {
  const thread = new Thread(require.resolve('./fixtures/teardown-destroy.js'))
  thread.join()

  t.pass('thread torn down without crashing')
})

test('exiting with live objects is clean', opts, (t) => {
  const thread = new Thread(require.resolve('./fixtures/teardown-live.js'))
  thread.join()

  t.pass('thread torn down without crashing')
})

function createBrowser(t, opts = {}) {
  const browser = new Browser({ type: TYPE, ...opts })

  browser.on('error', (err) => t.fail(err.message))
  t.teardown(() => browser.destroy())

  return browser
}

function createAdvertiser(t, opts = {}) {
  const ad = new Advertiser({ type: TYPE, name: uniqueName(), port: 4000, ...opts })

  ad.on('error', (err) => t.fail(err.message))
  t.teardown(() => ad.destroy())

  return ad
}

// Counts the requests the browser starts through the binding, and how many
// are open at once, until the test ends.
function spy(t, names) {
  const counts = { started: 0, open: 0, max: 0 }
  const open = new Set()
  const originals = {}

  for (const name of [...names, 'stop']) originals[name] = binding[name]

  for (const name of names) {
    binding[name] = (...args) => {
      const request = originals[name](...args)

      open.add(request)
      counts.started++
      counts.open = open.size
      counts.max = Math.max(counts.max, open.size)

      return request
    }
  }

  binding.stop = (request) => {
    open.delete(request)
    counts.open = open.size

    return originals.stop(request)
  }

  t.teardown(() => Object.assign(binding, originals))

  return counts
}

function up(browser, name) {
  return once(browser, 'up', (service) => service.name === name)
}

function down(browser, name) {
  return once(browser, 'down', (service) => service.name === name)
}
