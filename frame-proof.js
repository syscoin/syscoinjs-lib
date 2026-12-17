'use strict'

const { keccak256 } = require('ethers/crypto')
const { concat, decodeRlp, encodeRlp, toBeHex } = require('ethers/utils')

const FRAME = 6
const VERIFY = 1
const SENDER = 2
const PROOF = 3
const ATOMIC = 4
const SUCCESS = 1
const SKIPPED = 2
const UINT64 = 1n << 64n
const FREEZE_P2MR = '0xbb456cb8'
const GUID = 123456n
const MAX_SATS = 9999999999n * 100000000n

function check (condition, message) {
  if (!condition) throw new Error(message)
}

function hex (value, width) {
  check(typeof value === 'string' && /^0x(?:[0-9a-fA-F]{2})*$/.test(value) &&
    (width === undefined || value.length === 2 + width * 2), 'Invalid hex field')
  return value.toLowerCase()
}

function tuple (value, length) {
  check(Array.isArray(value) && value.length === length, 'Invalid Frame field count')
  return value
}

function integer (value, width) {
  check(typeof value === 'string' && value.length <= width * 2 + 2 && !value.startsWith('0x00'), 'Invalid Frame integer')
  return value === '0x' ? 0n : BigInt(value)
}

function uint (n) {
  return BigInt(n) === 0n ? '0x' : toBeHex(n)
}

function frameHash (payload) {
  return keccak256('0x06' + encodeRlp(payload).slice(2))
}

// Sysgeth commits to a signing payload with elided proof witnesses, followed
// by a hash of the ordered witness digests. Neither the transaction trie
// hash nor a hash of the type-stripped body is the replay key.
function decodeFrameTransaction (raw) {
  raw = hex(raw)
  check(raw.startsWith('0x06'), 'Expected a type-6 Frame transaction')
  const body = '0x' + raw.slice(4)
  const fields = tuple(decodeRlp(body), 7)
  check(encodeRlp(fields) === body, 'Noncanonical Frame encoding')
  const chainId = integer(fields[0], 32)
  tuple(fields[1], 0)
  const nonce = integer(fields[2], 8)
  const sender = hex(fields[3], 20)
  check(nonce < UINT64 - 1n && BigInt(sender) !== 0n, 'Invalid Frame nonce or sender')
  const entries = fields[4]
  check(Array.isArray(entries) && entries.length > 0 && entries.length <= 64, 'Invalid Frame count')
  const [maxFee, tip] = tuple(fields[5], 2).map(fee => integer(fee, 32))
  tuple(fields[6], 0)

  const digests = []
  let atomic = false
  let totalGas = 0n
  const frames = entries.map((entry, index) => {
    const [m, f, to, limits, amount, payload] = tuple(entry, 6)
    const mode = Number(integer(m, 1))
    const flags = Number(integer(f, 1))
    const target = to === '0x' ? null : hex(to, 20)
    const [executionGas, stateGas] = tuple(limits, 2).map(gas => integer(gas, 8))
    const value = integer(amount, 32)
    const data = hex(payload)
    totalGas += executionGas + stateGas
    check(mode <= PROOF && flags <= 7 && totalGas < UINT64 &&
      (mode === SENDER || value === 0n) && (!(flags & 2) || !target || target === sender),
    'Invalid Frame mode, flags, gas or value')
    if (atomic || (flags & ATOMIC)) check(mode !== VERIFY && !(flags & 3), 'Invalid atomic Frame group')
    atomic = Boolean(flags & ATOMIC)
    if (mode === PROOF) {
      check(index === digests.length && !flags && !stateGas && data.length >= 130 &&
        BigInt(data.slice(0, 66)) !== 0n, 'Invalid Frame proof')
      const witness = '0x' + data.slice(130)
      digests.push(keccak256(witness))
      entry[5] = [data.slice(0, 130), uint((witness.length - 2) / 2)]
    }
    return { mode, flags, target, executionGas, stateGas, value, data }
  })
  check(!atomic, 'Unterminated atomic Frame group')
  const signingHash = frameHash(fields)
  const hash = frameHash([signingHash, keccak256(concat(digests))])
  return { hash, signingHash, chainId, nonce, sender, frames, maxFee, tip }
}

function quantity (value) {
  check(typeof value === 'string' && /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,15})$/.test(value), 'Invalid RPC quantity')
  return BigInt(value)
}

// The aggregate status may be zero even though an independent frame paid.
// Reject logs and state retained by a failed atomic group, including a
// successful prefix rolled back when a later member failed.
function validateFrameReceipts (transaction, results) {
  const frames = transaction.frames
  tuple(results, frames.length)
  let success = true
  let skipping = false
  let retained = false
  for (let i = 0; i < frames.length; ++i) {
    const frame = frames[i]
    const result = results[i]
    const status = Number(quantity(result.status))
    const execution = quantity(result.gasUsed.execution)
    const state = quantity(result.gasUsed.state)
    const logs = result.logs
    check(Array.isArray(logs) && status <= SKIPPED && (status === SKIPPED) === skipping &&
      execution <= frame.executionGas && state <= frame.stateGas &&
      (!skipping || execution === 0n), 'Invalid Frame receipt status or gas')
    if (frame.mode === PROOF) {
      check(execution === frame.executionGas && !logs.length, 'Invalid proof receipt')
    }
    if (status !== SUCCESS) {
      check(frame.mode !== PROOF && frame.mode !== VERIFY && !state && !logs.length && !retained,
        'Invalid failed Frame receipt')
      success = false
    }
    const atomic = Boolean(frame.flags & ATOMIC)
    skipping = atomic && status !== SUCCESS
    retained = atomic && (retained || state !== 0n || logs.length > 0)
  }
  return success
}

// RLP indices are prefix-free. Build both tries from the block's raw values
// and retain just the root-to-leaf nodes for the selected index. The typed
// envelope byte belongs in the leaf, but Core offsets point past it.
function trieProof (values, index, expectedRoot) {
  const entries = values.map((value, i) => ({ key: encodeRlp(uint(i)).slice(2), value, i }))
  const proof = []
  function compact (path, leaf) {
    const flag = (leaf ? 2 : 0) + path.length % 2
    return '0x' + flag + (path.length % 2 ? '' : '0') + path
  }
  function reference (node) {
    const encoded = encodeRlp(node)
    return encoded.length < 66 ? node : keccak256(encoded)
  }
  function visit (items, depth) {
    const key = items[0].key
    let node
    if (items.length === 1) {
      node = [compact(key.slice(depth), true), items[0].value]
    } else {
      let end = depth
      while (end < key.length && items.every(entry => entry.key[end] === key[end])) ++end
      if (end > depth) {
        node = [compact(key.slice(depth, end), false), reference(visit(items, end))]
      } else {
        node = Array(17).fill('0x')
        const children = new Map()
        for (const item of items) {
          const digit = parseInt(item.key[depth], 16)
          if (!children.has(digit)) children.set(digit, [])
          children.get(digit).push(item)
        }
        for (const [digit, child] of children) node[digit] = reference(visit(child, depth + 1))
      }
    }
    if (items.some(entry => entry.i === index)) proof.push(node)
    return node
  }
  const root = keccak256(encodeRlp(visit(entries, 0)))
  check(root === hex(expectedRoot, 32), 'Block trie root mismatch')
  const parents = encodeRlp(proof.reverse()).slice(2)
  const value = values[index].slice(4)
  const pos = (parents.length - value.length) / 2
  check(pos <= 0xffff && parents.endsWith('06' + value), 'Invalid Frame proof offset')
  return { root: root.slice(2), parents, value }
}

function checkPosition (item, block, index) {
  check(hex(item.blockHash, 32) === block.hash && quantity(item.blockNumber) === block.height &&
    quantity(item.transactionIndex) === BigInt(index), 'Inconsistent block or transaction index')
}

function encodeReceipt (receipt, tx, block, index, logOffset) {
  checkPosition(receipt, block, index)
  check(hex(receipt.transactionHash, 32) === tx.hash && quantity(receipt.type) === BigInt(tx.type),
    'Receipt transaction or envelope mismatch')
  const status = quantity(receipt.status)
  const cumulative = uint(quantity(receipt.cumulativeGasUsed))
  check(status <= 1n && Array.isArray(receipt.logs), 'Invalid receipt')
  function logFields (log, position) {
    checkPosition(log, block, index)
    check(!log.removed && hex(log.transactionHash, 32) === tx.hash &&
      quantity(log.logIndex) === BigInt(logOffset + position), 'Inconsistent receipt log')
    check(Array.isArray(log.topics) && log.topics.length <= 4, 'Invalid log topics')
    return [hex(log.address, 20), log.topics.map(topic => hex(topic, 32)), hex(log.data)]
  }
  const logs = receipt.logs.map(logFields)
  if (tx.type !== FRAME) {
    check(receipt.frameReceipts == null && receipt.payer == null, 'Unexpected Frame receipt')
    const body = encodeRlp([uint(status), cumulative, hex(receipt.logsBloom, 256), logs])
    return tx.type === 0 ? body : toBeHex(tx.type) + body.slice(2)
  }
  const success = validateFrameReceipts(tx, receipt.frameReceipts)
  check(success === (status === 1n) && hex(receipt.from, 20) === tx.sender, 'Invalid Frame receipt summary')
  let position = 0
  const results = receipt.frameReceipts.map(result => [
    uint(quantity(result.status)),
    [uint(quantity(result.gasUsed.execution)), uint(quantity(result.gasUsed.state))],
    result.logs.map(log => {
      const nested = logFields(log, position)
      check(position < logs.length && encodeRlp(nested) === encodeRlp(logs[position]), 'Frame log projection mismatch')
      ++position
      return nested
    })
  ])
  check(position === logs.length, 'Frame log count mismatch')
  return '0x06' + encodeRlp([cumulative, hex(receipt.payer, 20), results]).slice(2)
}

function readTransaction (item, block, index) {
  checkPosition(item, block, index)
  const raw = hex(item.raw)
  const type = Number(quantity(item.type))
  check([0, 1, 2, 3, 4, FRAME].includes(type) && raw.length > 4, 'Unsupported transaction type')
  const first = parseInt(raw.slice(2, 4), 16)
  check(type === 0 ? first >= 0xc0 : first === type, 'Transaction envelope mismatch')
  const tx = type === FRAME ? decodeFrameTransaction(raw) : { hash: keccak256(raw) }
  check(tx.hash === hex(item.hash, 32), 'Transaction ID mismatch')
  if (type === FRAME) {
    check(tx.chainId === block.chainId && hex(item.from, 20) === tx.sender, 'Frame chain or sender mismatch')
  }
  return { ...tx, type, raw }
}

function depositPayment (tx, receipt, network, expected, policy) {
  const vault = policy.vault
  const indices = tx.frames.flatMap((frame, i) => (frame.target || tx.sender) === vault ? [i] : [])
  check(indices.length === 1, 'Expected exactly one vault frame')
  const index = indices[0]
  const call = tx.frames[index]
  check(call.mode === SENDER && quantity(receipt.frameReceipts[index].status) === 1n,
    'Vault SENDER frame did not succeed')
  let payment
  for (const [i, result] of receipt.frameReceipts.entries()) {
    for (const log of result.logs) {
      if (hex(log.address, 20) !== vault || !log.topics.length) continue
      const topic = hex(log.topics[0], 32)
      check(topic !== policy.legacyTopic, 'Unexpected legacy deposit')
      if (topic !== policy.paymentTopic) continue
      check(i === index && !payment && log.topics.length === 3, 'Ambiguous or misplaced vault payment')
      const data = hex(log.data, 64)
      const sats = BigInt(data.slice(0, 66))
      const commitment = data.slice(66)
      check(hex(log.topics[1], 32) === toBeHex(GUID, 32) &&
        hex(log.topics[2], 32) === toBeHex(tx.sender, 32), 'Vault payment GUID or sender mismatch')
      const wei = sats * 10000000000n
      const calldata = FREEZE_P2MR + toBeHex(wei, 32).slice(2) + '00'.repeat(64) + commitment
      check(sats > 0n && sats <= MAX_SATS && call.value === wei && call.data === calldata,
        'Vault calldata or value mismatch')
      const destination = policy.paymentAddress(commitment, network)
      check(commitment === expected.commitment && destination === expected.destination &&
        sats.toString() === expected.amount && GUID.toString() === expected.assetGuid &&
        hex(expected.freezer, 20) === tx.sender, 'Proven payment does not match the transfer')
      payment = { assetguid: GUID.toString(), paymentCommitment: commitment, destinationaddress: destination, amount: sats.toString() }
    }
  }
  check(payment, 'Missing vault payment')
  return payment
}

async function buildProof (provider, opts, policy) {
  // Hold the caller’s selected network and payment fixed across RPC awaits.
  const network = { ...opts.network }
  const expectedPayment = opts.expectedPayment && { ...opts.expectedPayment }
  const chainId = network?.bech32 === 'sys' ? 57n : network?.bech32 === 'tsys' ? 5700n : null
  check(chainId && (!network.hashGenesisBlock || network.hashGenesisBlock === policy.genesis),
    'Invalid Frame mint network')
  check(expectedPayment && typeof opts.ethtxid === 'string', 'Frame mint requires a transaction ID and expected payment')
  const id = hex(opts.ethtxid.startsWith('0x') ? opts.ethtxid : '0x' + opts.ethtxid, 32)
  check(quantity(await provider.send('eth_chainId', [])) === chainId, 'Wrong NEVM chain')
  const target = await provider.send('eth_getTransactionReceipt', [id])
  check(target && quantity(target.type) === BigInt(FRAME) && hex(target.transactionHash, 32) === id, 'Frame receipt required')
  const height = quantity(target.blockNumber)
  const index = Number(quantity(target.transactionIndex))
  check(height <= BigInt(Number.MAX_SAFE_INTEGER) && Number.isSafeInteger(index), 'Invalid proof location')
  const rpc = await provider.send('eth_getBlockByNumber', [target.blockNumber, true])
  const hash = keccak256(encodeRlp(policy.headerBytes(rpc)))
  check(quantity(rpc.number) === height && hash === hex(rpc.hash, 32) && hash === hex(target.blockHash, 32),
    'Block header mismatch')
  const block = { chainId, hash, height }
  check(Array.isArray(rpc.transactions) && index < rpc.transactions.length, 'Invalid transaction index')
  const transactions = rpc.transactions.map((item, i) => readTransaction(item, block, i))
  const tx = transactions[index]
  check(tx.type === FRAME && tx.hash === id && new Set(transactions.map(item => item.hash)).size === transactions.length,
    'Frame transaction mismatch')
  const proof = trieProof(transactions.map(item => item.raw), index, rpc.transactionsRoot)
  const receipts = await provider.send('eth_getBlockReceipts', [{ blockHash: hash, requireCanonical: true }])
  check(Array.isArray(receipts) && receipts.length === transactions.length, 'Incomplete receipt list')
  let logOffset = 0
  const encoded = receipts.map((receipt, i) => {
    const value = encodeReceipt(receipt, transactions[i], block, i, logOffset)
    if (i === index) {
      check(value === encodeReceipt(target, tx, block, i, logOffset), 'Target receipt changed')
    }
    logOffset += receipt.logs.length
    return value
  })
  const receiptProof = trieProof(encoded, index, rpc.receiptsRoot)
  check(proof.parents.length + receiptProof.parents.length < 200000, 'Mint proofs exceed standard transaction size')
  const payment = depositPayment(tx, receipts[index], network, expectedPayment, policy)
  return {
    ethtxid: id.slice(2),
    blockhash: hash.slice(2),
    ...payment,
    txvalue: proof.value,
    txroot: proof.root,
    txparentnodes: proof.parents,
    txpath: encodeRlp(uint(index)).slice(2),
    blocknumber: Number(height),
    receiptvalue: receiptProof.value,
    receiptroot: receiptProof.root,
    receiptparentnodes: receiptProof.parents
  }
}

module.exports = { buildProof, decodeFrameTransaction, validateFrameReceipts }
