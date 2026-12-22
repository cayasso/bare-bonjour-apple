const Advertiser = require('../../lib/advertiser')

Bare.on('exit', () => {
  const ad = new Advertiser({ type: '_bbtest._udp', name: 'bbtest-exit', port: 4000 })

  ad.on('error', (err) => {
    console.error('advertise error:', err.code, err.message)
  })
})
