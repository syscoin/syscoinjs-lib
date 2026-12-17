const axios = require('axios')
const BN = require('bn.js')
const BIP84 = require('./bip84-replacement')
const bjs = require('bitcoinjs-lib')
// Initialize ECC backend for bitcoinjs-lib v7 (extension-friendly, no WASM)
// Use @bitcoinerlab/secp256k1 exclusively to avoid native tiny-secp256k1 in browser/Next builds
const ecc = require('@bitcoinerlab/secp256k1')
if (ecc && typeof bjs.initEccLib === 'function') {
  bjs.initEccLib(ecc)
}
const { BIP32Factory } = require('bip32')
const _ecpair = require('ecpair')
const ECPairFactory = _ecpair && (_ecpair.ECPairFactory || _ecpair.default || _ecpair)
// eslint-disable-next-line new-cap
const bip32 = BIP32Factory(ecc)
// eslint-disable-next-line new-cap
const ECPair = ECPairFactory(ecc)
// Maintain backwards compatibility for downstream code expecting these on bitcoinjs namespace
// Note: bitcoinjs-lib v7 does not export ECPair/bip32; we attach factories for consumers
// that access via syscoinjs.utils.bitcoinjs.ECPair / .bip32
// This is safe as long as ECC is initialized above.
bjs.ECPair = ECPair
bjs.bip32 = bip32
const bitcoinops = require('bitcoin-ops')
const varuint = require('varuint-bitcoin')
const { AbiCoder } = require('ethers/abi')
const { keccak256 } = require('ethers/crypto')
const { JsonRpcProvider } = require('ethers/providers')
const syscointx = require('syscointx-js')

// Web3 utility replacements using ethers and BN.js
const web3Utils = {
  BN,
  toBN: (value) => {
    if (value == null) return new BN(0)
    if (BN.isBN && BN.isBN(value)) return value
    // ethers BigNumber-like values from older consumers
    if (typeof value === 'object' && value._isBigNumber && typeof value.toString === 'function') {
      return new BN(value.toString())
    }
    // BigInt support
    if (typeof value === 'bigint') {
      return new BN(value.toString())
    }
    // Hex or decimal string
    if (typeof value === 'string') {
      if (value.startsWith('0x') || value.startsWith('0X')) {
        return new BN(value.slice(2), 16)
      }
      return new BN(value, 10)
    }
    // Numbers (note: limited precision for large values)
    if (typeof value === 'number') {
      return new BN(value.toString(), 10)
    }
    // Buffers / typed arrays / array-like
    if (Buffer.isBuffer(value)) {
      return new BN(value.toString('hex'), 16)
    }
    if (value && (value instanceof Uint8Array || Array.isArray(value))) {
      return new BN(Buffer.from(value).toString('hex'), 16)
    }
    // Fallback
    return new BN(value)
  },
  hexToNumberString: (hex) => new BN(hex.replace(/^0x/i, ''), 16).toString(10),
  sha3: (data) => keccak256(data)
}

// Web3 ABI replacement using ethers
const web3Eth = {
  abi: {
    decodeParameters: (types, data) => {
      const abiCoder = new AbiCoder()
      return abiCoder.decode(types, data)
    }
  }
}

// Create web3-compatible object for backward compatibility
const web3 = {
  utils: web3Utils,
  eth: web3Eth
}

const bitcoinNetworks = { mainnet: bjs.networks.bitcoin, testnet: bjs.networks.testnet }
const syscoinNetworks = {
  mainnet: {
    messagePrefix: '\x18Syscoin Signed Message:\n',
    bech32: 'sys',
    bip32: {
      public: 0x0488b21e,
      private: 0x0488ade4
    },
    pubKeyHash: 0x3f,
    scriptHash: 0x05,
    wif: 0x80
  },
  testnet: {
    messagePrefix: '\x18Syscoin Signed Message:\n',
    bech32: 'tsys',
    bip32: {
      public: 0x043587cf,
      private: 0x04358394
    },
    pubKeyHash: 0x41,
    scriptHash: 0xc4,
    wif: 0xef
  }
}
const bitcoinZPubTypes = { mainnet: { zprv: '04b2430c', zpub: '04b24746' }, testnet: { vprv: '045f18bc', vpub: '045f1cf6' } }
const bitcoinXPubTypes = { mainnet: { zprv: bitcoinNetworks.mainnet.bip32.private, zpub: bitcoinNetworks.mainnet.bip32.public }, testnet: { vprv: bitcoinNetworks.testnet.bip32.private, vpub: bitcoinNetworks.testnet.bip32.public } }
const syscoinZPubTypes = { mainnet: { zprv: '04b2430c', zpub: '04b24746' }, testnet: { vprv: '045f18bc', vpub: '045f1cf6' } }
const syscoinXPubTypes = { mainnet: { zprv: syscoinNetworks.mainnet.bip32.private, zpub: syscoinNetworks.mainnet.bip32.public }, testnet: { vprv: syscoinNetworks.testnet.bip32.private, vpub: syscoinNetworks.testnet.bip32.public } }
const syscoinSLIP44 = 57
const bitcoinSLIP44 = 0
const VaultManager = '0x28bD37C0926575f2568ea8f297c0745EF16174Ab'
const tokenFreezeFunction = '0b8914e27c9a6c88836bc5547f82ccf331142c761f84e9f1d36934a6a31eefad' // token freeze function signature
const axiosConfig = { withCredentials: false }

// Detect availability of fetch in a safe, cross-environment way
const hasFetch = (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function')

function captureBlockbookRead (transport) {
  if (transport === undefined) return undefined
  const { fetch, signal } = transport || {}
  if (typeof fetch !== 'function') throw new TypeError('Invalid Blockbook read transport')
  return { fetch, signal }
}

function assertBlockbookActive (signal) {
  if (signal?.aborted) throw blockbookAbort()
}

function blockbookAbort () {
  return Object.assign(new Error('Blockbook request aborted'), { name: 'AbortError' })
}

function ownedBlockbookUrl (backendURL, path, query) {
  if (typeof backendURL !== 'string' || (query !== undefined && typeof query !== 'string')) {
    throw new TypeError('Invalid Blockbook endpoint or query')
  }
  const endpoint = new URL(backendURL)
  if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || /[?#]/.test(endpoint.href)) {
    throw new TypeError('Invalid Blockbook endpoint')
  }
  endpoint.pathname = endpoint.pathname.replace(/\/$/, '') + path
  if (query) endpoint.search = query
  return endpoint.href
}

function waitForBlockbookRetry (delay, signal) {
  if (!signal) return new Promise(resolve => setTimeout(resolve, delay))
  assertBlockbookActive(signal)
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      reject(blockbookAbort())
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, delay)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

// Retry configuration for blockbook API calls
const MAX_RETRIES = 3
const INITIAL_RETRY_DELAY = 1000 // 1 second

/* retryWithBackoff
Purpose: Generic retry function with exponential backoff for handling rate limiting (503 errors)
Param fn: Required. Function to retry
Param retryCount: Internal. Current retry attempt (starts at 0)
Returns: Returns the result of the function or throws error after max retries
*/
async function retryWithBackoff (fn, retryCount = 0, signal) {
  try {
    return await fn()
  } catch (error) {
    // Check if it's a retryable error (503 Service Unavailable or rate limiting)
    const isRetryableError =
      (error.response && (error.response.status === 503 || error.response.status === 429)) ||
      (error.status === 503 || error.status === 429) ||
      (error.message && (
        error.message.includes('503') ||
        error.message.includes('429') ||
        error.message.includes('Service Unavailable') ||
        error.message.includes('Too many requests') ||
        error.message.includes('rate limit')
      ))

    if (isRetryableError && retryCount < MAX_RETRIES) {
      const delay = INITIAL_RETRY_DELAY * Math.pow(2, retryCount)
      console.log(`[syscoinjs-lib] Blockbook API rate limited, retrying after ${delay}ms... (attempt ${retryCount + 1}/${MAX_RETRIES})`)
      await waitForBlockbookRetry(delay, signal)
      return retryWithBackoff(fn, retryCount + 1, signal)
    }

    // If not retryable or max retries reached, throw the error
    throw error
  }
}

/* fetchBackendAsset
Purpose: Fetch asset information from backend Blockbook provider
Param backendURL: Required. Fully qualified URL for blockbook
Param assetGuid: Required. Asset to fetch
Returns: Returns JSON object in response, asset information object in JSON
*/
async function fetchBackendAsset (backendURL, assetGuid) {
  return retryWithBackoff(async () => {
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    if (hasFetch) {
      const response = await globalThis.fetch(`${blockbookURL}/api/v2/asset/${assetGuid}?details=basic`)
      if (response.ok) {
        const data = await response.json()
        if (data.asset) {
          return data.asset
        }
      } else if (response.status === 503 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`)
        error.status = response.status
        throw error
      }
    } else {
      const request = await axios.get(blockbookURL + '/api/v2/asset/' + assetGuid + '?details=basic', axiosConfig)
      if (request && request.data && request.data.asset) {
        return request.data.asset
      }
    }
    return null
  })
}

/* fetchBackendListAssets
Purpose: Fetch list of assets from backend Blockbook provider via a filter
Param backendURL: Required. Fully qualified URL for blockbook
Param filter: Required. Asset to fetch via filter, will filter contract or symbol fields
Returns: Returns JSON array in response, asset information objects in JSON
*/
async function fetchBackendListAssets (backendURL, filter) {
  return retryWithBackoff(async () => {
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    if (hasFetch) {
      const request = await globalThis.fetch(blockbookURL + '/api/v2/assets/' + filter)
      if (request.ok) {
        const data = await request.json()
        if (data && data.asset) {
          return data.asset
        }
      } else if (request.status === 503 || request.status === 429) {
        const error = new Error(`HTTP ${request.status}: ${request.statusText}`)
        error.status = request.status
        throw error
      }
    } else {
      const request = await axios.get(blockbookURL + '/api/v2/assets/' + filter, axiosConfig)
      if (request && request.data && request.data.asset) {
        return request.data.asset
      }
    }
    return null
  })
}

/* fetchBackendSPVProof
Purpose: Fetch SPV Proof from backend Blockbook provider. To be used to create a proof for the NEVM bridge.
Param backendURL: Required. Fully qualified URL for blockbook
Param addressOrXpub: Required. An address or XPUB to fetch UTXO's for
Param options: Optional. Optional queries based on https://github.com/syscoin/blockbook/blob/master/docs/api.md#get-utxo
Returns: Returns JSON object in response, UTXO object array in JSON
*/
async function fetchBackendSPVProof (backendURL, txid) {
  return retryWithBackoff(async () => {
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    const url = blockbookURL + '/api/v2/getspvproof/' + txid
    if (hasFetch) {
      const response = await globalThis.fetch(url)
      if (response.ok) {
        const data = await response.json()
        return data
      } else if (response.status === 503 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`)
        error.status = response.status
        throw error
      }
    } else {
      const request = await axios.get(url, axiosConfig)
      if (request && request.data) {
        return request.data
      }
    }
    return null
  })
}

/* fetchBackendUTXOS
Purpose: Fetch UTXO's for an address or XPUB from backend Blockbook provider
Param backendURL: Required. Fully qualified URL for blockbook
Param addressOrXpub: Required. An address or XPUB to fetch UTXO's for
Param options: Optional. Optional queries based on https://github.com/syscoin/blockbook/blob/master/docs/api.md#get-utxo
Returns: Returns JSON object in response, UTXO object array in JSON
*/
async function fetchBackendUTXOS (backendURL, addressOrXpub, options, transport) {
  const owned = captureBlockbookRead(transport)
  let ownedUrl
  if (owned) {
    if (typeof addressOrXpub !== 'string' || !addressOrXpub || /(?:^|\/)\.{1,2}(?:\/|$)|\\/.test(addressOrXpub)) {
      throw new TypeError('Invalid Blockbook funding identifier')
    }
    ownedUrl = ownedBlockbookUrl(backendURL, '/api/v2/utxo/' + encodeURIComponent(addressOrXpub), options)
  }
  return retryWithBackoff(async () => {
    assertBlockbookActive(owned?.signal)
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    // Always URL-encode in case identifier is a descriptor containing special characters
    let url = blockbookURL + '/api/v2/utxo/' + encodeURIComponent(addressOrXpub)
    if (options) {
      url += '?' + options
    }
    if (owned || hasFetch) {
      const response = await (owned ? owned.fetch(ownedUrl, { method: 'GET', signal: owned.signal }) : globalThis.fetch(url))
      assertBlockbookActive(owned?.signal)
      if (response.ok) {
        const data = await response.json()
        assertBlockbookActive(owned?.signal)
        if (data) {
          data.addressOrXpub = addressOrXpub
          return data
        }
      } else if (response.status === 503 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`)
        error.status = response.status
        throw error
      }
    } else {
      const request = await axios.get(url, axiosConfig)
      if (request && request.data) {
        request.data.addressOrXpub = addressOrXpub
        return request.data
      }
    }
    return null
  }, 0, owned?.signal)
}

/* fetchBackendAccount
Purpose: Fetch address or XPUB information including transactions and balance information (based on options) from backend Blockbook provider
Param backendURL: Required. Fully qualified URL for blockbook
Param addressOrXpub: Required. An address or XPUB to fetch UTXO's for
Param options: Optional. Optional queries based on https://github.com/syscoin/blockbook/blob/master/docs/api.md#get-xpub
Param xpub: Optional. If addressOrXpub is an XPUB set to true.
Param mySignerObj: Optional. Signer object if you wish to update change/receiving indexes from backend provider (and XPUB token information is provided in response)
Param transport: Optional. Host-owned fetch and AbortSignal. Errors propagate to that host; existing callers retain the default transport and error behavior.
Returns: Returns JSON object in response, account object in JSON
*/
async function fetchBackendAccount (backendURL, addressOrXpub, options, xpub, mySignerObj, transport) {
  const fetcher = transport === undefined ? null : transport.fetch
  if (transport !== undefined && typeof fetcher !== 'function') throw new TypeError('Invalid account fetch transport')
  const signal = transport && transport.signal
  const check = () => {
    if (signal && signal.aborted) {
      const error = new Error('Account request aborted')
      error.name = 'AbortError'
      throw error
    }
  }
  return retryWithBackoff(async () => {
    check()
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    let url = blockbookURL
    if (xpub) {
      url += '/api/v2/xpub/'
    } else {
      url += '/api/v2/address/'
    }
    // URL-encode identifier to support descriptors and special characters
    url += encodeURIComponent(addressOrXpub)
    if (options) {
      url += '?' + options
    }
    if (fetcher || hasFetch) {
      const response = await (fetcher ? fetcher(url, { method: 'GET', signal }) : globalThis.fetch(url))
      check()
      if (response.ok) {
        const data = await response.json()
        check()
        if (xpub && data.tokens && mySignerObj) {
          mySignerObj.setLatestIndexesFromXPubTokens(data.tokens)
        }
        data.addressOrXpub = addressOrXpub
        return data
      } else if (response.status === 503 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`)
        error.status = response.status
        throw error
      }
    } else {
      const request = await axios.get(url, axiosConfig)
      if (request && request.data) {
      // if fetching xpub data
        if (xpub && request.data.tokens && mySignerObj) {
          mySignerObj.setLatestIndexesFromXPubTokens(request.data.tokens)
        }
        return request.data
      }
    }
    return null
  }, 0, signal).catch(e => {
    if (transport !== undefined) throw e
    console.log('Exception: ' + e.message)
    return null
  })
}

/* sendRawTransaction
Purpose: Send raw transaction to backend Blockbook provider to send to the network
Param backendURL: Required. Fully qualified URL for blockbook
Param txHex: Required. Raw transaction hex
Param mySignerObj: Optional. Signer object if you wish to update change/receiving indexes from backend provider through fetchBackendAccount()
Returns: Returns txid in response or error
*/
async function sendRawTransaction (backendURL, txHex, mySignerObj, submission) {
  if (submission !== undefined) return sendOwnedRawTransaction(backendURL, txHex, mySignerObj, submission)
  return retryWithBackoff(async () => {
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    if (hasFetch) {
      const requestOptions = {
        method: 'POST',
        body: txHex
      }
      const response = await globalThis.fetch(blockbookURL + '/api/v2/sendtx/', requestOptions)

      if (response.ok) {
        const data = await response.json()
        if (mySignerObj) {
          await fetchBackendAccount(blockbookURL, mySignerObj.getAccountXpub(), 'tokens=used&details=tokens', true, mySignerObj)
        }
        return data
      } else if (response.status === 503 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`)
        error.status = response.status
        throw error
      } else {
        // Handle other error status codes (400, 404, 500, etc.)
        let errorText = response.statusText
        try {
          const errorData = await response.text()
          if (errorData) {
            errorText = errorData
          }
        } catch (e) {
          // If we can't read the response body, use the status text
        }
        const error = new Error(`HTTP error! Status: ${response.status}. Details: ${errorText}`)
        error.status = response.status
        throw error
      }
    } else {
      const request = await axios.post(blockbookURL + '/api/v2/sendtx/', txHex, axiosConfig)
      if (request && request.data) {
        if (mySignerObj) {
          await fetchBackendAccount(blockbookURL, mySignerObj.getAccountXpub(), 'tokens=used&details=tokens', true, mySignerObj)
        }
        return request.data
      }
    }
    return null
  })
}

async function sendOwnedRawTransaction (backendURL, txHex, signer, submission) {
  let dispatched = false
  let txid
  try {
    const { fetch, signal, prepare, assertCurrent } = submission || {}
    if (signer || typeof fetch !== 'function' || typeof prepare !== 'function' || typeof assertCurrent !== 'function' ||
        typeof signal?.aborted !== 'boolean') throw new TypeError('Invalid owned Blockbook submission')
    const url = ownedBlockbookUrl(backendURL, '/api/v2/sendtx/')
    const guard = () => {
      assertBlockbookActive(signal)
      const result = assertCurrent()
      if (result !== undefined) {
        if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {})
        throw new TypeError('Blockbook submission guard must be synchronous')
      }
      assertBlockbookActive(signal)
    }
    guard()
    if (typeof txHex !== 'string' || txHex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(txHex)) throw new Error('Invalid transaction bytes')
    const transaction = bjs.Transaction.fromHex(txHex)
    if (transaction.toHex() !== txHex || !transaction.ins.length || !transaction.outs.length) throw new Error('Invalid transaction bytes')
    if (syscointx.utils.isPoDATx(transaction.version)) throw new Error('Owned PoDA submission is unavailable')
    txid = transaction.getId()
    const admitted = prepare(Object.freeze({ url, rawTransaction: txHex, txid }))
    if (!admitted || typeof admitted.then !== 'function') throw new TypeError('Blockbook submission prepare must return a Promise')
    if (await admitted !== undefined) throw new TypeError('Blockbook submission prepare must resolve without a value')
    guard()
    dispatched = true
    const response = await fetch(url, { method: 'POST', body: txHex, signal, credentials: 'omit', redirect: 'error' })
    if (signal.aborted || response?.ok !== true || response.redirected !== false || response.url !== url) {
      if (response?.body) response.body.cancel().catch(() => {})
      throw new Error('Blockbook submission response is unavailable')
    }
    // The owned HTTP adapter bounds the body before supplying a response.
    const body = await response.json()
    if (signal.aborted || !body || typeof body !== 'object' || Array.isArray(body) ||
        Object.hasOwn(body, 'error') || Object.getOwnPropertyDescriptor(body, 'result')?.value !== txid) {
      throw new Error('Invalid Blockbook transaction acknowledgment')
    }
    return { result: txid }
  } catch {
    throw Object.assign(new Error(dispatched ? 'UTXO submission outcome is unknown' : 'UTXO submission was not dispatched'), {
      code: dispatched ? 'UTXO_SUBMISSION_UNKNOWN' : 'UTXO_SUBMISSION_NOT_DISPATCHED',
      transactionNotBroadcast: !dispatched,
      ...(txid ? { txid } : {})
    })
  }
}

/* fetchBackendRawTx
Purpose: Get transaction from txid from backend Blockbook provider
Param backendURL: Required. Fully qualified URL for blockbook
Param txid: Required. Transaction ID to get information for
Param transport: Optional. Host-owned fetch and AbortSignal; existing callers retain the default transport.
Returns: Returns JSON object in response, transaction object in JSON
*/
async function fetchBackendRawTx (backendURL, txid, transport) {
  const fetcher = transport === undefined ? null : transport.fetch
  if (transport !== undefined && typeof fetcher !== 'function') throw new TypeError('Invalid transaction fetch transport')
  const signal = transport && transport.signal
  let ownedUrl
  if (fetcher) {
    if (typeof txid !== 'string' || !/^[0-9a-fA-F]{64}$/.test(txid)) throw new TypeError('Invalid Blockbook transaction id')
    ownedUrl = ownedBlockbookUrl(backendURL, '/api/v2/tx/' + txid.toLowerCase())
  }
  const check = () => {
    if (signal && signal.aborted) {
      const error = new Error('Transaction request aborted')
      error.name = 'AbortError'
      throw error
    }
  }
  return retryWithBackoff(async () => {
    check()
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    if (fetcher || hasFetch) {
      const url = blockbookURL + '/api/v2/tx/' + txid
      const response = await (fetcher ? fetcher(ownedUrl, { method: 'GET', signal }) : globalThis.fetch(url))
      check()
      if (response.ok) {
        const data = await response.json()
        check()
        if (data) {
          return data
        }
      } else if (response.status === 503 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`)
        error.status = response.status
        throw error
      }
    } else {
      const request = await axios.get(blockbookURL + '/api/v2/tx/' + txid, axiosConfig)
      if (request && request.data) {
        return request.data
      }
    }
    return null
  }, 0, signal)
}

/* fetchProviderInfo
Purpose: Get prover info including blockbook and backend data
Returns: Returns JSON object in response, provider object in JSON
*/
async function fetchProviderInfo (backendURL) {
  return retryWithBackoff(async () => {
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    if (hasFetch) {
      const response = await globalThis.fetch(blockbookURL + '/api/v2')
      if (response.ok) {
        const data = await response.json()
        if (data) {
          return data
        }
      } else if (response.status === 503 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`)
        error.status = response.status
        throw error
      }
    } else {
      const request = await axios.get(blockbookURL + '/api/v2', axiosConfig)
      if (request && request.data) {
        return request.data
      }
    }
    return null
  })
}

/* fetchBackendBlock
Purpose: Get block from backend
Returns: Returns JSON object in response, block object in JSON
*/
async function fetchBackendBlock (backendURL, blockhash) {
  return retryWithBackoff(async () => {
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    if (hasFetch) {
      const response = await globalThis.fetch(blockbookURL + '/api/v2/block/' + blockhash)
      if (response.ok) {
        const data = await response.json()
        if (data) {
          return data
        }
      } else if (response.status === 503 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`)
        error.status = response.status
        throw error
      }
    } else {
      const request = await axios.get(blockbookURL + '/api/v2/block/' + blockhash, axiosConfig)
      if (request && request.data) {
        return request.data
      }
    }
    return null
  })
}

/* fetchEstimateFee
Purpose: Get estimated fee from backend
Returns: Returns JSON object in response, fee object in JSON
Param blocks: Required. How many blocks to estimate fee for.
Param options: Optional. possible value conservative=true or false for conservative fee. Default is true.
Returns: Returns fee response in integer. Fee rate in coins per kilobytes.
*/
async function fetchEstimateFee (backendURL, blocks, options, transport) {
  const owned = captureBlockbookRead(transport)
  let ownedUrl
  if (owned) {
    if (!Number.isSafeInteger(blocks) || blocks <= 0) throw new TypeError('Invalid Blockbook fee target')
    ownedUrl = ownedBlockbookUrl(backendURL, '/api/v2/estimatefee/' + blocks, options)
  }
  return retryWithBackoff(async () => {
    assertBlockbookActive(owned?.signal)
    let blockbookURL = backendURL.slice()
    if (blockbookURL) {
      blockbookURL = blockbookURL.replace(/\/$/, '')
    }
    let url = blockbookURL + '/api/v2/estimatefee/' + blocks
    if (options) {
      url += '?' + options
    }
    if (owned || hasFetch) {
      const response = await (owned ? owned.fetch(ownedUrl, { method: 'GET', signal: owned.signal }) : globalThis.fetch(url))
      if (owned) {
        assertBlockbookActive(owned.signal)
        if (response?.ok !== true) throw Object.assign(new Error('Blockbook fee request failed'), { status: response?.status })
        const body = await response.json()
        assertBlockbookActive(owned.signal)
        const result = body && typeof body === 'object' && !Array.isArray(body) && !Object.hasOwn(body, 'error')
          ? Object.getOwnPropertyDescriptor(body, 'result')?.value
          : undefined
        if (typeof result !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(result)) throw new Error('Invalid Blockbook fee quote')
        const fee = Number(result)
        if (!Number.isFinite(fee) || fee <= 0) throw new Error('Invalid Blockbook fee quote')
        return fee
      }
      if (response.ok) {
        const data = await response.json()
        if (data && data.result) {
          // Parse as float since API returns coins per KB, not satoshis per KB
          let feeInSysPerKB = parseFloat(data.result)
          // if fee is 0 or negative, use minimum
          if (feeInSysPerKB <= 0) {
            feeInSysPerKB = 0.001 // 0.001 SYS/KB minimum
          }
          // Return coins(SYS) per KB as-is (the existing code will divide by 1024)
          return feeInSysPerKB
        }
      } else if (response.status === 503 || response.status === 429) {
        const error = new Error(`HTTP ${response.status}: ${response.statusText}`)
        error.status = response.status
        throw error
      }
    } else {
      const request = await axios.get(url, axiosConfig)
      if (request && request.data && request.data.result) {
        let feeInSysPerKB = parseFloat(request.data.result)
        if (feeInSysPerKB <= 0) {
          feeInSysPerKB = 0.001
        }
        return feeInSysPerKB
      }
    }
    return 0.001 // Default fallback: 0.001 SYS/KB
  }, 0, owned?.signal).catch(e => {
    if (owned) throw e
    return 0.001
  })
}

/* checkPubkeyInScript
Purpose: Check if a pubkey is used in a witnessScript or redeemScript
Param script: The witness or redeem script buffer
Param pubkey: The public key buffer to search for
Returns: boolean indicating if pubkey is found in script
*/
function checkPubkeyInScript (script, pubkey) {
  if (!script || !pubkey) return false

  try {
    const scriptBuf = Buffer.from(script)
    const pubkeyBuf = Buffer.from(pubkey)
    const decompiled = bjs.script.decompile(scriptBuf)
    if (!decompiled) return false

    for (const chunk of decompiled) {
      // Check if chunk is a buffer-like object and matches our pubkey
      if (chunk && (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array)) {
        const chunkBuf = Buffer.from(chunk)
        if (chunkBuf.length === pubkeyBuf.length && chunkBuf.equals(pubkeyBuf)) {
          return true
        }
      }
    }
  } catch (_) {}

  return false
}

/* checkSimpleScriptOwnership
Purpose: Check if a pubkey controls a simple single-key script (P2PKH, P2WPKH, P2SH-P2WPKH)
Param scriptBuffer: The output script to check
Param pubkey: The public key to test
Param network: The network object
Param psbt: The PSBT object (to potentially set redeemScript)
Param inputIndex: The input index (for setting redeemScript)
Returns: boolean indicating if pubkey controls this script
*/
function checkSimpleScriptOwnership (scriptBuffer, pubkey, network, psbt, inputIndex) {
  if (!scriptBuffer || !pubkey) return false

  const scriptBuf = Buffer.from(scriptBuffer)
  const pubkeyBuf = Buffer.from(pubkey)

  // Try P2PKH
  try {
    const p2pkh = bjs.payments.p2pkh({ pubkey: pubkeyBuf, network })
    if (p2pkh.output && Buffer.from(p2pkh.output).equals(scriptBuf)) {
      return true
    }
  } catch (_) {}

  // Try P2WPKH
  try {
    const p2wpkh = bjs.payments.p2wpkh({ pubkey: pubkeyBuf, network })
    if (p2wpkh.output && Buffer.from(p2wpkh.output).equals(scriptBuf)) {
      return true
    }
  } catch (_) {}

  // Try P2SH-P2WPKH
  try {
    const p2wpkh = bjs.payments.p2wpkh({ pubkey: pubkeyBuf, network })
    const p2sh = bjs.payments.p2sh({ redeem: p2wpkh, network })
    if (p2sh.output && Buffer.from(p2sh.output).equals(scriptBuf)) {
      // Also set the redeemScript for P2SH-P2WPKH if not already set
      if (psbt && inputIndex !== undefined && psbt.data && psbt.data.inputs &&
          psbt.data.inputs[inputIndex] && !psbt.data.inputs[inputIndex].redeemScript && p2wpkh.output) {
        psbt.data.inputs[inputIndex].redeemScript = Buffer.from(p2wpkh.output)
      }
      return true
    }
  } catch (_) {}

  return false
}

/* shouldAddBip32Derivation
Purpose: Determine if BIP32 derivation should be added for a non-taproot input
Param dataInput: The PSBT input data
Param scriptBuffer: The output script buffer
Param pubkey: The public key
Param network: The network object
Param psbt: The PSBT object (for setting redeemScript)
Param inputIndex: The input index
Returns: boolean indicating if derivation should be added
*/
function shouldAddBip32Derivation (dataInput, scriptBuffer, pubkey, network, psbt, inputIndex) {
  // Check multisig/script cases first
  if (dataInput.witnessScript || dataInput.redeemScript) {
    const script = dataInput.witnessScript || dataInput.redeemScript
    return checkPubkeyInScript(script, pubkey)
  }

  // Check simple single-key cases
  return checkSimpleScriptOwnership(scriptBuffer, pubkey, network, psbt, inputIndex)
}

/* setTaprootMetadata
Purpose: Set tapInternalKey for simple single-key P2TR inputs that match the given public key
Note: This only works for simple key-path spends. Complex cases (script paths, MuSig) require
      metadata to be set during PSBT creation with full knowledge of the script structure.
Param psbt: Required. Partially signed transaction object
Param pubkey: Required. The public key (33 or 32 bytes)
Param network: Required. bitcoinjs-lib Network object
Returns: void (modifies psbt in place)
*/
function setTaprootMetadata (psbt, pubkey, network) {
  if (!psbt || !psbt.data || !Array.isArray(psbt.data.inputs) || !pubkey) return

  const xOnly = pubkey.length === 33 ? pubkey.slice(1, 33) : pubkey

  // Create P2TR payment to get the expected output script for simple single-key case
  const p2tr = bjs.payments.p2tr({
    internalPubkey: xOnly,
    network
  })

  // Only set tapInternalKey for inputs that match this pubkey's P2TR address
  for (let i = 0; i < psbt.data.inputs.length; i++) {
    const dataInput = psbt.data.inputs[i]
    const script = dataInput && dataInput.witnessUtxo && dataInput.witnessUtxo.script

    // Convert script to Buffer if it's a Uint8Array for consistent comparison
    const scriptBuffer = script ? Buffer.from(script) : null

    // Check if this is a P2TR input
    const isP2TR = scriptBuffer && scriptBuffer.length === 34 &&
                   scriptBuffer[0] === bjs.opcodes.OP_1 && scriptBuffer[1] === 0x20

    if (!isP2TR) continue

    // Strategy for non-HD signers (like WIF):
    // 1. If tapInternalKey is already set, check if it matches our key
    // 2. If not set, check if this is a simple single-key output we control
    // 3. For complex cases, tapInternalKey should already be set

    if (dataInput.tapInternalKey) {
      // Internal key already set - for complex cases (script paths, MuSig),
      // we can't determine if we're a participant without additional info
      const internalKey = Buffer.from(dataInput.tapInternalKey)
      if (!internalKey.equals(xOnly)) {
        // Not a simple single-key with our key - skip
        continue
      }
      // Our key matches the internal key, we're good
    } else {
      // No internal key set - check if this is a simple single-key P2TR
      // This check ONLY works for simple key-path spends
      // Ensure both are Buffers for proper comparison (p2tr.output might be Uint8Array)
      const p2trOutputBuffer = p2tr.output ? Buffer.from(p2tr.output) : null
      if (!p2trOutputBuffer || !scriptBuffer.equals(p2trOutputBuffer)) {
        // Output doesn't match our single key - could be:
        // - Script path spend (tweaked with merkle root)
        // - MuSig (aggregated key)
        // - Someone else's input
        continue
      }
      // Simple single-key P2TR that matches our key
      psbt.data.inputs[i].tapInternalKey = xOnly
    }
  }
}

/* getPathFromInput
Purpose: Extract the HD path from input's proprietary data
Param dataInput: The PSBT input data
Returns: string path or null if not found
*/
function getPathFromInput (dataInput) {
  if (!dataInput?.unknownKeyVals) return null

  const pathData = dataInput.unknownKeyVals.find(kv =>
    kv.key && kv.key.toString() === 'path'
  )

  return pathData?.value ? pathData.value.toString() : null
}

/* getScriptFromInput
Purpose: Extract the script from a PSBT input (witness or non-witness)
Param dataInput: The PSBT input data
Param psbt: The PSBT object (for non-witness UTXOs)
Param inputIndex: The input index
Returns: Buffer of the script or null
*/
function getScriptFromInput (dataInput, psbt, inputIndex) {
  // Try witness UTXO first
  if (dataInput?.witnessUtxo?.script) {
    return Buffer.from(dataInput.witnessUtxo.script)
  }

  // Try non-witness UTXO
  if (dataInput?.nonWitnessUtxo) {
    try {
      const tx = bjs.Transaction.fromBuffer(dataInput.nonWitnessUtxo)
      const vout = psbt.txInputs[inputIndex].index
      if (tx.outs[vout]?.script) {
        return Buffer.from(tx.outs[vout].script)
      }
    } catch (_) {}
  }

  return null
}

/* isP2TRScript
Purpose: Check if a script is a P2TR (Taproot) script
Param scriptBuffer: The script buffer to check
Returns: boolean indicating if script is P2TR
*/
function isP2TRScript (scriptBuffer) {
  return scriptBuffer && scriptBuffer.length === 34 &&
         scriptBuffer[0] === bjs.opcodes.OP_1 && scriptBuffer[1] === 0x20
}

/* handleNonTaprootDerivation
Purpose: Handle BIP32 derivation for non-taproot inputs
Param psbt: The PSBT object
Param inputIndex: The input index
Param dataInput: The input data
Param scriptBuffer: The script buffer
Param child: The derived child key
Param keyPair: The signing keypair
Param path: The derivation path
Param network: The network object
Returns: void (modifies psbt in place)
*/
function handleNonTaprootDerivation (psbt, inputIndex, dataInput, scriptBuffer, child, keyPair, path, network) {
  // Check if we already have BIP-32 derivation for this input
  const existingDerivation = dataInput.bip32Derivation?.find(d =>
    d.masterFingerprint && Buffer.from(d.masterFingerprint).equals(keyPair.fingerprint)
  )

  if (!existingDerivation) {
    // Check if we should add derivation for this input
    const shouldAdd = shouldAddBip32Derivation(dataInput, scriptBuffer, child.publicKey, network, psbt, inputIndex)

    if (shouldAdd) {
      if (!dataInput.bip32Derivation) {
        psbt.data.inputs[inputIndex].bip32Derivation = []
      }
      psbt.data.inputs[inputIndex].bip32Derivation.push({
        masterFingerprint: keyPair.fingerprint,
        path,
        pubkey: child.publicKey
      })
    }
  }
}

/* handleTaprootDerivation
Purpose: Handle taproot (BIP371) derivation for P2TR inputs
Param psbt: The PSBT object
Param inputIndex: The input index
Param dataInput: The input data
Param scriptBuffer: The script buffer
Param child: The derived child key
Param keyPair: The signing keypair
Param path: The derivation path
Param network: The network object
Returns: void (modifies psbt in place)
*/
function handleTaprootDerivation (psbt, inputIndex, dataInput, scriptBuffer, child, keyPair, path, network) {
  const xOnly = child.publicKey.length === 33 ? child.publicKey.slice(1, 33) : child.publicKey

  // Check if we already have derivation info for this input
  const existingDerivation = dataInput.tapBip32Derivation?.find(d =>
    d.masterFingerprint && Buffer.from(d.masterFingerprint).equals(keyPair.fingerprint)
  )

  if (existingDerivation) {
    // We're already identified as a signer, ensure tapInternalKey is set if needed
    if (!dataInput.tapInternalKey && existingDerivation.pubkey) {
      psbt.data.inputs[inputIndex].tapInternalKey = Buffer.from(existingDerivation.pubkey)
    }
    return
  }

  // If tapInternalKey is already set, check if we should add our derivation
  if (dataInput.tapInternalKey) {
    const internalKey = Buffer.from(dataInput.tapInternalKey)

    // Check if our derived key matches the internal key (simple key-path case)
    if (internalKey.equals(xOnly)) {
      // This is a simple key-path spend with our key as the internal key
      if (!dataInput.tapBip32Derivation) {
        psbt.data.inputs[inputIndex].tapBip32Derivation = []
      }
      psbt.data.inputs[inputIndex].tapBip32Derivation.push({
        masterFingerprint: keyPair.fingerprint,
        path,
        pubkey: xOnly,
        leafHashes: []
      })
    }
    return
  }

  // No tapInternalKey set - try to detect simple single-key case
  const p2tr = bjs.payments.p2tr({
    internalPubkey: xOnly,
    network
  })

  // Check if our single key would generate this output (simple case only)
  // Ensure both are Buffers for proper comparison (p2tr.output might be Uint8Array)
  const p2trOutputBuffer = p2tr.output ? Buffer.from(p2tr.output) : null
  if (p2trOutputBuffer && scriptBuffer.equals(p2trOutputBuffer)) {
    // This is a simple single-key P2TR that we control
    psbt.data.inputs[inputIndex].tapInternalKey = xOnly

    if (!dataInput.tapBip32Derivation) {
      psbt.data.inputs[inputIndex].tapBip32Derivation = []
    }
    psbt.data.inputs[inputIndex].tapBip32Derivation.push({
      masterFingerprint: keyPair.fingerprint,
      path,
      pubkey: xOnly,
      leafHashes: []
    })
  }
}

/* setDerivationsForHDSigner
Purpose: Set all BIP32/BIP371 derivations for HD signers
Param psbt: The PSBT object
Param keyPair: The HD signing keypair
Param network: The network object
Returns: void (modifies psbt in place)
*/
function setDerivationsForHDSigner (psbt, keyPair, network) {
  if (!keyPair?.fingerprint || !keyPair?.publicKey) return
  if (typeof keyPair.derivePath !== 'function') return

  for (let i = 0; i < psbt.data.inputs.length; i++) {
    const dataInput = psbt.data.inputs[i]

    // Get path from proprietary data
    const path = getPathFromInput(dataInput)
    if (!path) continue

    // Derive the child key for this path
    const child = keyPair.derivePath(path)
    if (!child?.publicKey) continue

    // Get the script from the input
    const scriptBuffer = getScriptFromInput(dataInput, psbt, i)
    if (!scriptBuffer) continue

    // Check if this is a taproot input
    if (isP2TRScript(scriptBuffer)) {
      handleTaprootDerivation(psbt, i, dataInput, scriptBuffer, child, keyPair, path, network)
    } else {
      handleNonTaprootDerivation(psbt, i, dataInput, scriptBuffer, child, keyPair, path, network)
    }
  }
}

/* finalizePSBT
Purpose: Finalize PSBT inputs after signing
Param psbt: The PSBT object
Returns: void (modifies psbt in place)
*/
function finalizePSBT (psbt) {
  if (psbt._skipFinalization) return

  try {
    const validator = (pubkey, msghash, signature) => {
      // For Schnorr signatures (Taproot), use appropriate verification
      const isSchnorr = signature && signature.length === 64 && pubkey && pubkey.length === 32

      if (isSchnorr) {
        return ecc.verifySchnorr(msghash, pubkey, signature)
      }
      // ECDSA
      try {
        return ECPair.fromPublicKey(pubkey).verify(msghash, signature)
      } catch (e) {
        return false
      }
    }

    // Try to validate and finalize all inputs at once
    try {
      const allValid = psbt.validateSignaturesOfAllInputs(validator)
      if (allValid) {
        psbt.finalizeAllInputs()
      } else {
        // If not all are valid, try to finalize individually (for partial signing)
        for (let i = 0; i < psbt.data.inputs.length; i++) {
          try {
            psbt.finalizeInput(i, psbt.getFinalScripts)
          } catch (e) {
            // Silent fail - input may already be finalized or not ready
          }
        }
      }
    } catch (e) {
      // If validation throws, try individual finalization as fallback
      for (let i = 0; i < psbt.data.inputs.length; i++) {
        try {
          psbt.finalizeInput(i)
        } catch (e) {
          // Silent fail - input may already be finalized or not ready
        }
      }
    }
  } catch (err) {
    // Silent fail - validation/finalization may not be critical
  }
}

async function signWithKeyPair (psbt, keyPair, network) {
  // For HD signers, set all derivations before signing
  try {
    setDerivationsForHDSigner(psbt, keyPair, network)
  } catch (_) {}

  // Apply polyfill for Taproot signing support
  const { applyPR2137 } = require('./polyfills/psbt-pr2137')
  applyPR2137(psbt)

  // Sign all inputs with the polyfilled method
  psbt.signAllInputsHD(keyPair)

  // Finalize the transaction (optional)
  finalizePSBT(psbt)

  return psbt
}

/* signPSBTWithWIF
Purpose: Sign PSBT with WiF
Param psbt: Required. Partially signed transaction object
Param wif: Required. Private key in WIF format to sign inputs with
Param network: Required. bitcoinjs-lib Network object
Returns: psbt from bitcoinjs-lib
*/
async function signPSBTWithWIF (psbt, wif, network) {
  // Ensure Taproot metadata for key-path spends when missing (WIF/imported cases)
  const keyPair = ECPair.fromWIF(wif, network)
  try {
    setTaprootMetadata(psbt, keyPair.publicKey, network)
  } catch (_) {}
  return await signWithKeyPair(psbt, keyPair, network)
}

/* signWithWIF
Purpose: Sign Result object with WiF
Param res: Required. The resulting object passed in which is assigned from syscointx.createTransaction()/syscointx.createAssetTransaction()
Param wif: Required. Private key in WIF format to sign inputs with, can be array of keys
Param network: Required. bitcoinjs-lib Network object
Returns: psbt from bitcoinjs-lib
*/
async function signWithWIF (psbt, wif, network) {
  if (Array.isArray(wif)) {
    for (const wifKey of wif) {
      psbt = await signPSBTWithWIF(psbt, wifKey, network)
    }
    return psbt
  } else {
    return await signPSBTWithWIF(psbt, wif, network)
  }
}
const genesisByPrefix = {
  sys: '0000022642db0346b6e01c2a397471f4f12e65d4f4251ec96c1f85367a61a7ab',
  tsys: '0000066e1a6b9cfeac8295dce0cc8d9170690a74bc4878cf8a0b412554f5c222',
  bcrt: '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194'
}

// The caller must obtain this status from its trusted, selected Core or Blockbook endpoint.
// This only selects a fee template for explicitly owned addresses; it is not spending authorization.
function shrincsPaymentSuiteActive (network, status) {
  const backend = status?.backend ?? status
  const hrp = network?.bech32
  const genesis = genesisByPrefix[hrp]
  const chain = ({ sys: 'main', tsys: 'test', bcrt: 'regtest' })[hrp]
  const rules = backend?.p2mr
  return !!(genesis && chain && backend?.chain === chain &&
    (!network.hashGenesisBlock || network.hashGenesisBlock === genesis) &&
    (hrp !== 'bcrt' || network.hashGenesisBlock === genesis) &&
    Number.isSafeInteger(backend.blocks) && backend.blocks >= 0 && backend.blocks < Number.MAX_SAFE_INTEGER &&
    rules?.nextBlockHeight === backend.blocks + 1 && rules.genesisHash === genesis &&
    rules.preparationActive === true && rules.shrincsPaymentActive === true &&
    rules.paymentSignatureSuite === 'shrincs-sha256-v1')
}

function paymentAddressFromCommitment (paymentCommitment, network) {
  const genesis = genesisByPrefix[network?.bech32]
  if (!genesis || typeof paymentCommitment !== 'string' || !/^[0-9a-f]{64}$/.test(paymentCommitment) || /^0+$/.test(paymentCommitment)) {
    throw new Error('Invalid Syscoin payment commitment or network')
  }
  const leaf = Buffer.from(bjs.crypto.taggedHash('TapLeaf', Buffer.concat([
    Buffer.from([0xc4, 68, 0x53, 32]), Buffer.from(genesis, 'hex').reverse(),
    Buffer.from([32]), Buffer.from(paymentCommitment, 'hex'), Buffer.from([0xac])
  ])))
  const sibling = Buffer.from(bjs.crypto.taggedHash('TapLeaf', Buffer.from([0xc0, 1, 0x6a])))
  const branch = bjs.crypto.taggedHash('TapBranch', Buffer.concat([leaf, sibling].sort(Buffer.compare)))
  return bjs.address.toBech32(branch, 2, network.bech32)
}

const paymentFreezeTopic = keccak256(Buffer.from('TokenFreezeP2MR(uint64,address,uint256,bytes32)')).slice(2)

// Sysgeth types.Header RLP order. Quantities use minimal big-endian bytes.
// Fixed-width byte strings retain their leading zeroes.
const headerFields = [
  ['parentHash', 32], ['sha3Uncles', 32], ['miner', 20], ['stateRoot', 32],
  ['transactionsRoot', 32], ['receiptsRoot', 32], ['logsBloom', 256],
  ['difficulty'], ['number'], ['gasLimit'], ['gasUsed'], ['timestamp'],
  ['extraData', null], ['mixHash', 32], ['nonce', 8], ['baseFeePerGas'],
  ['withdrawalsRoot', 32], ['blobGasUsed'], ['excessBlobGas'],
  ['parentBeaconBlockRoot', 32], ['requestsHash', 32]
]

function rpcHeaderBytes (block) {
  let length = headerFields.length
  while (length > 15 && block[headerFields[length - 1][0]] == null) length--
  return headerFields.slice(0, length).map(([name, width], index) => {
    const value = block[name]
    if (value == null && index >= 15) return Buffer.alloc(0)
    if (typeof value !== 'string') throw new Error('Missing header field: ' + name)
    if (width === undefined) {
      if (!/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value)) throw new Error('Invalid header quantity: ' + name)
      if (value === '0x0') return Buffer.alloc(0)
      const digits = value.slice(2)
      return Buffer.from(digits.padStart(digits.length + digits.length % 2, '0'), 'hex')
    }
    if (!/^0x(?:[0-9a-f]{2})*$/i.test(value) || (width !== null && value.length !== 2 + 2 * width)) {
      throw new Error('Invalid header bytes: ' + name)
    }
    return Buffer.from(value.slice(2), 'hex')
  })
}

function checkProofHeader (proofHeader, canonicalHeader, minimumLength) {
  // eth-object retains fields through London. Check every retained field;
  // the canonical hash below commits to all RPC header fields.
  if (proofHeader.length < minimumLength || proofHeader.length > canonicalHeader.length ||
      !proofHeader.every((field, i) => Buffer.from(field).equals(canonicalHeader[i]))) {
    throw new Error('Proof header mismatch')
  }
}

// Select the trusted network and pinned manager here. A deposit or RPC
// response cannot choose another vault. Caller-owned providers stay open.
async function buildFrameEthProof (assetOpts) {
  let owned
  try {
    if (!assetOpts.provider) {
      if (typeof assetOpts.web3url !== 'string' || !assetOpts.web3url) throw new Error('Missing NEVM RPC URL')
      owned = new JsonRpcProvider(assetOpts.web3url, assetOpts.network?.bech32 === 'sys' ? 57 : 5700, { staticNetwork: true })
    }
    return await require('./frame-proof').buildProof(assetOpts.provider || owned, assetOpts, {
      headerBytes: rpcHeaderBytes,
      genesis: genesisByPrefix[assetOpts.network?.bech32],
      vault: VaultManager.toLowerCase(),
      legacyTopic: '0x' + tokenFreezeFunction,
      paymentTopic: '0x' + paymentFreezeTopic,
      paymentAddress: paymentAddressFromCommitment
    })
  } catch (err) {
    return err instanceof Error ? err : new Error('Frame proof failed')
  } finally {
    if (owned) owned.destroy()
  }
}

/* buildEthProof
Purpose: Build Ethereum SPV proof using eth-proof library
Param assetOpts: Required. Object containing web3url and ethtxid fields populated
Returns: Returns JSON object in response, SPV proof object in JSON
*/
async function buildEthProof (assetOpts) {
  if (assetOpts.frameDepositsOnly === true) return buildFrameEthProof(assetOpts)
  if (assetOpts.frameDepositsOnly !== undefined && assetOpts.frameDepositsOnly !== false) {
    return new Error('Invalid Frame deposit policy')
  }
  const { VerifyProof, GetProof } = require('eth-proof')
  const { encode } = require('eth-util-lite')
  const { Log } = require('eth-object')
  const { Transaction } = require('ethers/transaction')
  const ethProof = new GetProof(assetOpts.web3url)
  const web3Provider = new JsonRpcProvider(assetOpts.web3url)
  try {
    const txHash = assetOpts.ethtxid.startsWith('0x') ? assetOpts.ethtxid : `0x${assetOpts.ethtxid}`
    let result = await ethProof.transactionProof(txHash)
    const txObj = await VerifyProof.getTxFromTxProofAt(result.txProof, result.txIndex)
    const serialized = txObj.serialize()
    if (keccak256(serialized) !== txHash.toLowerCase()) throw new Error('Proven transaction hash mismatch')
    const transaction = Transaction.from('0x' + serialized.toString('hex'))
    if (transaction.to?.toLowerCase() !== VaultManager.toLowerCase()) throw new Error('Proven transaction must call the vault directly')
    if (![0, 1, 2].includes(transaction.type)) throw new Error('Unsupported vault transaction type')
    const txvalue = txObj.hex.substring(2) // Core expects the transaction payload without its type prefix
    let destinationaddress
    let paymentCommitment
    const txroot = result.header[4].toString('hex')
    const txRootFromProof = VerifyProof.getRootFromProof(result.txProof)
    if (txroot !== txRootFromProof.toString('hex')) {
      throw new Error('TxRoot mismatch')
    }
    const txparentnodes = encode(result.txProof).toString('hex')
    const txpath = encode(result.txIndex).toString('hex')
    const height = BigInt('0x' + (result.header[8].toString('hex') || '0'))
    if (height > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid proof block number')
    const blocknumber = Number(height)
    const block = await web3Provider.send('eth_getBlockByNumber', ['0x' + height.toString(16), false])
    if (!block || !/^0x[0-9a-f]{64}$/i.test(block.hash)) throw new Error('Invalid RPC block')
    const canonicalHeader = rpcHeaderBytes(block)
    checkProofHeader(result.header, canonicalHeader, block.baseFeePerGas == null ? 15 : 16)
    const blockhash = keccak256(encode(canonicalHeader)).slice(2)
    if (blockhash !== block.hash.slice(2).toLowerCase()) throw new Error('BlockHash mismatch')
    const txIndex = Number(result.txIndex)
    if (!Number.isSafeInteger(txIndex) || txIndex < 0 || block.transactions?.[txIndex]?.toLowerCase() !== txHash.toLowerCase()) {
      throw new Error('Transaction index mismatch')
    }
    const receiptroot = canonicalHeader[5].toString('hex')
    result = await ethProof.receiptProof(txHash)
    checkProofHeader(result.header, canonicalHeader, block.baseFeePerGas == null ? 15 : 16)
    if (Number(result.txIndex) !== txIndex) throw new Error('Receipt index mismatch')
    const txReceipt = await VerifyProof.getReceiptFromReceiptProofAt(result.receiptProof, result.txIndex)
    if (!Buffer.from(txReceipt.postTransactionState).equals(Buffer.from([1]))) throw new Error('Proven transaction did not succeed')
    const receiptRootFromProof = VerifyProof.getRootFromProof(result.receiptProof)
    if (receiptroot !== receiptRootFromProof.toString('hex')) {
      throw new Error('ReceiptRoot mismatch')
    }
    const receiptparentnodes = encode(result.receiptProof).toString('hex')
    const receiptvalue = txReceipt.hex.substring(2) // remove hex prefix
    const expected = assetOpts.expectedPayment
    let amount
    let assetguid
    for (const rawLog of txReceipt.setOfLogs) {
      const log = Log.fromRaw(rawLog).toObject()
      const topic = log.topics?.[0]?.toString('hex').toLowerCase()
      if (log.address.toLowerCase() !== VaultManager.toLowerCase() ||
          (topic !== paymentFreezeTopic && topic !== tokenFreezeFunction)) continue
      if (log.topics.length !== 3) throw new Error('Invalid vault freeze topics')
      const guid = web3.utils.hexToNumberString('0x' + log.topics[1].toString('hex'))
      if (topic === tokenFreezeFunction) {
        if (expected) throw new Error('Proven payment does not match the transfer')
        if (txReceipt.setOfLogs.length > 10) throw new Error('Legacy mint receipt exceeds ten logs')
        const decoded = web3.eth.abi.decodeParameters(['uint', 'string'], log.data)
        amount = decoded[0].toString()
        destinationaddress = decoded[1].trim()
        assetguid = guid
        break
      }
      if (!/^0x[0-9a-f]{128}$/i.test(log.data)) throw new Error('Invalid vault payment data')
      if (!/^0{48}[0-9a-f]{16}$/i.test(log.topics[1].toString('hex')) ||
          !/^0{24}[0-9a-f]{40}$/i.test(log.topics[2].toString('hex')) || guid === '0') throw new Error('Invalid vault payment topics')
      const decoded = web3.eth.abi.decodeParameters(['uint256', 'bytes32'], log.data)
      const commitment = decoded[1].slice(2)
      const destination = paymentAddressFromCommitment(commitment, assetOpts.network)
      const payer = '0x' + log.topics[2].toString('hex').slice(-40)
      if (expected && (commitment !== expected.commitment || destination !== expected.destination ||
          decoded[0].toString() !== expected.amount || guid !== expected.assetGuid || payer !== expected.freezer?.toLowerCase())) {
        throw new Error('Proven payment does not match the transfer')
      }
      paymentCommitment = commitment
      destinationaddress = destination
      assetguid = guid
      amount = decoded[0].toString()
      break
    }
    if (amount === undefined) throw new Error('Proven payment does not match the transfer')
    const ethtxid = keccak256(Buffer.from(txvalue, 'hex')).slice(2)
    return { ethtxid, blockhash, assetguid, paymentCommitment, destinationaddress, amount, txvalue, txroot, txparentnodes, txpath, blocknumber, receiptvalue, receiptroot, receiptparentnodes }
  } catch (e) {
    console.log('Exception: ' + e.message)
    return e
  }
}

/* sanitizeBlockbookUTXOs
Purpose: Sanitize backend provider UTXO objects to be useful for this library
Param sysFromXpubOrAddress: Required. The XPUB or address that was called to fetch UTXOs
Param utxoObj: Required. Backend provider UTXO JSON object to be sanitized
Param network: Optional. Defaults to Syscoin Mainnet.
Param txOpts: Optional. If its passed in we use assetWhiteList field of options to skip over (if assetWhiteList is null) UTXO's
Param assetMap: Optional. Destination outputs for transaction requiring UTXO sanitizing, used in assetWhiteList check described above
Param excludeZeroConf: Optional. False by default. Filtering out 0 conf UTXO, new/update/send asset transactions must use confirmed inputs only as per Syscoin Core mempool policy
Returns: Returns sanitized UTXO object for use internally in this library
*/
function sanitizeBlockbookUTXOs (sysFromXpubOrAddress, utxoObj, network, txOpts, assetMap, excludeZeroConf) {
  if (!txOpts) {
    txOpts = { rbf: false }
  }
  // Bitcoin and Syscoin regtest share bcrt and base58 versions.
  const syscoinRegtest = network.bech32 === 'bcrt' && network.hashGenesisBlock === '28a2c2d251f46fac05ade79085cbcb2ae4ec67ea24f1f1c7b40a348c00521194'
  const syscoinP2MR = syscoinRegtest || network.bech32 === 'sys' || network.bech32 === 'tsys'
  const funding = txOpts.p2pkhFunding
  const p2pkh = typeof funding?.compressed === 'boolean' && !txOpts.blobHash &&
    bjs.address.toOutputScript(funding.address, network)[0] === bitcoinops.OP_DUP
  const ownedShrincs = new Set()
  const scoped = txOpts.shrincsPayment
  const releaseActive = scoped !== undefined && shrincsPaymentSuiteActive(network, scoped?.status)
  let shrincsAddresses
  if (scoped !== undefined) {
    if (!releaseActive || !Array.isArray(scoped.addresses)) throw new Error('Inactive or mismatched SHRINCS payment profile')
    shrincsAddresses = scoped.addresses
  } else if (syscoinRegtest) {
    // Compatibility for callers pinned to the pre-release test API. Never authorizes a public network.
    shrincsAddresses = Array.isArray(txOpts.regtestShrincsPaymentAddresses) ? txOpts.regtestShrincsPaymentAddresses : []
  }
  if (shrincsAddresses) {
    if (shrincsAddresses.length > 5120) throw new Error('SHRINCS payment window too large')
    for (const address of shrincsAddresses) {
      const decoded = bjs.address.fromBech32(address)
      if (decoded.prefix !== network.bech32 || decoded.version !== 2 || decoded.data.length !== 32) throw new Error('Invalid SHRINCS payment address')
      ownedShrincs.add(address)
    }
  }
  const sanitizedUtxos = { utxos: [], assets: new Map() }
  // An already-sanitized object always carries an assets Map, empty or not, so a
  // Map must not be read as a legacy top-level assets collection. Raw modern
  // asset UTXOs may be appended to a previously sanitized result and legitimately
  // introduce GUIDs that are not present in the existing Map yet.
  const hasTopLevelAssets = Object.prototype.hasOwnProperty.call(utxoObj, 'assets') &&
    !(utxoObj.assets instanceof Map)
  if (Array.isArray(utxoObj)) {
    utxoObj.utxos = utxoObj
  }
  if (utxoObj.assets) {
    // A Map means this object has already been sanitized: its entries are
    // internal assetObj values keyed by guid, not raw Blockbook asset records.
    // Copy them through rather than re-parsing them as raw records.
    if (utxoObj.assets instanceof Map) {
      utxoObj.assets.forEach((assetObj, assetGuid) => {
        sanitizedUtxos.assets.set(assetGuid, assetObj)
      })
    } else {
      utxoObj.assets.forEach(asset => {
        const assetObj = {}
        if (asset.contract) {
          asset.contract = asset.contract.replace(/^0x/, '')
          assetObj.contract = Buffer.from(asset.contract, 'hex')
        }
        assetObj.maxsupply = new BN(asset.maxSupply)
        assetObj.precision = asset.decimals

        sanitizedUtxos.assets.set(asset.assetGuid, assetObj)
      })
    }
  }
  if (utxoObj.utxos) {
    utxoObj.utxos.forEach(utxo => {
      // xpub queries will return utxo.address and address queries should use sysFromXpubOrAddress as address is not provided
      utxo.address = utxo.address || sysFromXpubOrAddress
      if (excludeZeroConf && utxo.confirmations <= 0) {
        return
      }
      // Normalize per UTXO so that sanitizing is idempotent: an entry may arrive raw
      // from Blockbook (txid, string value) or already sanitized (txId, BN value), and
      // a single list may mix both. Policy below is applied to every entry regardless.
      const txId = utxo.txId !== undefined ? utxo.txId : utxo.txid
      const newUtxo = { type: 'LEGACY', address: utxo.address, txId, path: utxo.path, vout: utxo.vout, value: web3.utils.toBN(utxo.value), locktime: utxo.locktime, confirmations: utxo.confirmations }
      if (newUtxo.address.toLowerCase().startsWith(network.bech32 + '1')) {
        newUtxo.type = 'BECH32'
        if (syscoinP2MR) {
          try {
            const decoded = bjs.address.fromBech32(newUtxo.address)
            if (decoded.prefix === network.bech32 && decoded.version === 2 && decoded.data.length === 32) {
              // A v2 program hides its leaf. Only a wallet-owned address identifies its signing profile.
              newUtxo.type = ownedShrincs.has(newUtxo.address) || (scoped === undefined && syscoinRegtest && txOpts.regtestShrincsPaymentAddress === newUtxo.address)
                ? 'P2MR_SHRINCS_STATELESS'
                : 'P2MR'
            }
          } catch (_) {
            // Address-to-script conversion reports the invalid address when building the PSBT.
          }
        }
      }
      if (utxo.assetInfo) {
        const assetGuid = utxo.assetInfo.assetGuid
        newUtxo.assetInfo = { assetGuid, value: web3.utils.toBN(utxo.assetInfo.value) }
        // Current Blockbook returns asset metadata on each UTXO without the
        // legacy top-level assets collection. Preserve the internal Map shape;
        // asset selection and accounting use the authoritative UTXO assetInfo.
        if (!sanitizedUtxos.assets.has(assetGuid)) {
          if (hasTopLevelAssets) {
            return
          }
          sanitizedUtxos.assets.set(assetGuid, {})
        }
        // not sending this asset (assetMap) and assetWhiteList option if set with this asset will skip this check, by default this check is done and inputs will be skipped
        if ((!assetMap || !assetMap.has(assetGuid)) && (txOpts.assetWhiteList && !txOpts.assetWhiteList.has(assetGuid))) {
          console.log('SKIPPING utxo')
          return
        }
      }
      if (p2pkh && !utxo.assetInfo && newUtxo.address === funding.address) {
        newUtxo.p2pkhCompressed = funding.compressed
      }
      sanitizedUtxos.utxos.push(newUtxo)
    })
  }

  return sanitizedUtxos
}

/* getMemoFromScript
Purpose: Return memo from a script, null otherwise
Param script: Required. OP_RETURN script output
Param memoHeader: Required. Memo prefix, application specific
*/
function getMemoFromScript (script, memoHeader) {
  // Normalize to Buffer for v7 (scripts may be Uint8Array)
  if (!Buffer.isBuffer(script)) script = Buffer.from(script)
  const pos = script.indexOf(memoHeader)
  if (pos >= 0) {
    return script.slice(pos + memoHeader.length)
  }
  return null
}

/* getMemoFromOpReturn
Purpose: Return memo from an array of outputs by finding the OP_RETURN output and extracting the memo from the script, return null if not found
Param outputs: Required. Tx output array
Param memoHeader: Optional. Memo prefix, application specific. If not passed in just return the raw opreturn script if found.
*/
function getMemoFromOpReturn (outputs, memoHeader) {
  for (let i = 0; i < outputs.length; i++) {
    const output = outputs[i]
    if (output.script) {
      // find opreturn
      const chunks = bjs.script.decompile(output.script)
      if (chunks[0] === bitcoinops.OP_RETURN) {
        if (memoHeader) {
          return getMemoFromScript(chunks[1], memoHeader)
        } else {
          return Buffer.isBuffer(chunks[1]) ? chunks[1] : Buffer.from(chunks[1])
        }
      }
    }
  }
  return null
}

/* getAllocationsFromTx
Purpose: Return allocation information for an asset transaction. Pass through to syscointx-js
Param tx: Required. bitcoinjs transaction
*/
function getAllocationsFromTx (tx) {
  return syscointx.getAllocationsFromTx(tx) || []
}

/* setTransactionMemo
Purpose: Return transaction with memo appended to the inside of the OP_RETURN output, return null if not found
Param rawHex: Required. Raw transaction hex
Param memoHeader: Required. Memo prefix, application specific
Param buffMemo: Required. Buffer memo to put into the transaction
*/
function setTransactionMemo (rawHex, memoHeader, buffMemo) {
  const txn = bjs.Transaction.fromHex(rawHex)
  let processed = false
  if (!buffMemo) {
    return txn
  }
  for (let key = 0; key < txn.outs.length; key++) {
    const out = txn.outs[key]
    const chunksIn = bjs.script.decompile(out.script)
    if (chunksIn[0] !== bjs.opcodes.OP_RETURN) {
      continue
    }
    txn.outs.splice(key, 1)
    const updatedData = [chunksIn[1], memoHeader, buffMemo]
    txn.addOutput(bjs.payments.embed({ data: [Buffer.concat(updatedData)] }).output, BigInt(0))
    processed = true
    break
  }
  if (processed) {
    const memoRet = getMemoFromOpReturn(txn.outs, memoHeader)
    if (!memoRet || !memoRet.equals(buffMemo)) {
      return null
    }
    return txn
  }
  const updatedData = [memoHeader, buffMemo]
  txn.addOutput(bjs.payments.embed({ data: [Buffer.concat(updatedData)] }).output, BigInt(0))
  const memoRet = getMemoFromOpReturn(txn.outs, memoHeader)
  if (!memoRet || !memoRet.equals(buffMemo)) {
    return null
  }
  return txn
}
function setPoDA (bjstx, blobData) {
  if (!blobData) {
    return
  }
  const commitment = syscointx.getPoDAFromTx(bjstx)
  if (!commitment) throw new Error('Missing signed PoDA commitment')
  const output = bjstx.outs.find(out => out.script[0] === bjs.opcodes.OP_RETURN)
  // Core extracts the CompactSize-framed vector and restores this signed output in place.
  const payload = syscointx.bufferUtils.serializePoDA({ blobHash: commitment.blobHash, blobData })
  output.script = bjs.payments.embed({ data: [payload] }).output
}
function copyPSBT (psbt, networkIn, outputIndexToModify, outputScript) {
  const psbtNew = new bjs.Psbt({ network: networkIn })
  psbtNew.setVersion(psbt.version)
  const txInputs = psbt.txInputs
  for (let i = 0; i < txInputs.length; i++) {
    const input = txInputs[i]
    const dataInput = psbt.data.inputs[i]
    const inputObj = {
      hash: input.hash,
      index: input.index,
      sequence: input.sequence,
      bip32Derivation: dataInput.bip32Derivation || []
    }
    if (dataInput.nonWitnessUtxo) {
      inputObj.nonWitnessUtxo = dataInput.nonWitnessUtxo
    } else if (dataInput.witnessUtxo) {
      inputObj.witnessUtxo = dataInput.witnessUtxo
    }
    psbtNew.addInput(inputObj)
    // Copy Taproot and other PSBT input fields
    if (dataInput.tapInternalKey) { psbtNew.data.inputs[i].tapInternalKey = dataInput.tapInternalKey }
    if (dataInput.tapBip32Derivation) { psbtNew.data.inputs[i].tapBip32Derivation = dataInput.tapBip32Derivation.slice() }
    if (dataInput.tapLeafScript) { psbtNew.data.inputs[i].tapLeafScript = dataInput.tapLeafScript.slice() }
    if (dataInput.tapMerkleRoot) { psbtNew.data.inputs[i].tapMerkleRoot = dataInput.tapMerkleRoot }
    if (dataInput.sighashType !== undefined) { psbtNew.data.inputs[i].sighashType = dataInput.sighashType }
    if (dataInput.finalScriptWitness) { psbtNew.data.inputs[i].finalScriptWitness = dataInput.finalScriptWitness }
    if (dataInput.finalScriptSig) { psbtNew.data.inputs[i].finalScriptSig = dataInput.finalScriptSig }
    if (dataInput.unknownKeyVals) {
      dataInput.unknownKeyVals.forEach(unknownKeyVal => {
        psbtNew.addUnknownKeyValToInput(i, unknownKeyVal)
      })
    }
  }
  const txOutputs = psbt.txOutputs
  for (let i = 0; i < txOutputs.length; i++) {
    const output = txOutputs[i]
    if (i === outputIndexToModify) {
      psbtNew.addOutput({
        script: outputScript,
        address: outputScript,
        value: output.value
      })
    } else {
      psbtNew.addOutput(output)
      // Copy output unknowns and asset metadata if present
      const dataOutput = psbt.data.outputs[i]
      if (dataOutput) {
        if (dataOutput.tapBip32Derivation) { psbtNew.data.outputs[i].tapBip32Derivation = dataOutput.tapBip32Derivation.slice() }
        if (dataOutput.unknownKeyVals) {
          dataOutput.unknownKeyVals.forEach(unknownKeyVal => {
            psbtNew.addUnknownKeyValToOutput(i, unknownKeyVal)
          })
        }
      }
    }
  }
  return psbtNew
}

/* HDSigner
Purpose: Manage HD wallet and accounts, connects to SyscoinJS object
Param mnemonic: Required. Bip32 seed phrase
Param password: Optional. Encryption password for local storage on web clients
Param isTestnet: Optional. Is using testnet network?
Param networks: Optional. Defaults to Syscoin network. bitcoinjs-lib network settings for coin being used.
Param SLIP44: Optional. SLIP44 value for the coin, see: https://github.com/satoshilabs/slips/blob/master/slip-0044.md
Param pubTypes: Optional. Defaults to Syscoin ZPub/VPub types. Specific ZPub for bip84 and VPub for testnet
*/
function Signer (password, isTestnet, networks, SLIP44, pubTypes) {
  this.isTestnet = isTestnet || false
  this.networks = networks || syscoinNetworks
  this.password = password
  this.SLIP44 = this.isTestnet ? 1 : (SLIP44 !== undefined ? SLIP44 : syscoinSLIP44)
  if (!this.isTestnet) {
    this.network = this.networks.mainnet || syscoinNetworks.mainnet
  } else {
    this.network = this.networks.testnet || syscoinNetworks.testnet
  }

  this.pubTypes = pubTypes || syscoinZPubTypes
  this.accounts = new Map() // Map<number, BIP84Account>
  this.changeIndex = -1
  this.receivingIndex = -1
  this.accountIndex = 0
  this.setIndexFlag = 0
}

function HDSigner (mnemonicOrZprv, password, isTestnet, networks, SLIP44, pubTypes, bipNum) {
  this.Signer = new Signer(password, isTestnet, networks, SLIP44, pubTypes)
  this.mnemonicOrZprv = mnemonicOrZprv // can be mnemonic or zprv
  this.changeIndex = -1
  this.receivingIndex = -1
  this.importMethod = 'fromSeed'

  // Check if input is an extended private key (zprv/tprv/vprv/xprv)
  const isZprv = mnemonicOrZprv.startsWith('zprv') || mnemonicOrZprv.startsWith('tprv') ||
                 mnemonicOrZprv.startsWith('vprv') || mnemonicOrZprv.startsWith('xprv')

  if (isZprv) {
    this.importMethod = 'fromBase58'
    /* eslint new-cap: ["error", { "newIsCap": false }] */
    this.fromMnemonic = new BIP84.fromZPrv(
      mnemonicOrZprv,
      this.Signer.pubTypes,
      this.Signer.networks || syscoinNetworks
    )
  } else {
    /* eslint new-cap: ["error", { "newIsCap": false }] */
    this.fromMnemonic = new BIP84.fromMnemonic(mnemonicOrZprv, this.Signer.password, this.Signer.isTestnet, this.Signer.SLIP44, this.Signer.pubTypes, this.Signer.network)
  }

  // Always initialize with account 0 - state management handled by parent application
  this.createAccountAtIndex(0, bipNum, isZprv ? mnemonicOrZprv : undefined)
}

/* signPSBT
Purpose: Sign PSBT with XPUB information from HDSigner
Param psbt: Required. Partially signed transaction object
Returns: psbt from bitcoinjs-lib
*/
HDSigner.prototype.signPSBT = async function (psbt) {
  // Pass network info along with the keyPair
  const keyPair = this.getRootNode()
  return await signWithKeyPair(psbt, keyPair, this.Signer.network)
}

/* sign
Purpose: Create signing information based on HDSigner (if set) and call signPSBT() to actually sign
Param psbt: Required. PSBT object from bitcoinjs-lib
Returns: psbt from bitcoinjs-lib
*/
HDSigner.prototype.sign = async function (psbt) {
  return await this.signPSBT(psbt)
}

/* getMasterFingerprint
Purpose: Get master seed fingerprint used for signing with bitcoinjs-lib PSBT's
Returns: bip32 root master fingerprint
*/
HDSigner.prototype.getMasterFingerprint = function () {
  return this.getRootNode().fingerprint
}

HDSigner.prototype.deriveAccount = function (index, bipNum) {
  if (bipNum === undefined) {
    bipNum = 44
  }
  if (this.Signer.pubTypes === syscoinZPubTypes ||
    this.Signer.pubTypes === bitcoinZPubTypes) {
    bipNum = 84
  }
  return this.fromMnemonic.deriveAccount(index, bipNum)
}

/* setAccountIndex
Purpose: Set HD account based on accountIndex number passed in so HD indexes (change/receiving) will be updated accordingly to this account
Param accountIndex: Required. Account number to use
*/
Signer.prototype.setAccountIndex = function (accountIndex) {
  if (!this.accounts.has(accountIndex)) {
    console.log('Account does not exist, use createAccountAtIndex to create it first...')
    return
  }
  if (this.accountIndex !== accountIndex) {
    this.changeIndex = -1
    this.receivingIndex = -1
    this.accountIndex = accountIndex
  }
}

HDSigner.prototype.setAccountIndex = function (accountIndex) {
  this.Signer.setAccountIndex(accountIndex)
}

/* restore method removed - state management handled by parent application */

/* backup method removed - state management handled by parent application */

/* getNewChangeAddress
Purpose: Get new address for sending change to
Param skipIncrement: Optional. If we should not count the internal change index counter (if you want to get the same change address in the future)
Param bipNum: Optional. If you want the address derivated in regard of an specific bip number
Returns: string address used for change outputs
*/
Signer.prototype.getNewChangeAddress = async function (skipIncrement, bipNum) {
  if (this.changeIndex === -1 && this.blockbookURL) {
    let res = await fetchBackendAccount(this.blockbookURL, this.getAccountXpub(), 'tokens=used&details=tokens', true, this)
    if (res === null) {
      // try once more in case it fails for some reason
      res = await fetchBackendAccount(this.blockbookURL, this.getAccountXpub(), 'tokens=used&details=tokens', true, this)
      if (res === null) {
        throw new Error('Could not update XPUB change index')
      }
    }
  }
  const address = this.createAddress(this.changeIndex + 1, true, bipNum)
  if (address) {
    if (!skipIncrement) {
      this.changeIndex++
    }
    return address
  }

  return null
}
HDSigner.prototype.getNewChangeAddress = async function (skipIncrement, bipNum) {
  return this.Signer.getNewChangeAddress(skipIncrement, bipNum)
}

/* getNewReceivingAddress
Purpose: Get new address for sending coins to
Param skipIncrement: Optional. If we should not count the internal receiving index counter (if you want to get the same address in the future)
Param bipNum: Optional. If you want the address derivated in regard of an specific bip number
Returns: string address used for receiving outputs
*/
Signer.prototype.getNewReceivingAddress = async function (skipIncrement, bipNum) {
  if (this.receivingIndex === -1 && this.blockbookURL) {
    let res = await fetchBackendAccount(this.blockbookURL, this.getAccountXpub(), 'tokens=used&details=tokens', true, this)
    if (res === null) {
      // try once more in case it fails for some reason
      res = await fetchBackendAccount(this.blockbookURL, this.getAccountXpub(), 'tokens=used&details=tokens', true, this)
      if (res === null) {
        throw new Error('Could not update XPUB receiving index')
      }
    }
  }
  const address = this.createAddress(this.receivingIndex + 1, false, bipNum)
  if (address) {
    if (!skipIncrement) {
      this.receivingIndex++
    }
    return address
  }

  return null
}

HDSigner.prototype.getNewReceivingAddress = async function (skipIncrement, bipNum) {
  return this.Signer.getNewReceivingAddress(skipIncrement, bipNum)
}

HDSigner.prototype.createAccountAtIndex = function (index, bipNum, zprv) {
  if (index < 0 || index > 2147483647) { // BIP32 limit
    throw new Error('Invalid account index')
  }

  this.Signer.changeIndex = -1
  this.Signer.receivingIndex = -1

  const zPrivate = zprv || (this.mnemonicOrZprv.startsWith('zprv') || this.mnemonicOrZprv.startsWith('tprv') ||
                           this.mnemonicOrZprv.startsWith('vprv') || this.mnemonicOrZprv.startsWith('xprv'))
    ? this.mnemonicOrZprv
    : null

  const child = zPrivate || this.deriveAccount(index, bipNum)
  this.Signer.accountIndex = index
  /* eslint new-cap: ["error", { "newIsCap": false }] */
  this.Signer.accounts.set(index, new BIP84.fromZPrv(child, this.Signer.pubTypes, this.Signer.networks || syscoinNetworks))
  return index
}

HDSigner.prototype.createAccount = function (bipNum, zprv) {
  // Find the next index after the highest existing index
  let nextIndex = 0
  if (this.Signer.accounts.size > 0) {
    const maxIndex = Math.max(...this.Signer.accounts.keys())
    nextIndex = maxIndex + 1
  }
  return this.createAccountAtIndex(nextIndex, bipNum, zprv)
}

/* getAccountXpub
Purpose: Get XPUB for account, useful for public provider lookups based on XPUB accounts
Returns: string representing hex XPUB
*/
Signer.prototype.getAccountXpub = function () {
  const account = this.accounts.get(this.accountIndex)
  if (!account) {
    throw new Error(`Account ${this.accountIndex} not found`)
  }
  return account.getAccountPublicKey()
}
HDSigner.prototype.getAccountXpub = function () {
  return this.Signer.getAccountXpub()
}

/* setLatestIndexesFromXPubTokens
Purpose: Sets the change and receiving indexes from XPUB tokens passed in, from a backend provider response
Param tokens: Required. XPUB tokens from provider response to XPUB account details.
*/
Signer.prototype.setLatestIndexesFromXPubTokens = function (tokens) {
  this.setIndexFlag++
  // concurrency check make sure you don't execute this logic while it is already running as signer state is updated here
  // also in case there is some bug in the code that prevents it ever from being called because this.setIndexFlag = 0 doesn't happen we
  // stop worrying about the flag after it reached 100 attempts
  if (this.setIndexFlag > 1 && this.setIndexFlag < 100) {
    return
  }
  if (tokens) {
    tokens.forEach(token => {
      if (!token.transfers || !token.path) {
        return
      }
      const transfers = parseInt(token.transfers, 10)
      if (token.path && transfers > 0) {
        const splitPath = token.path.split('/')
        if (splitPath.length >= 6) {
          const change = parseInt(splitPath[4], 10)
          const index = parseInt(splitPath[5], 10)
          if (change === 1) {
            if (index > this.changeIndex) {
              this.changeIndex = index
            }
          } else if (index > this.receivingIndex) {
            this.receivingIndex = index
          }
        }
      }
    })
  }
  this.setIndexFlag = 0
}
HDSigner.prototype.setLatestIndexesFromXPubTokens = function (tokens) {
  this.Signer.setLatestIndexesFromXPubTokens(tokens)
}

/* getAccountIndexes
Purpose: Get all account indexes that have been created
Returns: Array of account indexes sorted numerically
*/
Signer.prototype.getAccountIndexes = function () {
  return Array.from(this.accounts.keys()).sort((a, b) => a - b)
}
HDSigner.prototype.getAccountIndexes = function () {
  return this.Signer.getAccountIndexes()
}
Signer.prototype.createAddress = function (addressIndex, isChange, bipNum) {
  if (bipNum === undefined) {
    bipNum = 44
  }
  if (this.pubTypes === syscoinZPubTypes ||
    this.pubTypes === bitcoinZPubTypes) {
    bipNum = 84
  }
  const account = this.accounts.get(this.accountIndex)
  if (!account) {
    throw new Error(`Account ${this.accountIndex} not found`)
  }
  return account.getAddress(addressIndex, isChange, bipNum)
}
HDSigner.prototype.createAddress = function (addressIndex, isChange, bipNum) {
  return this.Signer.createAddress(addressIndex, isChange, bipNum)
}
/* createKeypair
Purpose: Sets the change and receiving indexes from XPUB tokens passed in, from a backend provider response
Param addressIndex: Optional. HD path address index. If not provided uses the stored change/recv indexes for the last path prefix
Param isChange: Optional. HD path change marker
Returns: bitcoinjs-lib keypair derived from address index and change market
*/
HDSigner.prototype.createKeypair = function (addressIndex, isChange) {
  let recvIndex = isChange ? this.changeIndex : this.receivingIndex
  if (addressIndex) {
    recvIndex = addressIndex
  }
  const account = this.Signer.accounts.get(this.Signer.accountIndex)
  if (!account) {
    throw new Error(`Account ${this.Signer.accountIndex} not found`)
  }
  return account.getKeypair(recvIndex, isChange)
}

/* getHDPath
Purpose: Gets current HDPath from signer context
Param addressIndex: Optional. HD path address index. If not provided uses the stored change/recv indexes for the last path prefix
Param isChange: Optional. HD path change marker
Param bipNum: Optional. BIP number to use for HD path. Defaults to 44
Returns: bip32 path string
*/
Signer.prototype.getHDPath = function (addressIndex, isChange, bipNum) {
  const changeNum = isChange ? '1' : '0'
  if (bipNum === undefined) {
    bipNum = 44
  }
  if (this.pubTypes === syscoinZPubTypes ||
    this.pubTypes === bitcoinZPubTypes) {
    bipNum = 84
  }
  let recvIndex = isChange ? this.changeIndex : this.receivingIndex
  if (addressIndex) {
    recvIndex = addressIndex
  }
  const keypath = 'm/' + bipNum + "'/" + this.SLIP44 + "'/" + this.accountIndex + "'/" + changeNum + '/' + recvIndex
  return keypath
}
HDSigner.prototype.getHDPath = function (addressIndex, isChange, bipNum) {
  return this.Signer.getHDPath(addressIndex, isChange, bipNum)
}
/* getAddressFromKeypair
Purpose: Takes keypair and gives back a p2wpkh address
Param keyPair: Required. bitcoinjs-lib keypair
Returns: string p2wpkh address
*/
HDSigner.prototype.getAddressFromKeypair = function (keyPair) {
  const payment = bjs.payments.p2wpkh({
    pubkey: keyPair.publicKey,
    network: this.Signer.network
  })
  return payment.address
}
/* getAddressFromPubKey
Purpose: Takes pubkey and gives back a p2wpkh address
Param pubkey: Required. bitcoinjs-lib public key
Returns: string p2wpkh address
*/
Signer.prototype.getAddressFromPubKey = function (pubkey) {
  const payment = bjs.payments.p2wpkh({
    pubkey,
    network: this.network
  })
  return payment.address
}
HDSigner.prototype.getAddressFromPubKey = function (pubkey) {
  return this.Signer.getAddressFromPubKey(pubkey)
}

/* deriveKeypair
Purpose: Takes an HD path and derives keypair from it
Param keypath: Required. HD BIP32 path of key desired based on internal seed and network
Returns: bitcoinjs-lib keypair
*/
HDSigner.prototype.deriveKeypair = function (keypath) {
  const rootNode = this.getRootNode()
  const keyPair = rootNode.derivePath(keypath)
  return !keyPair ? null : keyPair
}

/* derivePubKey
Purpose: Takes an HD path and derives keypair from it, returns pubkey
Param keypath: Required. HD BIP32 path of key desired based on internal seed and network
Returns: bitcoinjs-lib pubkey
*/
HDSigner.prototype.derivePubKey = function (keypath) {
  const rootNode = this.getRootNode()
  const keyPair = rootNode.derivePath(keypath)
  return !keyPair ? null : keyPair.publicKey
}

/* getRootNode
Purpose: Returns HDSigner's BIP32 root node
Returns: BIP32 root node representing the seed
*/
HDSigner.prototype.getRootNode = function () {
  // For fromBase58 (extended private keys), create network with appropriate version bytes
  let network = this.Signer.network

  if (this.importMethod === 'fromBase58') {
    // Create a custom network with the zprv/zpub version bytes for parsing
    const baseNetwork = this.Signer.isTestnet ? bitcoinNetworks.testnet : bitcoinNetworks.mainnet
    const pubTypesAll = this.Signer.pubTypes || bitcoinZPubTypes
    const pubTypes = this.Signer.isTestnet ? pubTypesAll.testnet : pubTypesAll.mainnet

    network = {
      ...baseNetwork,
      bip32: {
        public: parseInt(pubTypes.vpub || pubTypes.zpub, 16),
        private: parseInt(pubTypes.vprv || pubTypes.zprv, 16)
      }
    }
  }

  if (this.importMethod === 'fromBase58') {
    return bip32.fromBase58(this.mnemonicOrZprv, network)
  }
  return bip32.fromSeed(this.fromMnemonic.seed, network)
}
/* Override PSBT stuff so fee check isn't done as Syscoin Allocation burns outputs > inputs */
function scriptWitnessToWitnessStack (buffer) {
  let offset = 0
  function readSlice (n) {
    offset += n
    return buffer.slice(offset - n, offset)
  }
  function readVarInt () {
    const vi = varuint.decode(buffer, offset)
    offset += varuint.encodingLength(vi.bigintValue)
    return vi.numberValue
  }
  function readVarSlice () {
    return readSlice(readVarInt())
  }
  function readVector () {
    const count = readVarInt()
    const vector = []
    for (let i = 0; i < count; i++) vector.push(readVarSlice())
    return vector
  }
  return readVector()
}

// Match bitcoinjs prevout validation without its fee < 0 restriction:
// Syscoin allocation burns can legitimately produce more native SYS than they consume.
function inputFinalizeGetAmts (inputs, tx, cache, mustFinalize, blobData) {
  let inputAmount = 0n
  inputs.forEach((input, idx) => {
    if (mustFinalize && input.finalScriptSig) { tx.ins[idx].script = input.finalScriptSig }
    if (mustFinalize && input.finalScriptWitness) {
      tx.ins[idx].witness = scriptWitnessToWitnessStack(
        input.finalScriptWitness
      )
    }
    let prevout
    if (input.nonWitnessUtxo) {
      // Parse the current bytes each time so stale PSBT caches cannot hide edits.
      const nwTx = bjs.Transaction.fromBuffer(input.nonWitnessUtxo)
      const txInput = cache.__TX.ins[idx]
      if (!Buffer.from(txInput.hash).equals(Buffer.from(nwTx.getHash()))) {
        throw new Error(`Non-witness UTXO hash for input #${idx} does not match its prevout`)
      }
      prevout = nwTx.outs[txInput.index]
      if (!prevout) throw new Error(`Non-witness UTXO for input #${idx} has no referenced output`)
      if (input.witnessUtxo &&
          (input.witnessUtxo.value !== prevout.value ||
           !Buffer.from(input.witnessUtxo.script).equals(Buffer.from(prevout.script)))) {
        throw new Error(`Witness UTXO for input #${idx} does not match its non-witness UTXO`)
      }
    } else {
      prevout = input.witnessUtxo
    }
    if (!prevout) throw new Error(`Need a UTXO input item for input #${idx}`)
    inputAmount += prevout.value
  })
  const outputAmount = tx.outs.reduce((total, o) => total + o.value, 0n)
  const fee = inputAmount - outputAmount
  // SYSCOIN for burn allocations, this will be negative
  /* if (fee < 0) {
    throw new Error('Outputs are spending more than Inputs');
  } */
  let bytes = tx.virtualSize()
  if (syscointx.utils.isPoDATx(tx.version) && blobData instanceof Uint8Array && blobData.length <= 2097152) {
    const commitment = syscointx.getPoDAFromTx(tx)
    // Only the signed commitment can authorize a sidecar discount for the fee guard.
    if (commitment && web3.utils.sha3(blobData).slice(2) === Buffer.from(commitment.blobHash).toString('hex')) {
      bytes += Math.floor(blobData.length / 100)
    }
  }
  cache.__POLICY_VSIZE = bytes
  cache.__FEE = fee
  cache.__EXTRACTED_TX = tx
  cache.__FEE_RATE = Math.floor(Number(fee / BigInt(bytes)))
}

function isFinalized (input) {
  return !!input.finalScriptSig || !!input.finalScriptWitness
}

function checkFees (psbt, cache, opts) {
  const feeRate = psbt.getFeeRate()
  const vsize = cache.__POLICY_VSIZE
  const satoshis = feeRate * vsize
  if (feeRate >= opts.maximumFeeRate) {
    throw new Error(
      `Warning: You are paying around ${(satoshis / 1e8).toFixed(8)} in ` +
      `fees, which is ${feeRate} satoshis per virtual byte for a transaction ` +
      `with a policy size of ${vsize} vbytes. Use setMaximumFeeRate to raise your threshold, or ` +
      'pass true to the first arg of extractTransaction.'
    )
  }
}

function getTxCacheValue (key, name, inputs, c, blobData) {
  if (!inputs.every(isFinalized)) { throw new Error(`PSBT must be finalized to calculate ${name}`) }
  // Input metadata can change after a previous calculation; revalidate it.
  const tx = c.__TX.clone()
  inputFinalizeGetAmts(inputs, tx, c, true, blobData)
  if (key === '__FEE_RATE') return c.__FEE_RATE
  else if (key === '__FEE') return c.__FEE
}

const BasePsbt = bjs.Psbt
class SPSBT extends bjs.Psbt {
  getFeeRate () {
    return getTxCacheValue(
      '__FEE_RATE',
      'fee rate',
      this.data.inputs,
      this.__CACHE,
      this.blobData
    )
  }

  getFee () {
    return getTxCacheValue('__FEE', 'fee', this.data.inputs, this.__CACHE, this.blobData)
  }

  extractTransaction (disableFeeCheck, disableFinalize) {
    if (!disableFinalize && !this.data.inputs.every(isFinalized)) throw new Error('Not finalized')
    const c = this.__CACHE
    // Unsigned display does not need UTXOs. Do not turn its incomplete data
    // into a cached fee or a cached finalized transaction.
    if (disableFeeCheck && disableFinalize) return c.__TX.clone()
    if (!disableFeeCheck) {
      checkFees(this, c, this.opts)
      return c.__EXTRACTED_TX
    }
    const tx = c.__TX.clone()
    inputFinalizeGetAmts(this.data.inputs, tx, c, !disableFinalize, this.blobData)
    return tx
  }

  static fromBase64 (data, opts = {}) {
    const buffer = Buffer.from(data, 'base64')
    const psbt = this.fromBuffer(buffer, opts)
    psbt.getFeeRate = SPSBT.prototype.getFeeRate
    psbt.getFee = SPSBT.prototype.getFee
    psbt.extractTransaction = SPSBT.prototype.extractTransaction
    return psbt
  }
}

// Ensure any Psbt instances created before replacement also use our overrides
if (BasePsbt && BasePsbt.prototype) {
  BasePsbt.prototype.getFeeRate = SPSBT.prototype.getFeeRate
  BasePsbt.prototype.getFee = SPSBT.prototype.getFee
  BasePsbt.prototype.extractTransaction = SPSBT.prototype.extractTransaction
}

function exportPsbtToJson (psbt, assetsMap) {
  const assetsMapToStringify = assetsMap || new Map()
  return { psbt: psbt.toBase64(), assets: JSON.stringify([...assetsMapToStringify]) }
}
function isBase64 (string) {
  try {
    const b = Buffer.from(string, 'base64')
    return b.toString('base64') === string
  } catch (err) {
    return false
  }
};

function repairBase64 (base64Str) {
  return base64Str.replace(/ /g, '+')
};

function importPsbtFromJson (jsonData, network) {
  // Validate JSON structure
  if (!jsonData || typeof jsonData !== 'object') {
    throw new Error('Invalid PSBT JSON: Expected object format from exportPsbtToJson()')
  }

  // Extract and validate the nested PSBT
  const { psbt: psbtBase64 } = jsonData
  if (!psbtBase64) {
    throw new Error('Invalid PSBT JSON: Missing psbt field')
  }

  // Apply base64 validation and repair here
  let repairedPsbt = psbtBase64
  if (!isBase64(repairedPsbt)) {
    // Try to repair common base64 issues
    repairedPsbt = repairBase64(repairedPsbt)
  }

  if (!isBase64(repairedPsbt)) {
    throw new Error('Invalid PSBT: Base64 encoding is corrupted and cannot be repaired')
  }

  return { psbt: SPSBT.fromBase64(jsonData.psbt, { network: network || syscoinNetworks.mainnet }), assets: new Map(JSON.parse(jsonData.assets)) }
}

bjs.Psbt = SPSBT
module.exports = {
  bitcoinXPubTypes,
  bitcoinZPubTypes,
  bitcoinNetworks,
  syscoinXPubTypes,
  syscoinZPubTypes,
  syscoinNetworks,
  syscoinSLIP44,
  bitcoinSLIP44,
  web3,
  HDSigner,
  fetchBackendUTXOS,
  fetchBackendUTXOs: fetchBackendUTXOS,
  fetchBackendSPVProof,
  sanitizeBlockbookUTXOs,
  fetchBackendAccount,
  fetchBackendAsset,
  fetchBackendListAssets,
  fetchBackendRawTx,
  fetchProviderInfo,
  fetchBackendBlock,
  fetchEstimateFee,
  sendRawTransaction,
  buildEthProof,
  buildFrameEthProof,
  validateFrameReceipts: (tx, results) => require('./frame-proof').validateFrameReceipts(tx, results),
  decodeFrameTransaction: raw => require('./frame-proof').decodeFrameTransaction(raw),
  paymentAddressFromCommitment,
  shrincsPaymentSuiteActive,
  signWithWIF,
  signWithKeyPair,
  setTaprootMetadata,
  checkPubkeyInScript,
  checkSimpleScriptOwnership,
  shouldAddBip32Derivation,
  getPathFromInput,
  getScriptFromInput,
  isP2TRScript,
  handleNonTaprootDerivation,
  handleTaprootDerivation,
  setDerivationsForHDSigner,
  finalizePSBT,
  getMemoFromScript,
  getMemoFromOpReturn,
  getAllocationsFromTx,
  bitcoinjs: bjs,
  BN,
  setTransactionMemo,
  setPoDA,
  copyPSBT,
  importPsbtFromJson,
  exportPsbtToJson,
  retryWithBackoff
}
