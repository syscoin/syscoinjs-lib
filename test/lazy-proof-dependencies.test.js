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
    const { Header, Log, Transaction } = require('eth-object')
    const { encodeRlp } = require('ethers/utils')
    const { keccak256 } = require('ethers/crypto')
    const root = Buffer.alloc(32, 5)
    const hash = '0x' + root.toString('hex')
    const manager = '0x28bD37C0926575f2568ea8f297c0745EF16174Ab'
    const makeTransaction = (type, to) => Transaction.fromRpc({
      type, to, chainId: '0x39', nonce: '0x0', gas: '0x7400', gasPrice: '0x2',
      maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1', input: '0x', value: '0x1',
      accessList: [], v: type === '0x0' ? '0x95' : '0x0', r: '0x1', s: '0x1'
    })
    let provenTx = makeTransaction('0x2', manager)
    const block = { parentHash: hash, sha3Uncles: hash, miner: '0x' + '00'.repeat(20), stateRoot: hash,
      transactionsRoot: hash, receiptsRoot: hash, logsBloom: '0x' + '00'.repeat(256), difficulty: '0x0',
      number: '0x7', gasLimit: '0x1000', gasUsed: '0x1', timestamp: '0x2', extraData: '0x',
      mixHash: hash, nonce: '0x' + '00'.repeat(8), transactions: [keccak256(provenTx.serialize())] }
    const base = Header.fromRpc(block).raw.map(b => '0x' + b.toString('hex'))
    let receiptIndex = 0
    let wrongReceiptHeader = false
    const commitment = 'da39f041063a0390f5346f958350043a6a31bb9e84936f51402d5f9ba5ce93a4'
    const destination = 'bcrt1zsadu938qehpzawkptzmdtnnn8kdtpjpvrvfyawuah9txffpuujuqnlz4a4'
    const freezer = '0x' + '23'.repeat(20)
    const abi = AbiCoder.defaultAbiCoder()
    const log = Log.fromRpc({ address: manager,
      topics: [id('TokenFreezeP2MR(uint64,address,uint256,bytes32)'), abi.encode(['uint64'], [77]),
        abi.encode(['address'], [freezer])],
      data: abi.encode(['uint256', 'bytes32'], [100000000, '0x' + commitment]) }).raw
    const appLog = Log.fromRpc({ address: freezer, topics: [id('ForeignEvent()')], data: '0x' }).raw
    let logs = [log]
    const proof = { txProof: [root], receiptProof: [root], txIndex: 0 }
    const replacements = {
      'eth-proof': {
        VerifyProof: { getTxFromTxProofAt: () => provenTx,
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
      for (const [network, recipient] of [
        [utils.syscoinNetworks.mainnet, 'sys1ztz77c8yxksj4v5vjagxj05l2jgxlesgu36q62shhfux83j70539svmdhes'],
        [utils.syscoinNetworks.testnet, 'tsys1zrw0ac6qa8we4jlmssegxzsqcvpw904n2yv6ckk8t38spyt0rgwaq40c5dd']
      ]) {
        const expectedPayment = { ...options.expectedPayment, destination: recipient }
        const result = await utils.buildEthProof({ ...options, network, expectedPayment })
        assert.equal(result.destinationaddress, recipient)
        assert.equal(result.paymentCommitment, commitment)
      }
      const legacy = 'sys1q8qurswpc8qurswpc8qurswpc8qurswpcuceuux'
      logs = [Log.fromRpc({ address: manager,
        topics: [id('TokenFreeze(uint64,address,uint256,string)'), ...log[1].slice(1)],
        data: abi.encode(['uint256', 'string'], [100000000, legacy]) }).raw]
      const prior = await utils.buildEthProof({ ethtxid: options.ethtxid, network: utils.syscoinNetworks.mainnet })
      assert.equal(prior.destinationaddress, legacy)
      assert.equal(prior.paymentCommitment, undefined)
      logs = [...Array(11).fill(appLog), log]
      for (const type of ['0x0', '0x1', '0x2']) {
        provenTx = makeTransaction(type, manager)
        block.transactions[0] = options.ethtxid = keccak256(provenTx.serialize())
        assert.equal((await utils.buildEthProof(options)).ethtxid, keccak256(provenTx.hex).slice(2))
      }
      for (const to of [freezer, null]) {
        provenTx = makeTransaction('0x2', to)
        block.transactions[0] = options.ethtxid = keccak256(provenTx.serialize())
        assert.match((await utils.buildEthProof(options)).message, /must call the vault directly/)
      }
      provenTx = makeTransaction('0x2', manager)
      block.transactions[0] = options.ethtxid = keccak256(provenTx.serialize())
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
