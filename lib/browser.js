const EventEmitter = require('bare-events')
const binding = require('../binding')
const errors = require('./errors')
const { checkType, checkFunction } = require('./check')

// The most services held at once, whatever names the network makes up.
const MAX_SERVICES = 128

module.exports = class Browser extends EventEmitter {
  constructor(opts = {}) {
    super()

    const { type, filter } = opts

    checkType(type, 'type')

    if (filter !== undefined) checkFunction(filter, 'filter')

    this.type = type

    this._filter = filter
    this._connection = null
    this._services = new Map()
    this._hosts = new Map()
    this._changed = new Set()
    this._destroyed = false

    try {
      this._connection = binding.connect(this, this._onflush, this._onerror)
      binding.browse(this._connection, this, this._onbrowse, this._onerror, type)
    } catch (err) {
      queueMicrotask(() => this._onerror(err.code, err.message))
    }
  }

  // Closing the connection ends every request on it.
  destroy() {
    if (this._destroyed) return
    this._destroyed = true

    if (this._connection !== null) binding.close(this._connection)
  }

  [Symbol.dispose]() {
    this.destroy()
  }

  [Symbol.for('bare.inspect')]() {
    return {
      __proto__: { constructor: Browser },
      type: this.type,
      services: [...this._services.keys()]
    }
  }

  // Bonjour reports a service once for every interface it's seen on, and
  // it's gone once the last of them removes it.
  _onbrowse(add, interfaceIndex, name, type, domain) {
    let service = this._services.get(name)

    if (add) {
      if (service === undefined) {
        if (this._services.size >= MAX_SERVICES) return
        if (this._filter !== undefined && this._filter(name) === false) return

        service = new Service(this, name, type, domain)
        this._services.set(name, service)
      }

      service.interfaces.add(interfaceIndex)
      return
    }

    if (service === undefined) return

    service.interfaces.delete(interfaceIndex)

    if (service.interfaces.size > 0) return

    this._services.delete(name)
    service.destroy()

    if (service.last !== null) this.emit('down', { name, type: this.type })
  }

  // Every result of a batch is in, so pass on what changed.
  _onflush() {
    for (const service of this._changed) {
      if (this._destroyed) return

      this._changed.delete(service)
      service.update()
    }
  }

  _onerror(code, msg) {
    if (this._destroyed) return

    this.emit('error', errors[code](msg))
  }

  _lookup(name, service) {
    let host = this._hosts.get(name)

    if (host === undefined) {
      host = new Host(this, name)
      this._hosts.set(name, host)
    }

    host.services.add(service)
    return host
  }

  // Starts a request on the connection, or returns null once destroyed or if
  // it fails to start, which reaches 'error'.
  _start(fn, ...args) {
    if (this._destroyed) return null

    try {
      return fn(this._connection, ...args)
    } catch (err) {
      this._onerror(err.code, err.message)
      return null
    }
  }

  // Once destroyed, closing the connection already freed the request.
  _stop(request) {
    if (request !== null && !this._destroyed) binding.stop(request)
  }
}

// One getAddrInfo lookup per target hostname, refcounted by the services on it.
class Host {
  constructor(browser, name) {
    this.browser = browser
    this.name = name
    this.services = new Set()
    this.ipv4 = []
    this.ipv6 = []
    this.version = 0
    this._op = browser._start(binding.getAddrInfo, this, this._onaddress, this._onerror, name)
  }

  get count() {
    return this.ipv4.length + this.ipv6.length
  }

  addresses() {
    return this.ipv4.concat(this.ipv6)
  }

  detach(service) {
    this.services.delete(service)

    if (this.services.size > 0) return

    this.browser._hosts.delete(this.name)
    this.browser._stop(this._op)
    this._op = null
  }

  _onaddress(add, address) {
    const list = address.includes(':') ? this.ipv6 : this.ipv4

    if (add) {
      if (list.includes(address)) return
      list.push(address)
    } else {
      const i = list.indexOf(address)
      if (i === -1) return
      list.splice(i, 1)
    }

    this.version++

    for (const service of this.services) this.browser._changed.add(service)
  }

  _onerror(code, msg) {
    this.browser._onerror(code, msg)
  }
}

// A browsed service, resolved from its SRV and TXT records without
// DNSServiceResolve.
class Service {
  constructor(browser, name, type, domain) {
    this.browser = browser
    this.name = name
    this.type = type
    this.domain = domain
    this.interfaces = new Set()
    this.host = null
    this.port = 0
    this.txt = null
    this.last = null

    this._host = null
    this._srv = this._query(binding.TYPE_SRV, this._onsrv)
    this._txt = this._query(binding.TYPE_TXT, this._ontxt)
  }

  destroy() {
    const browser = this.browser

    if (this._host !== null) {
      this._host.detach(this)
      this._host = null
    }

    browser._stop(this._srv)
    browser._stop(this._txt)
    browser._changed.delete(this)
  }

  // IPv4 first, and only when something changed.
  update() {
    const browser = this.browser

    if (this._host === null || this.txt === null) return

    if (this._host.count === 0) {
      if (this.last === null) return

      this.last = null

      return browser.emit('down', { name: this.name, type: browser.type })
    }

    const prev = this.last

    if (
      prev !== null &&
      prev.host === this.host &&
      prev.port === this.port &&
      prev.hostVersion === this._host.version &&
      sameTxt(prev.txt, this.txt)
    ) {
      return
    }

    const addresses = this._host.addresses()

    this.last = {
      host: this.host,
      port: this.port,
      hostVersion: this._host.version,
      txt: { ...this.txt }
    }

    browser.emit('up', {
      name: this.name,
      type: browser.type,
      host: this.host,
      addresses,
      port: this.port,
      txt: this.txt
    })
  }

  _query(rrtype, onrecord) {
    const { browser, name, type, domain } = this

    return browser._start(
      binding.queryRecord,
      this,
      onrecord,
      this._onerror,
      name,
      type,
      domain,
      rrtype
    )
  }

  // SRV rdata already carries the target host and port.
  _onsrv(add, host, port) {
    if (!add) return

    this.port = port

    if (host !== this.host) {
      if (this._host !== null) this._host.detach(this)

      this.host = host
      this._host = this.browser._lookup(host, this)
    }

    this.browser._changed.add(this)
  }

  // A changed record arrives as the new one and the removal of the old.
  _ontxt(add, txt) {
    if (!add) return

    this.txt = toTxt(txt)
    this.browser._changed.add(this)
  }

  _onerror(code, msg) {
    this.browser._onerror(code, msg)
  }
}

// RFC 6763 §6.4: keys ignore case, and only the first of a repeated key counts.
function toTxt(entries) {
  const txt = new Map()

  for (const [key, value] of entries) {
    const lower = key.toLowerCase()

    if (!txt.has(lower)) txt.set(lower, [key, value])
  }

  return Object.fromEntries(txt.values())
}

function sameTxt(a, b) {
  const keys = Object.keys(a)

  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
  )
}
