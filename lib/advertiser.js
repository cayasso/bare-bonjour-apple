const EventEmitter = require('bare-events')
const binding = require('../binding')
const errors = require('./errors')
const { checkType, checkName, checkPort, checkTxt, checkBoolean } = require('./check')

module.exports = class Advertiser extends EventEmitter {
  constructor(opts = {}) {
    super()

    const { type, name, port, txt = {}, unique = false } = opts

    checkType(type, 'type')
    checkName(name, 'name')
    checkPort(port, 'port')
    checkTxt(txt, 'txt')
    checkBoolean(unique, 'unique')

    this.type = type
    this.name = name
    this.port = port
    this.txt = txt

    this._handle = null
    this._destroyed = false

    try {
      this._handle = binding.register(
        this,
        this._onregister,
        this._onerror,
        name,
        type,
        port,
        Object.entries(txt),
        unique
      )
    } catch (err) {
      queueMicrotask(() => this._onerror(err.code, err.message))
    }
  }

  destroy() {
    if (this._destroyed) return
    this._destroyed = true

    if (this._handle !== null) binding.close(this._handle)
  }

  [Symbol.dispose]() {
    this.destroy()
  }

  [Symbol.for('bare.inspect')]() {
    return {
      __proto__: { constructor: Advertiser },
      type: this.type,
      name: this.name,
      port: this.port,
      txt: this.txt
    }
  }

  // Called again with the new name if a conflict renames the service later on.
  _onregister(name) {
    this.name = name
    this.emit('advertise', name)
  }

  _onerror(code, msg) {
    if (this._destroyed) return

    this.emit('error', errors[code](msg))
  }
}
