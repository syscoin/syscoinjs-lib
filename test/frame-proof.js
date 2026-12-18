'use strict'

const test = require('tape')
const { keccak256, id, encodeRlp, toBeHex, toQuantity } = require('ethers')
const { SyscoinJSLib, utils } = require('..')

const vault = '0x28bd37c0926575f2568ea8f297c0745ef16174ab'
const sender = '0x' + '22'.repeat(20)
const payer = '0x' + '77'.repeat(20)
const commitment = '33'.repeat(32)
const uint = n => n === 0 ? '0x' : toBeHex(n)
const typed = fields => '0x06' + encodeRlp(fields).slice(2)
const hash = fields => keccak256(encodeRlp(fields))

// For the three RLP keys 80, 01, 02 the entire tree is known in advance.
// This fixture independently computes both roots and the proof at index 2.
function threeLeaves (values) {
  const root = Array(17).fill('0x')
  const branch = Array(17).fill('0x')
  const leaf = ['0x20', values[2]]
  branch[1] = hash(['0x20', values[1]])
  branch[2] = hash(leaf)
  root[0] = hash(branch)
  root[8] = hash(['0x30', values[0]])
  return { root: hash(root), proof: encodeRlp([root, branch, leaf]).slice(2) }
}

function fixture (adjust = () => {}) {
  const witness = '0x01020304'
  const claim = '0x' + '44'.repeat(64)
  const value = toBeHex(10n ** 18n)
  const data = '0xbb456cb8' + toBeHex(value, 32).slice(2) + '00'.repeat(64) + commitment
  const gas = [uint(100000), uint(10000)]
  const frames = [
    [uint(3), uint(0), '0x', [gas[0], uint(0)], '0x', claim + witness.slice(2)],
    [uint(1), uint(2), '0x', gas, '0x', '0x1234'],
    [uint(1), uint(1), payer, gas, '0x', '0x5678'],
    [uint(2), uint(0), '0x', gas, '0x', '0xabcd'],
    [uint(2), uint(0), vault, gas, value, data]
  ]
  const event = {
    address: vault,
    topics: [id('TokenFreezeP2MR(uint64,address,uint256,bytes32)'), toBeHex(123456, 32), toBeHex(sender, 32)],
    data: toBeHex(100000000, 32) + commitment
  }
  const results = frames.map((frame, i) => ({
    status: '0x1', gasUsed: { execution: toQuantity(i === 0 ? 100000 : 20000), state: '0x0' }, logs: []
  }))
  results[3].logs.push({ address: sender, topics: [], data: '0x1234' })
  results[4].logs.push(event)
  adjust({ frames, results, event })

  const fields = entries => [uint(5700), [], uint(7), sender, entries, [uint(1000000), uint(1)], []]
  const signing = [frames[0].slice(0, 5).concat([[claim, uint(4)]]), ...frames.slice(1)]
  const signingHash = keccak256(typed(fields(signing)))
  const txID = keccak256(typed([signingHash, keccak256(keccak256(witness))]))
  const raw = typed(fields(frames))
  const journal = typed([uint(300000), payer, results.map(r => [
    uint(Number(r.status)), [uint(Number(r.gasUsed.execution)), '0x'], r.logs.map(l => [l.address, l.topics, l.data])
  ])])
  const bloom = '0x' + '00'.repeat(256)
  const regular = gas => encodeRlp([uint(1), uint(gas), bloom, []])
  const siblings = [
    '0xdf800282520894010000000000000000000000000000000000000080801b0102',
    '0x02e48216440101028252089401000000000000000000000000000000000000008080c0010201'
  ]
  const tx = threeLeaves([...siblings, raw])
  const rc = threeLeaves([regular(21000), '0x02' + regular(42000).slice(2), journal])
  const fixed = '0x' + 'aa'.repeat(32)
  const block = {
    parentHash: fixed,
    sha3Uncles: fixed,
    miner: sender,
    stateRoot: fixed,
    transactionsRoot: tx.root,
    receiptsRoot: rc.root,
    logsBloom: bloom,
    difficulty: '0x0',
    number: '0x1',
    gasLimit: '0x989680',
    gasUsed: toQuantity(300000),
    timestamp: '0x2',
    extraData: '0x',
    mixHash: fixed,
    nonce: '0x' + '00'.repeat(8),
    baseFeePerGas: '0x1'
  }
  block.hash = hash([fixed, fixed, sender, fixed, tx.root, rc.root, bloom, '0x', uint(1), uint(10000000),
    uint(300000), uint(2), '0x', fixed, block.nonce, uint(1)])
  const meta = i => ({ blockNumber: block.number, blockHash: block.hash, transactionIndex: toQuantity(i) })
  block.transactions = [...siblings, raw].map((raw, i) => ({
    ...meta(i), from: sender, hash: i === 2 ? txID : keccak256(raw), type: ['0x0', '0x2', '0x6'][i], raw
  }))
  const receipts = block.transactions.map((t, i) => ({
    ...meta(i),
    type: t.type,
    transactionHash: t.hash,
    cumulativeGasUsed: toQuantity([21000, 42000, 300000][i]),
    logsBloom: bloom,
    logs: [],
    status: '0x1'
  }))
  const logs = results.flatMap(r => r.logs)
  logs.forEach((l, i) => Object.assign(l, meta(2), { transactionHash: txID, logIndex: toQuantity(i), removed: false }))
  Object.assign(receipts[2], {
    from: sender,
    payer,
    logs: JSON.parse(JSON.stringify(logs)),
    frameReceipts: results,
    status: results.every(r => r.status === '0x1') ? '0x1' : '0x0'
  })
  const calls = []
  const provider = {
    async send (method, params) {
      calls.push([method, params])
      if (method === 'eth_chainId') return '0x1644'
      if (method === 'eth_getTransactionReceipt') return receipts[2]
      if (method === 'eth_getBlockByNumber') return block
      if (method === 'eth_getBlockReceipts') return receipts
      throw new Error('Unexpected RPC method')
    }
  }
  const network = utils.syscoinNetworks.testnet
  const expectedPayment = {
    commitment,
    freezer: sender,
    assetGuid: '123456',
    amount: '100000000',
    destination: utils.paymentAddressFromCommitment(commitment, network)
  }
  const opts = { network, expectedPayment, provider, frameDepositsOnly: true, ethtxid: txID }
  return { opts, block, receipts, tx, rc, txID, signingHash, raw, journal, calls }
}

test('Frame mint binds both proofs, transaction ID and payment at the same index', async t => {
  const v = fixture()
  const decoded = utils.decodeFrameTransaction(v.raw)
  t.equal(decoded.hash, v.txID)
  t.equal(decoded.signingHash, v.signingHash)
  t.notEqual(v.txID, keccak256(v.raw))
  t.notEqual(v.txID, keccak256('0x' + v.raw.slice(4)))
  t.equal(decoded.sender, sender)
  t.equal(utils.validateFrameReceipts(decoded, v.receipts[2].frameReceipts), true)
  const proof = await utils.buildFrameEthProof(v.opts)
  t.deepEqual(proof, {
    ethtxid: v.txID.slice(2),
    blockhash: v.block.hash.slice(2),
    blocknumber: 1,
    txpath: '02',
    txroot: v.tx.root.slice(2),
    txparentnodes: v.tx.proof,
    txvalue: v.raw.slice(4),
    receiptroot: v.rc.root.slice(2),
    receiptparentnodes: v.rc.proof,
    receiptvalue: v.journal.slice(4),
    paymentCommitment: commitment,
    amount: '100000000',
    assetguid: '123456',
    destinationaddress: v.opts.expectedPayment.destination
  })
  t.deepEqual(v.calls, [
    ['eth_chainId', []], ['eth_getTransactionReceipt', [v.txID]], ['eth_getBlockByNumber', ['0x1', true]],
    ['eth_getBlockReceipts', [{ blockHash: v.block.hash, requireCanonical: true }]]
  ])
  t.deepEqual(await utils.buildFrameEthProof({ ...v.opts, ethtxid: v.txID.slice(2) }), proof)
  const pending = fixture()
  pending.opts.expectedPayment.amount = '1'
  const result = utils.buildFrameEthProof(pending.opts)
  pending.opts.expectedPayment.amount = '100000000'
  t.ok(await result instanceof Error, 'a later edit cannot replace the requested payment')
  const unrelated = fixture(({ results }) => { results[3].status = '0x0'; results[3].logs = [] })
  t.equal((await utils.buildFrameEthProof(unrelated.opts)).ethtxid, v.txID.slice(2))
})

test('Core rejects the old vault event even with a valid Frame payment', async t => {
  const oldTopic = id('TokenFreeze(uint64,address,uint256,string)')
  const mixed = address => fixture(({ results, event }) => {
    results[4].logs.push({ ...event, address, topics: [oldTopic, ...event.topics.slice(1)] })
  })
  const rejected = mixed(vault)
  t.equal((await utils.buildFrameEthProof(rejected.opts)).message, 'Unexpected legacy deposit')
  const unrelated = mixed(sender)
  t.equal((await utils.buildFrameEthProof(unrelated.opts)).ethtxid, unrelated.txID.slice(2))
})

test('Frame deposit checks apply even when the roots match the supplied records', async t => {
  const cases = {
    'wrong target': x => { x.frames[4][2] = payer },
    'extra call': x => { x.frames[3][2] = vault },
    'wrong mode': x => { x.frames[4][0] = '0x'; x.frames[4][4] = '0x' },
    'wrong frame': x => { x.results[3].logs.push(x.results[4].logs.pop()) },
    'duplicate event': x => { x.results[4].logs.push({ ...x.event }) },
    'no event': x => { x.results[4].logs = [] },
    'failed frame': x => { x.results[4].status = '0x0' },
    'skipped frame': x => { x.results[4].status = '0x2' },
    'payer as freezer': x => { x.event.topics[2] = toBeHex(payer, 32) },
    'wrong asset': x => { x.event.topics[1] = toBeHex(1, 32) },
    'wrong amount': x => { x.event.data = toBeHex(1, 32) + commitment },
    'wrong call value': x => { x.frames[4][4] = uint(1) },
    'wrong commitment': x => { x.event.data = x.event.data.slice(0, -2) + '00' },
    'wrong selector': x => { x.frames[4][5] = '0x00' + x.frames[4][5].slice(4) },
    'trailing calldata': x => { x.frames[4][5] += '00' }
  }
  for (const [label, edit] of Object.entries(cases)) {
    const result = await utils.buildFrameEthProof(fixture(edit).opts)
    t.ok(result instanceof Error, label)
  }
})

test('Frame mode rejects legacy, mixed-block inconsistencies and substituted payments without fallback', async t => {
  const cases = {
    'wrong network': v => { v.opts.network = utils.syscoinNetworks.mainnet },
    'wrong header': v => { v.block.timestamp = '0x3' },
    'missing expected transfer': v => { v.opts.expectedPayment = undefined },
    'wrong recipient': v => { v.opts.expectedPayment.destination = sender },
    'wrong signer': v => { v.opts.expectedPayment.freezer = payer },
    'wrong target hash': v => { v.opts.ethtxid = keccak256(v.raw) },
    'wrong sibling hash': v => { v.block.transactions[1].hash = v.txID },
    'wrong sibling raw': v => { v.block.transactions[0].raw += '00' },
    'wrong witness': v => { v.block.transactions[2].raw = v.raw.replace('01020304', '01020305') },
    'receipt root mismatch': v => { v.receipts[0].status = '0x0' },
    'stale status': v => { v.receipts[2].status = '0x0' },
    'mismatched index': v => { v.receipts[2].transactionIndex = '0x1' },
    'reordered logs': v => { v.receipts[2].logs.reverse() },
    'inconsistent flat log': v => { v.receipts[2].logs[1].address = sender },
    'removed log': v => { v.receipts[2].logs[1].removed = true },
    'old envelope': v => { v.receipts[2].type = '0x2' },
    'malformed policy': v => { v.opts.frameDepositsOnly = 'true' }
  }
  for (const [label, edit] of Object.entries(cases)) {
    const v = fixture()
    edit(v)
    t.ok(await utils.buildFrameEthProof(v.opts) instanceof Error, label)
  }
  const v = fixture()
  const client = new SyscoinJSLib(null, undefined, v.opts.network)
  const rejected = await client.assetAllocationMint(v.opts, {}, new Map()).catch(e => e)
  t.match(rejected.message, /derived asset map/)
})

const erc20 = { assetAddr: '0x' + '66'.repeat(20), tokenId: '0', rawValue: '1000000', assetGuid: '42', amount: '100000000' }
const erc721 = { ...erc20, tokenId: '123', rawValue: '1', assetGuid: '30064771114', amount: '1' }
const erc1155 = { ...erc721, rawValue: '5', amount: '5' }

function tokenFixture (token, adjust) {
  const v = fixture(x => {
    const call = x.frames[4]
    call[4] = '0x'
    call[5] = '0xbb456cb8' + toBeHex(token.rawValue, 32).slice(2) +
      toBeHex(token.assetAddr, 32).slice(2) + toBeHex(token.tokenId, 32).slice(2) + commitment
    x.event.topics[1] = toBeHex(token.assetGuid, 32)
    x.event.data = toBeHex(token.amount, 32) + commitment
    if (adjust) adjust(x)
  })
  Object.assign(v.opts.expectedPayment, token)
  return v
}

test('Frame token mints use the vault GUID and amount at the P2MR destination', async t => {
  const { bufferUtils } = require('syscointx-js')
  const large = { ...erc1155, tokenId: ((1n << 256n) - 1n).toString(), assetGuid: ((1n << 63n) + 42n).toString() }
  for (const token of [erc20, erc721, erc1155, large]) {
    const { opts, txID } = tokenFixture(token)
    const proof = await utils.buildFrameEthProof(opts)
    t.equal(proof.ethtxid, txID.slice(2))
    t.equal(proof.assetguid, token.assetGuid)
    t.equal(proof.amount, token.amount)
    const address = opts.expectedPayment.destination
    t.equal(proof.destinationaddress, address)

    const client = new SyscoinJSLib(null, undefined, opts.network)
    const funding = { address, txid: 'aa'.repeat(32), vout: 0, confirmations: 1, value: '10000000' }
    const { psbt } = await client.assetAllocationMint(opts, {}, undefined, address, new utils.BN(10), address,
      { assets: [], utxos: [funding] })
    const tx = utils.bitcoinjs.Transaction.fromBuffer(psbt.data.globalMap.unsignedTx.toBuffer())
    t.equal(tx.version, 140)
    const data = utils.bitcoinjs.script.decompile(tx.outs.find(o => o.script[0] === 106).script)[1]
    const { allocation } = bufferUtils.deserializeMintSyscoin(Buffer.from(data))
    t.equal(allocation.length, 1)
    t.equal(allocation[0].assetGuid, token.assetGuid)
    t.equal(allocation[0].values[0].value.toString(10), token.amount)
    const out = tx.outs[Number(allocation[0].values[0].n)]
    t.equal(utils.bitcoinjs.address.fromOutputScript(out.script, opts.network), address)
  }
})

test('A Frame vault event alone cannot authorize an unspecified or different token transfer', async t => {
  const old = tokenFixture(erc20)
  old.opts.expectedPayment = fixture().opts.expectedPayment
  t.ok(await utils.buildFrameEthProof(old.opts) instanceof Error, 'native-only dapp cannot claim a token')
  const stale = tokenFixture(erc721)
  stale.opts.expectedPayment.tokenId = '7'
  const pending = utils.buildFrameEthProof(stale.opts)
  stale.opts.expectedPayment.tokenId = '123'
  t.ok(await pending instanceof Error, 'a later edit cannot replace the requested token ID')
  const missing = tokenFixture(erc20)
  for (const field of ['assetAddr', 'tokenId', 'rawValue']) delete missing.opts.expectedPayment[field]
  t.ok(await utils.buildFrameEthProof(missing.opts) instanceof Error, 'matching event fields alone are insufficient')
  const cases = {
    'wrong token contract': { assetAddr: sender },
    'missing address': { assetAddr: undefined },
    'missing token ID': { tokenId: undefined },
    'missing raw units': { rawValue: undefined },
    'missing amount': { amount: undefined },
    'missing GUID': { assetGuid: undefined },
    'wrong ID': { tokenId: '7' },
    'wrong raw units': { rawValue: '6' },
    'noncanonical ID': { tokenId: '0123' },
    'oversized ID': { tokenId: (1n << 256n).toString() },
    'numeric raw units': { rawValue: 5 },
    'wrong event amount': { amount: '6' },
    'wrong event GUID': { assetGuid: '30064771115' },
    'wrong freezer': { freezer: payer }
  }
  for (const [label, edit] of Object.entries(cases)) {
    const { opts } = tokenFixture(erc1155)
    Object.assign(opts.expectedPayment, edit)
    t.ok(await utils.buildFrameEthProof(opts) instanceof Error, label)
  }
  const native = fixture()
  Object.assign(native.opts.expectedPayment, { assetAddr: erc20.assetAddr, tokenId: '0', rawValue: erc20.rawValue })
  t.ok(await utils.buildFrameEthProof(native.opts) instanceof Error, 'token request cannot accept native SYS')
})

test('Frame token deposit constraints hold with matching roots and expected fields', async t => {
  const cases = {
    'zero contract': { assetAddr: toBeHex(0, 20) },
    'zero raw units': { rawValue: '0' },
    'zero event amount': { amount: '0' },
    'oversized event amount': { amount: '1000000000000000000' },
    'native GUID': { assetGuid: '123456' },
    'zero asset ID': { assetGuid: '0' },
    'reserved low word': { ...erc721, assetGuid: ((7n << 32n) + 123456n).toString() },
    'zero low word': { ...erc721, assetGuid: (7n << 32n).toString() },
    'oversized GUID': { ...erc721, assetGuid: ((1n << 64n) + 42n).toString() },
    'ERC20 token ID': { tokenId: '1' },
    'missing indexed token ID': { ...erc721, tokenId: '0' },
    'indexed quantity mismatch': { ...erc1155, amount: '6' }
  }
  for (const [label, edit] of Object.entries(cases)) {
    const { opts } = tokenFixture({ ...erc20, ...edit })
    t.ok(await utils.buildFrameEthProof(opts) instanceof Error, label)
  }
  const edits = {
    'attached SYS': x => { x.frames[4][4] = uint(1) },
    'address padding': x => { x.frames[4][5] = x.frames[4][5].slice(0, 74) + '01' + x.frames[4][5].slice(76) },
    'trailing bytes': x => { x.frames[4][5] += '00' },
    'payer instead of sender': x => { x.event.topics[2] = toBeHex(payer, 32) },
    'unsuccessful frame': x => { x.results[4].status = '0x0' }
  }
  for (const [label, edit] of Object.entries(edits)) {
    const { opts } = tokenFixture(erc20, edit)
    t.ok(await utils.buildFrameEthProof(opts) instanceof Error, label)
  }
})
