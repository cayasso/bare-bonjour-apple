import { EventEmitter, EventMap } from 'bare-events'
import BonjourError from './errors'

export interface AdvertiserOptions {
  /** `_<service>._udp` or `_<service>._tcp`. */
  type: string
  /** At most 63 bytes of UTF-8. */
  name: string
  port: number
  /** String values, at most 255 bytes per `key=value` entry. */
  txt?: { [key: string]: string }
  /** Skip initial mDNS probing when the caller guarantees the name is unique. */
  unique?: boolean
}

export interface AdvertiserEventMap extends EventMap {
  /** Registered under `name`, and again whenever a conflict renames the service. */
  advertise: [name: string]
  error: [error: BonjourError]
}

export default class Advertiser extends EventEmitter<AdvertiserEventMap> {
  /** Starts advertising at once. Bad options throw. */
  constructor(opts: AdvertiserOptions)

  readonly type: string
  /** The registered name, which the system may change on a conflict. */
  readonly name: string
  readonly port: number
  readonly txt: { [key: string]: string }

  /** Stop advertising. No event fires after it. */
  destroy(): void
  [Symbol.dispose](): void
}
