declare class BonjourError extends Error {
  constructor(msg: string, fn?: Function, code?: string)

  readonly code: string
  readonly name: 'BonjourError'

  static INVALID_TYPE(msg?: string): BonjourError
  static INVALID_NAME(msg?: string): BonjourError
  static INVALID_PORT(msg?: string): BonjourError
  static INVALID_TXT(msg?: string): BonjourError
  static LOCAL_NETWORK_DENIED(msg?: string): BonjourError
  static SERVICE_UNAVAILABLE(msg?: string): BonjourError
  static ADVERTISE_FAILED(msg?: string): BonjourError
  static BROWSE_FAILED(msg?: string): BonjourError
}

export default BonjourError
