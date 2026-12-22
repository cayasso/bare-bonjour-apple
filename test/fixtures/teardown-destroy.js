const Advertiser = require('../../lib/advertiser')
const Browser = require('../../lib/browser')

const ad = new Advertiser({ type: '_bbtest._udp', name: 'bbtest-destroy', port: 4000 })
const browser = new Browser({ type: '_bbtest._udp' })

Bare.on('exit', () => {
  ad.destroy()
  browser.destroy()
})

ad.on('advertise', () => Bare.exit(0))
