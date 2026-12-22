const Advertiser = require('../../lib/advertiser')
const Browser = require('../../lib/browser')

// Leaves an advertisement, a browse and the resolves it starts to the runtime.
const ad = new Advertiser({ type: '_bbtest._udp', name: 'bbtest-live', port: 4000 })
const browser = new Browser({ type: '_bbtest._udp' })

browser.on('up', (service) => {
  if (service.name === ad.name) Bare.exit(0)
})
