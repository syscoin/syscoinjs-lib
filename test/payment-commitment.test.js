const test = require('tape')
const { paymentAddressFromCommitment } = require('../utils')

test('derives the Core regtest SLH payment address from its wire commitment', t => {
  const commitment = '62690d4c9a4e9576a8f14a0ed23c2905f838358c31bceb0a2c140cfcd1d1185a'
  t.equal(paymentAddressFromCommitment(commitment, { bech32: 'bcrt' }),
    'bcrt1z5dvzzgykc49xhtu3hwvqmra5gp7qxq645gzl64fvg2urrf73v2tqn9pwue')
  t.end()
})
