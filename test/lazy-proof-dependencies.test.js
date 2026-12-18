'use strict'

const test = require('tape')
const { SyscoinJSLib, utils } = require('..')
const manifest = require('../package.json')

test('automatic mints require a Frame policy before RPC or wallet access', async t => {
  const deps = Object.keys(require('../package-lock.json').packages)
  for (const dependency of ['eth-proof', 'eth-object', 'eth-util-lite']) {
    t.notOk(manifest.dependencies[dependency], dependency + ' is not a direct dependency')
    t.notOk(deps.some(name => name.endsWith('node_modules/' + dependency)), dependency + ' is absent from the lockfile')
  }
  let calls = 0
  const unexpected = () => { calls++; throw new Error('Unexpected access') }
  const wallet = { Signer: { getNewChangeAddress: unexpected } }
  for (const mode of [undefined, false, 'true', 1]) {
    const options = { provider: { send: unexpected }, ethtxid: '0x' + '11'.repeat(32) }
    if (mode !== undefined) options.frameDepositsOnly = mode
    const result = await utils.buildFrameEthProof(options)
    t.equal(result.message, 'Frame deposit policy required')
    try {
      await SyscoinJSLib.prototype.assetAllocationMint.call(wallet, options, {}, null)
      t.fail('expected mint rejection')
    } catch (err) {
      t.equal(err.message, 'Frame deposit policy required')
    }
  }
  t.equal(calls, 0)
})
