import { EventEmitter, EventMap } from 'bare-events'
import BonjourError from './errors'

export interface BrowserOptions {
  /** `_<service>._udp` or `_<service>._tcp`. */
  type: string
  /** Called with each name as soon as it's seen. `false` ignores the name. */
  filter?: (name: string) => unknown
}

export interface Service {
  name: string
  type: string
  host: string
  /** IPv4 first; link local IPv6 addresses carry their interface, as in `fe80::1%en0`. */
  addresses: string[]
  port: number
  txt: { [key: string]: string }
}

export interface BrowserEventMap extends EventMap {
  /** Once a service resolves, and again when its addresses, port or txt change. */
  up: [service: Service]
  /** Once the service is gone, or has no address left. */
  down: [service: Pick<Service, 'name' | 'type'>]
  error: [error: BonjourError]
}

export default class Browser extends EventEmitter<BrowserEventMap> {
  /** Starts browsing at once. A bad type throws. */
  constructor(opts: BrowserOptions)

  readonly type: string

  /** Stop browsing. No event fires after it. */
  destroy(): void
  [Symbol.dispose](): void
}
