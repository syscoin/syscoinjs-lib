const test = require('tape')
const { SyscoinJSLib, utils } = require('..')
const { BN } = utils

const NETWORK = utils.syscoinNetworks.mainnet
const ADDRESS = 'sys1qhs4tuxsp6zdqvpqhrwc9xdlyzhtsqmdvqjyz6q'
const TARGET_ASSET = '1234'
const OTHER_ASSET = '9999'

const txid = seed => seed.repeat(64).slice(0, 64)

function rawUtxo (seed, opts = {}) {
  const utxo = {
    txid: txid(seed),
    vout: opts.vout === undefined ? 0 : opts.vout,
    value: opts.value || '100000',
    confirmations: opts.confirmations === undefined ? 10 : opts.confirmations,
    path: "m/84'/57'/0'/0/0"
  }
  if (opts.assetGuid) {
    utxo.assetInfo = { assetGuid: opts.assetGuid, value: opts.assetValue || '50' }
  }
  return utxo
}

const sanitize = (utxoObj, txOpts, assetMap, excludeZeroConf) =>
  utils.sanitizeBlockbookUTXOs(ADDRESS, utxoObj, NETWORK, txOpts, assetMap, excludeZeroConf)

// Pass a sanitized result back in the way a caller would: as an explicit utxos
// argument, with the utxo objects shallow-copied so the first result is untouched.
const reSanitize = (sanitized, txOpts, assetMap, excludeZeroConf) =>
  sanitize({ utxos: sanitized.utxos.map(u => ({ ...u })), assets: sanitized.assets }, txOpts, assetMap, excludeZeroConf)

const comparable = obj => JSON.stringify({
  utxos: obj.utxos.map(u => ({
    ...u,
    value: u.value.toString(),
    assetInfo: u.assetInfo && { ...u.assetInfo, value: u.assetInfo.value.toString() }
  })),
  assets: [...obj.assets].map(([guid, meta]) => [guid, {
    ...meta,
    maxsupply: meta.maxsupply && meta.maxsupply.toString(),
    contract: meta.contract && meta.contract.toString('hex')
  }])
})

test('sanitizeBlockbookUTXOs normalizes raw Blockbook UTXOs', t => {
  const sanitized = sanitize({ utxos: [rawUtxo('a')] })

  t.equal(sanitized.utxos.length, 1, 'keeps the utxo')
  t.equal(sanitized.utxos[0].txId, txid('a'), 'maps txid to txId')
  t.ok(BN.isBN(sanitized.utxos[0].value), 'converts value to BN')
  t.equal(sanitized.utxos[0].type, 'BECH32', 'derives the address type')
  t.end()
})

test('WIF fee hints bind only to native inputs at the selected P2PKH address', t => {
  const base58 = version => utils.bitcoinjs.address.toBase58Check(Buffer.alloc(20, 1), version)
  const address = base58(NETWORK.pubKeyHash)
  const utxos = [
    { ...rawUtxo('a'), address, p2pkhCompressed: true },
    { ...rawUtxo('b', { assetGuid: TARGET_ASSET }), address },
    { ...rawUtxo('c'), address: base58(NETWORK.scriptHash) }
  ]
  const opts = { p2pkhFunding: { address, compressed: false } }
  const result = sanitize({ utxos }, opts)
  t.deepEqual(result.utxos.map(input => input.p2pkhCompressed), [false, undefined, undefined])
  t.equal(result.utxos[0].type, 'LEGACY')
  t.equal(reSanitize(result).utxos[0].p2pkhCompressed, undefined)
  opts.p2pkhFunding.address = utxos[2].address
  t.equal(sanitize({ utxos }, opts).utxos[2].p2pkhCompressed, undefined)
  t.end()
})

test('classifies only Syscoin v2 32-byte payment programs as P2MR', t => {
  const program = Buffer.alloc(32, 0x42)
  const payment = utils.bitcoinjs.address.toBech32(program, 2, NETWORK.bech32)
  const ordinary = utils.bitcoinjs.address.toBech32(program, 1, NETWORK.bech32)
  const raw = rawUtxo('e')
  const p2mr = utils.sanitizeBlockbookUTXOs(payment, { utxos: [{ ...raw }] }, NETWORK)
  t.equal(p2mr.utxos[0].type, 'P2MR')
  t.equal(utils.sanitizeBlockbookUTXOs(payment, p2mr, NETWORK).utxos[0].type, 'P2MR', 'classification survives repeated sanitization')
  t.equal(utils.sanitizeBlockbookUTXOs(ordinary, { utxos: [{ ...raw }] }, NETWORK).utxos[0].type, 'BECH32')
  t.equal(utils.sanitizeBlockbookUTXOs(payment.toUpperCase(), { utxos: [{ ...raw }] }, NETWORK).utxos[0].type, 'P2MR')
  const bitcoin = utils.bitcoinjs.networks.bitcoin
  const futureBitcoin = utils.bitcoinjs.address.toBech32(program, 2, bitcoin.bech32)
  t.equal(utils.sanitizeBlockbookUTXOs(futureBitcoin, { utxos: [{ ...raw }] }, bitcoin).utxos[0].type, 'BECH32')
  t.end()
})

test('bcrt fee classification uses the selected genesis and witness program', t => {
  const bitcoin = utils.bitcoinjs.networks.regtest
  const syscoin = { ...bitcoin, hashGenesisBlock: '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194' }
  const classify = (network, version, bytes) => {
    const address = utils.bitcoinjs.address.toBech32(Buffer.alloc(bytes, 1), version, 'bcrt')
    return utils.sanitizeBlockbookUTXOs(address, { utxos: [rawUtxo('d')] }, network).utxos[0].type
  }
  t.equal(classify(syscoin, 2, 32), 'P2MR')
  t.equal(classify(bitcoin, 2, 32), 'BECH32')
  t.equal(classify({ ...bitcoin, hashGenesisBlock: '00'.repeat(32) }, 2, 32), 'BECH32')
  t.equal(classify(syscoin, 2, 20), 'BECH32')
  t.equal(classify(syscoin, 1, 32), 'BECH32')
  t.end()
})

test('payment builder quotes the complete P2MR input, recipient and change', async t => {
  const address = byte => utils.bitcoinjs.address.toBech32(Buffer.alloc(32, byte), 2, NETWORK.bech32)
  const builder = new SyscoinJSLib(null, null, NETWORK)
  const input = rawUtxo('e')
  const { psbt, fee } = await builder.createTransaction(
    { rbf: true }, address(1), [{ address: address(2), value: new BN(10000) }],
    new BN(3), address(1), { utxos: [input] }
  )
  t.deepEqual(psbt.txOutputs.map(out => out.address), [address(2), address(1)])
  t.equal(fee.toNumber(), 2137 * 3)
  t.equal(BigInt(input.value) - psbt.txOutputs.reduce((sum, out) => sum + out.value, 0n), BigInt(fee.toNumber()))
  t.end()
})

test('known regtest SHRINCS payments quote the stateless witness only for the selected account', async t => {
  const genesis = '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194'
  const network = { ...utils.bitcoinjs.networks.regtest, hashGenesisBlock: genesis }
  const address = byte => utils.bitcoinjs.address.toBech32(Buffer.alloc(32, byte), 2, 'bcrt')
  const owned = address(1)
  const other = address(2)
  const quote = async (regtestShrincsPaymentAddress, fundingAddress) => {
    const builder = new SyscoinJSLib(null, null, network)
    return builder.createTransaction({ rbf: true, regtestShrincsPaymentAddress }, owned,
      [{ address: other, value: new BN(10000) }], new BN(3), fundingAddress, { utxos: [rawUtxo('e')] })
  }
  t.equal((await quote(owned, owned)).fee.toNumber(), 1622 * 3)
  t.equal((await quote(undefined, owned)).fee.toNumber(), 2137 * 3)
  t.equal((await quote(other, owned)).fee.toNumber(), 2137 * 3)
  const child = address(3)
  const set = { regtestShrincsPaymentAddresses: [owned, child] }
  const rows = { utxos: [owned, child, other].map((addr, i) => ({ ...rawUtxo(String(i + 1)), address: addr })) }
  t.deepEqual(utils.sanitizeBlockbookUTXOs(null, rows, network, set).utxos.map(u => u.type),
    ['P2MR_SHRINCS_STATELESS', 'P2MR_SHRINCS_STATELESS', 'P2MR'])
  t.throws(() => utils.sanitizeBlockbookUTXOs(null, rows, network, { regtestShrincsPaymentAddresses: [owned, 'bad'] }))
  const options = { regtestShrincsPaymentAddress: owned }
  const raw = { ...rawUtxo('b'), type: 'P2MR_SHRINCS_STATELESS' }
  const twice = utils.sanitizeBlockbookUTXOs(owned, { utxos: [raw] }, network, options)
  t.equal(twice.utxos[0].type, 'P2MR_SHRINCS_STATELESS')
  t.equal(utils.sanitizeBlockbookUTXOs(owned, twice, network).utxos[0].type, 'P2MR')
  t.equal(utils.sanitizeBlockbookUTXOs(owned, twice, { ...network, hashGenesisBlock: '00'.repeat(32) }, options).utxos[0].type, 'BECH32')
  t.end()
})

test('active SHRINCS fee templates follow the exact selected Syscoin network, tip and owned address', t => {
  const profiles = [
    ['sys', 'main', '0000022642db0346b6e01c2a397471f4f12e65d4f4251ec96c1f85367a61a7ab'],
    ['tsys', 'test', '0000066e1a6b9cfeac8295dce0cc8d9170690a74bc4878cf8a0b412554f5c222'],
    ['bcrt', 'regtest', '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194']
  ]
  for (const [bech32, chain, genesisHash] of profiles) {
    const network = { ...NETWORK, bech32, hashGenesisBlock: genesisHash }
    const own = utils.bitcoinjs.address.toBech32(Buffer.alloc(32, 1), 2, bech32)
    const other = utils.bitcoinjs.address.toBech32(Buffer.alloc(32, 2), 2, bech32)
    const p2mr = { genesisHash, nextBlockHeight: 20, preparationActive: true, shrincsPaymentActive: true, paymentSignatureSuite: 'shrincs-sha256-v1' }
    const status = { backend: { chain, blocks: 19, p2mr } }
    const rows = () => ({ utxos: [own, other].map((address, i) => ({ ...rawUtxo(String(i + 1)), address })) })
    const classify = (current, addresses = [own], selected = network) => utils.sanitizeBlockbookUTXOs(null, rows(), selected, { shrincsPayment: { status: current, addresses } }).utxos.map(u => u.type)
    t.deepEqual(classify(status), ['P2MR_SHRINCS_STATELESS', 'P2MR'], chain)
    t.throws(() => classify({ ...status.backend, blocks: 20 }), /mismatched/)
    t.throws(() => classify({ ...status.backend, p2mr: { ...p2mr, paymentSignatureSuite: 'unknown' } }), /mismatched/)
    t.throws(() => classify({ ...status.backend, p2mr: { ...p2mr, shrincsPaymentActive: false } }), /mismatched/)
    t.throws(() => classify({ ...status.backend, p2mr: { ...p2mr, genesisHash: '00'.repeat(32) } }), /mismatched/)
    t.throws(() => classify(status, ['malformed']))
    t.throws(() => classify(status, [own], { ...network, hashGenesisBlock: '00'.repeat(32) }), /mismatched/)
  }
  t.end()
})

test('sanitizeBlockbookUTXOs is idempotent for already-sanitized UTXOs', t => {
  const once = sanitize({ utxos: [rawUtxo('a')] })
  const twice = reSanitize(once)

  t.equal(twice.utxos.length, 1, 'does not drop the utxo')
  t.equal(twice.utxos[0].txId, txid('a'), 'preserves txId instead of reading undefined utxo.txid')
  t.ok(BN.isBN(twice.utxos[0].value), 'keeps value a BN')
  t.equal(comparable(once), comparable(twice), 'second pass equals the first')
  t.end()
})

test('sanitizeBlockbookUTXOs normalizes a mixed sanitized/raw list', t => {
  const once = sanitize({ utxos: [rawUtxo('a')] })
  const mixed = sanitize({ utxos: [once.utxos[0], rawUtxo('b')] })

  t.equal(mixed.utxos.length, 2, 'keeps both utxos')
  t.ok(mixed.utxos.every(u => typeof u.txId === 'string' && u.txId.length === 64), 'every entry has a txId')
  t.ok(mixed.utxos.every(u => BN.isBN(u.value)), 'every entry has a BN value')
  t.end()
})

test('sanitizeBlockbookUTXOs normalizes a mixed list in raw-first order', t => {
  const once = sanitize({ utxos: [rawUtxo('a')] })
  const mixed = sanitize({ utxos: [rawUtxo('b'), once.utxos[0]] })

  t.equal(mixed.utxos.length, 2, 'keeps both utxos')
  t.equal(mixed.utxos[0].txId, txid('b'), 'normalizes the leading raw entry')
  t.equal(mixed.utxos[1].txId, txid('a'), 'preserves the trailing sanitized entry')
  t.ok(mixed.utxos.every(u => BN.isBN(u.value)), 'every entry has a BN value')
  t.end()
})

test('sanitizeBlockbookUTXOs handles partial and empty inputs', t => {
  const empty = sanitize({ utxos: [] })
  t.equal(empty.utxos.length, 0, 'empty utxos array yields no utxos')
  t.equal(empty.assets.size, 0, 'empty utxos array yields no assets')

  const noUtxosKey = sanitize({})
  t.equal(noUtxosKey.utxos.length, 0, 'missing utxos key is tolerated')

  const reEmpty = reSanitize(empty)
  t.equal(reEmpty.utxos.length, 0, 're-sanitizing an empty result stays empty')

  const bareArray = sanitize([rawUtxo('a')])
  t.equal(bareArray.utxos.length, 1, 'accepts a bare array of raw utxos')
  t.equal(bareArray.utxos[0].txId, txid('a'), 'normalizes a bare array entry')
  t.end()
})

test('sanitizeBlockbookUTXOs applies excludeZeroConf to every entry', t => {
  const confirmed = sanitize({ utxos: [rawUtxo('a')] })
  const mixed = sanitize(
    { utxos: [confirmed.utxos[0], rawUtxo('b', { confirmations: 0 })] },
    null, null, true
  )

  t.equal(mixed.utxos.length, 1, 'filters the zero-conf entry behind a sanitized one')
  t.equal(mixed.utxos[0].txId, txid('a'), 'keeps the confirmed entry')

  const sanitizedZeroConf = sanitize({ utxos: [rawUtxo('b', { confirmations: 0 })] })
  t.equal(sanitizedZeroConf.utxos.length, 1, 'zero-conf survives when the policy is off')
  const refiltered = reSanitize(sanitizedZeroConf, null, null, true)
  t.equal(refiltered.utxos.length, 0, 'an already-sanitized zero-conf utxo is still filtered')
  t.end()
})

test('sanitizeBlockbookUTXOs applies the asset whitelist to every entry', t => {
  const plain = sanitize({ utxos: [rawUtxo('a')] })
  const txOpts = { rbf: false, assetWhiteList: new Map([[OTHER_ASSET, {}]]) }

  const mixed = sanitize(
    { utxos: [plain.utxos[0], rawUtxo('b', { assetGuid: TARGET_ASSET })] },
    txOpts, null, false
  )
  t.equal(mixed.utxos.length, 1, 'filters the non-whitelisted asset utxo behind a sanitized one')
  t.equal(mixed.utxos[0].txId, txid('a'), 'keeps the plain SYS entry')

  const assetSanitized = sanitize({ utxos: [rawUtxo('b', { assetGuid: TARGET_ASSET })] })
  t.equal(assetSanitized.utxos.length, 1, 'asset utxo survives with no whitelist')
  const refiltered = reSanitize(assetSanitized, txOpts, null, false)
  t.equal(refiltered.utxos.length, 0, 'an already-sanitized asset utxo is still whitelist-filtered')
  t.end()
})

test('sanitizeBlockbookUTXOs preserves legacy asset metadata across passes', t => {
  const legacy = {
    utxos: [rawUtxo('a', { assetGuid: TARGET_ASSET })],
    assets: [{ assetGuid: TARGET_ASSET, maxSupply: '100000000000', decimals: 8 }]
  }
  const assetMap = new Map([[TARGET_ASSET, {}]])

  const once = sanitize(legacy, {}, assetMap, false)
  const twice = reSanitize(once, {}, assetMap, false)

  t.ok(twice.assets.has(TARGET_ASSET), 'keeps the asset entry keyed by guid')
  t.equal(twice.assets.get(TARGET_ASSET).maxsupply.toString(), '100000000000', 'keeps maxsupply')
  t.equal(twice.assets.get(TARGET_ASSET).precision, 8, 'keeps precision')
  t.equal(twice.utxos.length, 1, 'keeps the asset utxo')
  t.equal(comparable(once), comparable(twice), 'second pass equals the first')
  t.end()
})

test('sanitizeBlockbookUTXOs re-sanitizes modern asset UTXOs with no legacy assets collection', t => {
  const assetMap = new Map([[TARGET_ASSET, {}]])
  const once = sanitize({ utxos: [rawUtxo('a', { assetGuid: TARGET_ASSET })] }, {}, assetMap, false)
  const twice = reSanitize(once, {}, assetMap, false)

  t.equal(twice.utxos.length, 1, 'keeps the modern asset utxo')
  t.equal(twice.utxos[0].assetInfo.assetGuid, TARGET_ASSET, 'keeps the asset guid')
  t.ok(BN.isBN(twice.utxos[0].assetInfo.value), 'keeps the asset value a BN')
  t.equal(twice.utxos[0].assetInfo.value.toString(), '50', 'keeps the asset amount')
  t.end()
})

test('sanitizeBlockbookUTXOs accepts a new raw asset beside a nonempty sanitized assets Map', t => {
  const bothAssets = new Map([[TARGET_ASSET, {}], [OTHER_ASSET, {}]])
  const once = sanitize(
    { utxos: [rawUtxo('a', { assetGuid: TARGET_ASSET })] },
    {},
    bothAssets,
    false
  )
  const mixed = sanitize(
    {
      utxos: [once.utxos[0], rawUtxo('b', { assetGuid: OTHER_ASSET })],
      assets: once.assets
    },
    {},
    bothAssets,
    false
  )

  t.equal(mixed.utxos.length, 2, 'keeps both the sanitized and newly appended raw asset UTXOs')
  t.deepEqual(
    mixed.utxos.map(u => u.assetInfo.assetGuid),
    [TARGET_ASSET, OTHER_ASSET],
    'keeps both asset GUIDs'
  )
  t.ok(mixed.assets.has(TARGET_ASSET), 'keeps the existing sanitized asset metadata')
  t.ok(mixed.assets.has(OTHER_ASSET), 'adds metadata for the newly encountered modern asset')
  t.end()
})

test('witness inputs and outputs survive PSBT serialization above the safe Number range', async t => {
  const builder = new SyscoinJSLib(null, null, NETWORK)
  const address = utils.bitcoinjs.address.toBech32(Buffer.alloc(20, 3), 0, NETWORK.bech32)
  const input = rawUtxo('d', { value: '9007199255740993' })
  const recipient = new BN('9007199254740993')
  const { psbt, fee } = await builder.createTransaction({ rbf: true }, address, [{ address, value: recipient }],
    new BN(2), address, { utxos: [input] })
  const roundtrip = utils.bitcoinjs.Psbt.fromBase64(psbt.toBase64(), { network: NETWORK })
  t.equal(roundtrip.data.inputs[0].witnessUtxo.value, 9007199255740993n)
  t.equal(roundtrip.txOutputs[0].value, 9007199254740993n)
  t.equal(roundtrip.txOutputs[1].value + BigInt(fee.toString()), 1000000n)
  t.end()
})
