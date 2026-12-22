# bare-bonjour-apple

Bonjour (DNS-SD) bindings for Bare on macOS and iOS, on Apple's `dns_sd.h`. Most apps use it through [`bare-bonjour`](https://github.com/cayasso/bare-bonjour).

```
npm i github:cayasso/bare-bonjour-apple
```

## Usage

```js
const { Advertiser, Browser } = require('bare-bonjour-apple')

const browser = new Browser({ type: '_myapp._udp' })

browser.on('up', (service) => {
  // { name, type, host, addresses: ['192.168.1.20', 'fe80::1%en0'], port, txt: { tag: 'a1b2' } }
})

browser.on('down', (service) => {
  // { name, type }
})

browser.on('error', (err) => {
  console.error(err.code, err.message)
})

const ad = new Advertiser({ type: '_myapp._udp', name: 'a1b2c3', port: 4000, txt: { tag: 'a1b2' } })

ad.on('advertise', (name) => {
  // Registered; name is the final name
})

ad.on('error', (err) => {
  console.error(err.code, err.message)
})

ad.destroy()
browser.destroy()
```

## API

`new Advertiser({ type, name, port, txt })` and `new Browser({ type, filter })` work like the advertisements and browsers of [`bare-bonjour`](https://github.com/cayasso/bare-bonjour#api), with `type` in full, as in `_myapp._udp`. Used directly, a browser reports every address the system resolved: `bare-bonjour` adds the address checks, the limits, and suspend and resume. Errors are `BonjourError`s, also exported here; a `filter` that isn't a function throws a `TypeError`.

The first `advertise` comes once mDNSResponder has checked the name is free, which takes about a second. iOS can drop mDNSResponder across a suspend, which shows as `SERVICE_UNAVAILABLE`: destroy the objects and make new ones.

## iOS and macOS

List every type in `Info.plist` and say why the app uses the local network:

```xml
<key>NSBonjourServices</key>
<array>
  <string>_myapp._udp</string>
</array>
<key>NSLocalNetworkUsageDescription</key>
<string>Finds your other devices on this network.</string>
```

The first use shows the local network prompt. A refusal, or a type missing from `NSBonjourServices`, is `LOCAL_NETWORK_DENIED`. macOS 15 and later show the same prompt; a process run from a terminal counts as the terminal app.

## Testing

```
npm test
```

Runs the tests in an app on this Mac. To run them on an iPhone, build with `bare-make generate --platform ios --arch arm64`, `bare-make build` and `bare-make install`, put your `identity` and `provisioningProfile` in `test/signing.json`, and run `npm test -- --platform ios`. `./run-test-asan` runs them under AddressSanitizer.

## License

Apache-2.0
