const path = require('path')

module.exports = function build() {
  let signing = {}

  try {
    signing = require('./signing.json')
  } catch {}

  const { identity, provisioningProfile } = signing

  const options = { infoPlist: path.join(__dirname, 'Info.plist') }

  if (identity !== undefined) options.applicationIdentity = identity

  return {
    identifier: 'to.holepunch.bare.bonjour.apple.test',
    darwin: { ...options, sign: identity !== undefined },
    ios: { ...options, sign: provisioningProfile !== undefined, provisioningProfile }
  }
}
