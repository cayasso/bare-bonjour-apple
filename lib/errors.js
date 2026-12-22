// The same in every bare-bonjour package.
module.exports = class BonjourError extends Error {
  constructor(msg, fn = BonjourError, code = fn.name) {
    super(`${code}: ${msg}`)
    this.code = code

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, fn)
    }
  }

  get name() {
    return 'BonjourError'
  }

  static INVALID_TYPE(msg = 'Type must be _<service>._udp or _<service>._tcp') {
    return new BonjourError(msg, BonjourError.INVALID_TYPE)
  }

  static INVALID_NAME(msg = 'Name must be 1 to 63 bytes of UTF-8') {
    return new BonjourError(msg, BonjourError.INVALID_NAME)
  }

  static INVALID_PORT(msg = 'Port must be an integer from 1 to 65535') {
    return new BonjourError(msg, BonjourError.INVALID_PORT)
  }

  static INVALID_TXT(msg = 'TXT must map ASCII keys to strings of at most 255 bytes as key=value') {
    return new BonjourError(msg, BonjourError.INVALID_TXT)
  }

  static LOCAL_NETWORK_DENIED(msg = 'Local network access was denied') {
    return new BonjourError(msg, BonjourError.LOCAL_NETWORK_DENIED)
  }

  // The system's mDNS service is missing or gone, as when mDNSResponder dies
  // across an iOS suspend or Android has no NSD service. Make new objects.
  static SERVICE_UNAVAILABLE(msg = 'The system mDNS service is unavailable') {
    return new BonjourError(msg, BonjourError.SERVICE_UNAVAILABLE)
  }

  static ADVERTISE_FAILED(msg = 'The service could not be advertised') {
    return new BonjourError(msg, BonjourError.ADVERTISE_FAILED)
  }

  static BROWSE_FAILED(msg = 'Browsing for services failed') {
    return new BonjourError(msg, BonjourError.BROWSE_FAILED)
  }
}
