const test = require('tape')
const { paymentAddressFromCommitment } = require('../utils')

test('derives the Core regtest SHRINCS payment address from its wire commitment', t => {
  const commitment = 'da39f041063a0390f5346f958350043a6a31bb9e84936f51402d5f9ba5ce93a4'
  t.equal(paymentAddressFromCommitment(commitment, { bech32: 'bcrt' }),
    'bcrt1zsadu938qehpzawkptzmdtnnn8kdtpjpvrvfyawuah9txffpuujuqnlz4a4')
  t.end()
})
