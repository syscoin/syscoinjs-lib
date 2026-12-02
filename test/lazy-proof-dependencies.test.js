const test = require('tape')
const { spawnSync } = require('node:child_process')
const path = require('node:path')

function runIsolated (t, source) {
  const child = spawnSync(process.execPath, [
    '--unhandled-rejections=strict', '-e', source, require.resolve('..')
  ], {
    cwd: path.resolve(__dirname, '..'),
    encoding: 'utf8',
    timeout: 10000
  })
  t.error(child.error, 'isolated process completes')
  t.equal(child.status, 0, child.stderr || 'isolated assertions pass')
  t.end()
}

test('ordinary imports tolerate unavailable proof dependencies until proof use', t => {
  runIsolated(t, `
    const assert = require('node:assert/strict')
    const Module = require('node:module')
    const load = Module._load
    const failure = new Error('proof dependency unavailable')
    const requests = []
    const proofPackages = new Set([
      'eth-proof', 'eth-util-lite', 'eth-object',
      'merkle-patricia-tree', 'ethereumjs-util', 'elliptic'
    ])
    Module._load = function (request) {
      if (proofPackages.has(request)) {
        requests.push(request)
        throw failure
      }
      return load.apply(this, arguments)
    }
    const library = require(process.argv[1])
    assert.equal(typeof library.utils.HDSigner, 'function')
    assert.equal(typeof library.utils.buildEthProof, 'function')
    assert.equal(typeof library.SyscoinJSLib.prototype.assetAllocationMint, 'function')
    assert.deepEqual(requests, [])
    ;(async () => {
      await assert.rejects(library.utils.buildEthProof({}), error => error === failure)
      assert.deepEqual(requests, ['eth-proof'])
    })().catch(error => { console.error(error); process.exitCode = 1 })
  `)
})

test('first proof use loads its dependencies and preserves constructor rejection', t => {
  runIsolated(t, `
    const assert = require('node:assert/strict')
    const Module = require('node:module')
    const load = Module._load
    const requests = []
    const failure = new Error('proof constructor failure')
    const endpoint = 'http://127.0.0.1:1'
    let constructions = 0
    const replacements = {
      'eth-proof': {
        VerifyProof: {},
        GetProof: class {
          constructor (url) {
            assert.equal(url, endpoint)
            constructions++
            throw failure
          }
        }
      },
      'eth-util-lite': { encode () {} },
      'eth-object': { Log: {} }
    }
    Module._load = function (request) {
      if (Object.hasOwn(replacements, request)) {
        requests.push(request)
        return replacements[request]
      }
      return load.apply(this, arguments)
    }
    const library = require(process.argv[1])
    assert.deepEqual(requests, [])
    ;(async () => {
      await assert.rejects(library.utils.buildEthProof({ web3url: endpoint }), error => error === failure)
      assert.deepEqual(requests, ['eth-proof', 'eth-util-lite', 'eth-object'])
      assert.equal(constructions, 1)
    })().catch(error => { console.error(error); process.exitCode = 1 })
  `)
})

test('proof execution failures retain the existing returned-error behavior', t => {
  runIsolated(t, `
    const assert = require('node:assert/strict')
    const Module = require('node:module')
    const load = Module._load
    const failure = new Error('proof request failure')
    const txid = '0x' + '11'.repeat(32)
    let requests = 0
    const replacements = {
      'eth-proof': {
        VerifyProof: {},
        GetProof: class {
          async transactionProof (hash) {
            assert.equal(hash, txid)
            requests++
            throw failure
          }
        }
      },
      'eth-util-lite': { encode () {} },
      'eth-object': { Log: {} }
    }
    Module._load = function (request) {
      if (Object.hasOwn(replacements, request)) return replacements[request]
      return load.apply(this, arguments)
    }
    const library = require(process.argv[1])
    const messages = []
    console.log = message => messages.push(message)
    ;(async () => {
      const result = await library.utils.buildEthProof({ web3url: 'http://127.0.0.1:1', ethtxid: txid })
      assert.equal(result, failure)
      assert.equal(requests, 1)
      assert.deepEqual(messages, ['Exception: proof request failure'])
    })().catch(error => { console.error(error); process.exitCode = 1 })
  `)
})

test('buildEthProof decodes the manager commitment receipt and derives the mint recipient', t => {
  runIsolated(t, `
    const assert = require('node:assert/strict')
    const Module = require('node:module')
    const load = Module._load
    const { AbiCoder } = require('ethers/abi')
    const { id } = require('ethers/hash')
    const { Header, Log } = require('eth-object')
    const { encodeRlp } = require('ethers/utils')
    const { keccak256 } = require('ethers/crypto')
    const root = Buffer.alloc(32, 5)
    const hash = '0x' + root.toString('hex')
    const block = { parentHash: hash, sha3Uncles: hash, miner: '0x' + '00'.repeat(20), stateRoot: hash,
      transactionsRoot: hash, receiptsRoot: hash, logsBloom: '0x' + '00'.repeat(256), difficulty: '0x0',
      number: '0x7', gasLimit: '0x1000', gasUsed: '0x1', timestamp: '0x2', extraData: '0x',
      mixHash: hash, nonce: '0x' + '00'.repeat(8), transactions: [keccak256('0x11')] }
    const base = Header.fromRpc(block).raw.map(b => '0x' + b.toString('hex'))
    let receiptIndex = 0
    let wrongReceiptHeader = false
    const commitment = '62690d4c9a4e9576a8f14a0ed23c2905f838358c31bceb0a2c140cfcd1d1185a'
    const destination = 'bcrt1z5dvzzgykc49xhtu3hwvqmra5gp7qxq645gzl64fvg2urrf73v2tqn9pwue'
    const freezer = '0x' + '23'.repeat(20)
    const abi = AbiCoder.defaultAbiCoder()
    const log = Log.fromRpc({ address: '0x28bD37C0926575f2568ea8f297c0745EF16174Ab',
      topics: [id('TokenFreezeP2MR(uint64,address,uint256,bytes32)'), abi.encode(['uint64'], [77]),
        abi.encode(['address'], [freezer])],
      data: abi.encode(['uint256', 'bytes32'], [100000000, '0x' + commitment]) }).raw
    const appLog = Log.fromRpc({ address: freezer, topics: [id('ForeignEvent()')], data: '0x' }).raw
    let logs = [log]
    const proof = { txProof: [root], receiptProof: [root], txIndex: 0 }
    const replacements = {
      'eth-proof': {
        VerifyProof: { getTxFromTxProofAt: () => ({ hex: '0x11', serialize: () => Buffer.from([0x11]) }),
          getReceiptFromReceiptProofAt: () => ({ hex: '0x22', postTransactionState: Buffer.from([1]), setOfLogs: logs }),
          getRootFromProof: () => root },
        GetProof: class {
          transactionProof () { return { ...proof, header: Header.fromRpc(block) } }
          receiptProof () { return { ...proof, txIndex: receiptIndex, header: Header.fromRpc(
            wrongReceiptHeader ? { ...block, number: '0x8' } : block) } }
        }
      },
      'ethers/providers': { JsonRpcProvider: class { send (method, args) { assert.equal(method, 'eth_getBlockByNumber'); assert.deepEqual(args, ['0x7', false]); return block } } }
    }
    Module._load = function (request) {
      if (Object.hasOwn(replacements, request)) return replacements[request]
      return load.apply(this, arguments)
    }
    const { utils } = require(process.argv[1])
    ;(async () => {
      const options = { ethtxid: block.transactions[0], network: { bech32: 'bcrt' },
        expectedPayment: { commitment, destination, amount: '100000000', assetGuid: '77', freezer } }
      for (const [fields, suffix] of [
        [{}, []],
        [{ baseFeePerGas: '0x0' }, ['0x']],
        [{ withdrawalsRoot: hash }, [hash]],
        [{ blobGasUsed: '0x0', excessBlobGas: '0x102', parentBeaconBlockRoot: hash }, ['0x', '0x0102', hash]],
        [{ requestsHash: hash }, [hash]],
      ]) {
        Object.assign(block, fields)
        base.push(...suffix)
        block.hash = keccak256(encodeRlp(base))
        const result = await utils.buildEthProof(options)
        assert.equal(result.blockhash, block.hash.slice(2))
        assert.equal(result.destinationaddress, destination)
        assert.equal(result.paymentCommitment, commitment)
        assert.equal(result.amount, '100000000')
        assert.equal(result.assetguid, '77')
      }
      logs = [appLog, log, ...Array(10).fill(appLog), log]
      assert.match((await utils.buildEthProof(options)).message, /Multiple matching/)
      const first = await utils.buildEthProof({ ...options, receiptLogIndex: 1 })
      const second = await utils.buildEthProof({ ...options, receiptLogIndex: 12 })
      assert.equal(first.ethtxid, keccak256('0x11').slice(2))
      assert.equal(second.ethtxid, utils.mintReplayId(keccak256('0x11'), 1, 12).slice(2))
      assert.equal(second.receiptLogIndex, 12)
      assert.match((await utils.buildEthProof({ ...options, receiptLogIndex: 5 })).message, /does not match/)
      assert.match((await utils.buildEthProof({ ...options, receiptLogIndex: 13 })).message, /Invalid freeze event index/)
      const body = '0x373b719c17361107929c181c26f6ddc583b7fb5c32ab6e92ebc4ee735b519e6d'
      assert.equal(utils.mintReplayId(body, 1, 1), body)
      assert.equal(utils.mintReplayId(body, 1, 11), '0xe5d150f01a3567c5ad5ba34a6d87223eb84c11812b57c010c5dac4d7a26447be')
      assert.equal(utils.mintReplayId(body, 1, 12), '0x12c774f6f7e13cc4c7a9bc097cef0f0504b6b8125bb58d709c9426429f2fa69e')
      logs = [log]
      wrongReceiptHeader = true
      assert.match((await utils.buildEthProof(options)).message, /Proof header mismatch/)
      wrongReceiptHeader = false
      receiptIndex = 1
      assert.match((await utils.buildEthProof(options)).message, /Receipt index mismatch/)
      receiptIndex = 0
      block.requestsHash = '0x' + '00'.repeat(32)
      assert.match((await utils.buildEthProof(options)).message, /BlockHash mismatch/)
    })().catch(error => { console.error(error); process.exitCode = 1 })
  `)
})
