const test = require('brittle')

require('./test/check')
require('./test/advertiser')
require('./test/browser')

// brittle only prints its plan on beforeExit, which a GUI runtime never emits.
test('exit', (t) => t.pass()).then(() => Bare.emit('beforeExit'))
