# SyscoinJS (syscoinjs-lib)
[![Build Status](https://travis-ci.org/syscoin/syscoinjs-lib.png?branch=master)](https://travis-ci.org/syscoin/syscoinjs-lib)
[![NPM](https://img.shields.io/npm/v/syscoinjs-lib.svg)](https://www.npmjs.org/package/syscoinjs-lib)

[![code style: prettier](https://img.shields.io/badge/code_style-prettier-ff69b4.svg?style=flat-square)](https://github.com/prettier/prettier)

A javascript Syscoin library for node.js and browsers.

Released under the terms of the [MIT LICENSE](LICENSE).

## Should I use this in production?
If you are thinking of using the *master* branch of this library in production, **stop**.
Master is not stable; it is our development branch, and [only tagged releases may be classified as stable](https://github.com/syscoin/syscoinjs-lib/tags).


## Can I trust this code?
> Don't trust. Verify.

We recommend every user of this library and the [syscoin](https://github.com/syscoin) ecosystem audit and verify any underlying code for its validity and suitability,  including reviewing any and all of your project's dependencies.

Mistakes and bugs happen, but with your help in resolving and reporting [issues](https://github.com/syscoin/syscoinjs-lib/issues), together we can produce open source software that is:

- Easy to audit and verify,
- Tested, with test coverage >95%,
- Advanced and feature rich,
- Standardized, using [prettier](https://github.com/prettier/prettier) and Node `Buffer`'s throughout, and
- Friendly, with a strong and helpful community, ready to answer questions.


## Documentation
Presently,  we do not have any formal documentation other than our [examples](#examples), please [ask for help](https://github.com/syscoin/syscoinjs-lib/issues/new) if our examples aren't enough to guide you.


## Installation
``` bash
npm install syscoinjs-lib
```

Typically we support the [Node Maintenance LTS version](https://github.com/nodejs/Release).
If in doubt, see the [.travis.yml](.travis.yml) for what versions are used by our continuous integration tests.

**WARNING**: We presently don't provide any tooling to verify that the release on `npm` matches GitHub.  As such, you should verify anything downloaded by `npm` against your own verified copy.


## Usage
Crypto is hard.

When working with private keys, the random number generator is fundamentally one of the most important parts of any software you write.
For random number generation, we *default* to the [`randombytes`](https://github.com/crypto-browserify/randombytes) module, which uses [`window.crypto.getRandomValues`](https://developer.mozilla.org/en-US/docs/Web/API/window.crypto.getRandomValues) in the browser, or Node js' [`crypto.randomBytes`](https://nodejs.org/api/crypto.html#crypto_crypto_randombytes_size_callback), depending on your build system.
Although this default is ~OK, there is no simple way to detect if the underlying RNG provided is good enough, or if it is **catastrophically bad**.
You should always verify this yourself to your own standards.

This library uses [bitcoinjs-lib](https://github.com/bitcoinjs/bitcoinjs-lib) with the ECC backend [@bitcoinerlab/secp256k1](https://www.npmjs.com/package/@bitcoinerlab/secp256k1), which uses [RFC6979](https://tools.ietf.org/html/rfc6979) to help prevent `k` re-use and exploitation.
Unfortunately, this isn't a silver bullet.
Often, Javascript itself is working against us by bypassing these counter-measures.

Problems in [`Buffer (UInt8Array)`](https://github.com/feross/buffer), for example, can trivially result in **catastrophic fund loss** without any warning.
It can do this through undermining your random number generation, accidentally producing a [duplicate `k` value](https://www.nilsschneider.net/2013/01/28/recovering-bitcoin-private-keys.html), sending Bitcoin to a malformed output script, or any of a million different ways.
Running tests in your target environment is important and a recommended step to verify continuously.

Finally, **adhere to best practice**.
We are not an authorative source of best practice, but, at the very least:

* [Don't re-use addresses](https://en.bitcoin.it/wiki/Address_reuse).
* Don't share BIP32 extended public keys ('xpubs'). [They are a liability](https://bitcoin.stackexchange.com/questions/56916/derivation-of-parent-private-key-from-non-hardened-child), and it only takes 1 misplaced private key (or a buggy implementation!) and you are vulnerable to **catastrophic fund loss**.
* [Don't use `Math.random`](https://security.stackexchange.com/questions/181580/why-is-math-random-not-designed-to-be-cryptographically-secure) - in any way - don't.
* Enforce that users always verify (manually) a freshly-decoded human-readable version of their intended transaction before broadcast.
* [Don't *ask* users to generate mnemonics](https://en.bitcoin.it/wiki/Brainwallet#cite_note-1), or 'brain wallets',  humans are terrible random number generators.


### Browser
The recommended method of using `syscoinjs-lib` in your browser is through [Browserify](https://github.com/substack/node-browserify).
If you're familiar with how to use browserify, ignore this and carry on, otherwise, it is recommended to read the tutorial at https://browserify.org/.

**NOTE**: We use Node Maintenance LTS features, if you need strict ES5, use [`--transform babelify`](https://github.com/babel/babelify) in conjunction with your `browserify` step (using an [`es2015`](https://babeljs.io/docs/plugins/preset-es2015/) preset).

**WARNING**: iOS devices have [problems](https://github.com/feross/buffer/issues/136), use atleast [buffer@5.0.5](https://github.com/feross/buffer/pull/155) or greater,  and enforce the test suites (for `Buffer`, and any other dependency) pass before use.

## SyscoinJS exported functions
These are the functions available on SyscoinJS library with links to the code which has commenting on the function itself:

- [SyscoinJSLib()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L11)
- [createAndSignPSBTFromRes()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L62)
- [sign()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L86)
- [createTransaction()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L181)
- [assetNew()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L238)
- [assetUpdate()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L299)
- [assetSend()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L351)
- [assetAllocationSend()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L406)
- [assetAllocationBurn()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L454)
- [assetAllocationMint()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L512)
- [syscoinBurnToAssetAllocation()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L5832)

These are some supporting functions used to support the library like working with backend providers (Blockbook) and sanitizing data from the providers:

- [fetchBackendAsset()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L70)
- [fetchBackendUTXOS()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L90)
- [fetchBackendAccount()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L116)
- [sendRawTransaction()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L150)
- [fetchBackendRawTx()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L172)
- [buildEthProof()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L190)
- [sanitizeBlockbookUTXOs()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L277)

Transaction builders take a BN fee rate in satoshis per virtual byte. PoDA funding includes one additional virtual byte for every complete 100 bytes of sidecar data.

### Owned Blockbook transaction transport

Hosts can supply `{ fetch, signal }` as the fourth argument to `fetchBackendUTXOS` or `fetchEstimateFee`. Pass the same shape as the fourth argument to `new SyscoinJSLib(null, backendUrl, network, transport)` to bind funding and legacy previous-transaction reads for a read-only PSBT builder. Supply the source and change address as usual. Owned legacy reads verify the previous transaction ID and compare the referenced output's exact value and advertised address script with the funding input. Owned fee estimates require a successful response with a finite positive decimal quote. The transport owns origin verification, redirect refusal, response size limits and deadlines for its reads. Aborting the signal also cancels a pending retry wait.

An owned submit uses `send(psbt, undefined, submission)` or `sendRawTransaction(backendUrl, rawHex, undefined, submission)`. Supply `{ fetch, signal, prepare, assertCurrent }`. The synchronous `assertCurrent` verifies the host's current authorization. `prepare({ url, rawTransaction, txid })` returns a `Promise<void>` that resolves after durable preparation for these exact bytes. The supplied fetch must enforce response size and time bounds before exposing the acknowledgment body. After preparation and a final guard, the library enters one POST with the captured signal and accepts only a matching canonical transaction ID from the same URL. The owned PSBT method returns `{ txid }` and the owned raw method returns `{ result: txid }`.

Owned submission declines PoDA before durable preparation. `UTXO_SUBMISSION_NOT_DISPATCHED` means the library did not enter the transport, even if durable preparation is uncertain. `UTXO_SUBMISSION_UNKNOWN` means the library entered the transport without verifying acknowledgment. A caller can inspect the locally set `transactionNotBroadcast` flag and the canonical `txid` when available. Omit these options to use the existing transport and return values.

These are the HDSigner exported functions, HDSigner is used to manage creating addresses and sign transactions internally using your XPUB (HD wallets). BIP44/BIP84 are supported. P2WPKH, P2WSH, P2PKH, P2SH:

- [HDSigner()()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L378)
- [getMasterFingerprint()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L410)
- [deriveAccount()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L419)
- [setAccountIndex()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L432)
- [restore()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L443)
- [backup()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L473)
- [getNewChangeAddress()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L487)
- [getNewReceivingAddress()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L507)
- [createAccount()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L526)
- [getAccountXpub()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L541)
- [createPSBTFromRes()](https://github.com/syscoin/syscoinjs-lib/blob/master/index.js#L142)
- [setLatestIndexesFromXPubTokens()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L549)
- [createKeypair()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L576)
- [getAddressFromKeypair()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L585)
- [getAddressFromPubKey()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L598)
- [deriveKeypair()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L611)
- [derivePubKey()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L624)
- [getRootNode()](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L636)


### NEVM Frame deposits

Select the deposit policy from trusted chain configuration. When a drained vault
requires Frames, set `frameDepositsOnly: true` in the options passed to
`utils.buildEthProof` or `assetAllocationMint`. Pass no asset map. The SDK
derives the output from the verified payment. A missing Frame proof fails the
request. Explicit `false` and omitted policy retain the historical proof path.

Use the canonical Frame transaction ID in `ethtxid`. Pass the Syscoin network
(`sys` for 57, `tsys` for 5700) to the proof helper and either `web3url` or a
provider implementing `send(method, params)`. The required `expectedPayment`
fields are `freezer` (Frame sender with 0x prefix), `commitment` (64 lowercase
hex characters), `destination` (P2MR address), `amount` and `assetGuid`.
Use canonical decimal strings for the expected amount and GUID from the
vault event. Only the authenticated event supplies the mint allocation.

For native SYS use `assetGuid: "123456"` and the expected amount in satoshis.
For a token return, also specify `assetAddr` (the nonzero 20-byte token contract
with 0x prefix), `rawValue` and `tokenId` (decimal uint256 strings). The successful
vault call must carry zero native SYS and match those exact arguments.

| Deposit | rawValue | tokenId | amount | assetGuid |
|---|---:|---:|---:|---:|
| One ERC-20 token with six decimals | "1000000" | "0" | "100000000" | "42" |
| ERC-721 | "1" | "123" | "1" | "30064771114" |
| Five ERC-1155 units | "5" | "123" | "5" | "30064771114" |

These independent examples use asset ID 42. For indexed tokens the upper
32 bits of the GUID hold the vault's registered index (7 here). The contract's
token ID (123 here) is a separate calldata argument. ERC-20 uses index zero.
Obtain the expected asset mapping and amounts from the reviewed transfer.
The SDK checks them against the call and event without querying token metadata.

The Frame helper confirms both trie roots and the matching vault call and event.
It needs full transaction raw bytes and nested Frame receipts from Sysgeth.
The caller still checks finality and waits for Core to record the NEVM roots.

## Examples
If you are looking to generate addresses, use WIFs or anything specific around crafting or doing blockchainy things not related to transaction creation, you may use [bitcoinjs-lib](https://github.com/bitcoinjs/bitcoinjs-lib) and use the Syscoin network parameters (see [utils.js](https://github.com/syscoin/syscoinjs-lib/blob/master/utils.js#L10) for the exported syscoinNetworks parameters).

The below examples are implemented as example tests, they should be very easy to understand.
Otherwise, pull requests are appreciated.

- [Create standard Syscoin transaction](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L10)
- [Create new SPT](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L34)
- [Updating SPT](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L58)
- [Distributing SPT](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L82)
- [Sending SPT](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L108)
- [Burning SYSX SPT for Syscoin](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L135)
- [Burning SYS for SYSX SPT](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L164)
- [Burning SPT for SysEtheruem bridge](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L193)
- [Minting SPT from SysEthereum bridge (custom proof)](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L221)
- [Minting SPT from SysEthereum bridge (automated with txid)](https://github.com/syscoin/syscoinjs-lib-examples/blob/master/index.js#L262)

If you have a use case that you feel could be listed here, please [ask for it](https://github.com/syscoin/syscoinjs-lib/issues/new)!

### New Features

#### Subtract Fee From Output

The `createTransaction` method now supports the `subtractFeeFrom` option in outputs. This allows you to subtract the transaction fee from specific outputs instead of requiring additional inputs for fees.

```javascript
const outputs = [
  {
    address: 'sys1q6f2053q2fnlqpxrwrrqpkhnutwemu984p4vjzm',
    value: new BN(100000000), // 1 SYS
    subtractFeeFrom: true // Fee will be deducted from this output
  }
];

// Fee is automatically subtracted from outputs marked with subtractFeeFrom
const result = await syscoinjs.createTransaction(txOpts, changeAddress, outputs, feeRate);
```

When using multiple outputs with `subtractFeeFrom`, the fee is deducted sequentially:

```javascript
const outputs = [
  {
    address: 'sys1q6f2053q2fnlqpxrwrrqpkhnutwemu984p4vjzm',
    value: new BN(50000000), // 0.5 SYS
    subtractFeeFrom: true // Fee deducted from here first
  },
  {
    address: 'sys1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l',
    value: new BN(50000000), // 0.5 SYS
    subtractFeeFrom: true // Only used if first output can't cover full fee
  }
];
```

#### Enhanced Error Handling

All transaction creation methods now provide better error handling with structured error objects containing:

- **error**: Boolean indicating an error occurred
- **code**: Error code (e.g., 'INVALID_MEMO', 'INSUFFICIENT_FUNDS', etc.)
- **message**: Human-readable error message
- **fee**: Fee information when available
- **remainingFee**: Remaining fee for subtractFeeFrom errors
- **shortfall**: Amount short for insufficient funds errors
- **details**: Additional error details when available

##### Error Codes

- **INSUFFICIENT_FUNDS**: Not enough funds to complete the transaction
- **INVALID_MEMO**: Memo field validation errors
- **INVALID_BLOB**: Blob data validation errors for PoDA transactions
- **INVALID_OUTPUT_COUNT**: When asset allocation outputs exceed limits
- **INVALID_ASSET_ALLOCATION**: Asset allocation validation errors
- **INVALID_PARENT_NODES**: SPV proof validation errors
- **INVALID_TX_VALUE**: Transaction value validation errors
- **INVALID_RECEIPT_VALUE**: Receipt validation errors
- **TRANSACTION_CREATION_FAILED**: Generic failure during transaction creation

Example error handling:

```javascript
try {
  const result = await syscoinjs.createTransaction(txOpts, changeAddress, outputs, feeRate);
  console.log('Transaction created successfully');
  console.log('Fee spent:', result.fee);
} catch (error) {
  console.error('Transaction creation failed:', error.message);
  
  // Access structured error data
  if (error.code === 'INSUFFICIENT_FUNDS' && error.shortfall) {
    console.error('Short by:', error.shortfall, 'satoshis');
  }
  
  if (error.remainingFee) {
    console.error('Remaining fee that could not be deducted:', error.remainingFee);
  }
}
```

#### Return Values

All transaction creation methods now return an object containing:

- **psbt**: The created/signed PSBT object
- **fee**: The transaction fee in satoshis

Example:

```javascript
const result = await syscoinjs.createTransaction(txOpts, changeAddress, outputs, feeRate);
console.log('PSBT:', result.psbt);
console.log('Transaction fee:', result.fee, 'satoshis');
```

## Contributing
See [CONTRIBUTING.md](CONTRIBUTING.md).


### Running the test suite

``` bash
npm test
npm run-script coverage
```

## Complementing Libraries

This library consumes [syscointx-js](https://github.com/syscoin/syscointx-js) for raw transaction serializing and deserializing, that library consumes [coinselectsyscoin](https://github.com/syscoin/coinselectsyscoin) for the UTXO selection and transaction funding algorithms. Other supporting libraries are:

- [bn.js](https://github.com/indutny/bn.js/) - BigNum in pure javascript.
- [bitcoinjs-lib](https://github.com/bitcoinjs/bitcoinjs-lib) - A javascript Bitcoin library for node.js and browsers. Configurable with Syscoin network settings to work with Syscoin addresses and message signing.
- [bitcoin-ops](https://github.com/bitcoinjs/bitcoin-ops) - A javascript Bitcoin OP code library for referencing script OP codes for Bitcoin's script
- [varuint-bitcoin](https://github.com/bitcoinjs/varuint-bitcoin) - encode/decode number as bitcoin variable length integer
- [BIP84](https://github.com/Anderson-Juhasc/bip84) - P2WPKH/P2WSH HD wallet derivation library for BECH32 addresses
- [axios](https://github.com/axios/axios) - Promise based HTTP client for the browser and node.js. Used for backend communication with a Blockbook API
- [eth-object](https://github.com/zmitton/eth-object) - Ethereum Trie / LevelDB data from hex, buffers and rpc.
- [eth-proof](https://github.com/zmitton/eth-proof) - Generalized merkle-patricia-proof module that supports ethereum state proofs. Used for Eth SPV proofs.
- [rlp](https://github.com/ethereumjs/rlp) - Recursive Length Prefix Encoding for node.js.
- [web3](https://github.com/ethereum/web3.js/) - Ethereum JavaScript API which connects to the Generic JSON-RPC spec.

## LICENSE [MIT](LICENSE)

### Fee estimates for active SHRINCS payments

For an account whose wallet has already identified owned stateless SHRINCS
payment addresses, pass `txOpts.shrincsPayment = { status, addresses }` to
transaction construction. `status` is the current chain status obtained from
the wallet's selected, trusted Core or Blockbook endpoint. The fee template
requires the matching network/genesis, exact next-block height and active
`shrincs-sha256-v1` suite. It applies only to the listed owned addresses.

This API selects a fee template, not a signing policy or bridge payout
format. It does not authorize a spend or change how historic mint receipts
commit to their destination. Callers must recheck activation and custody
before signing. The old regtest fee options remain a temporary compatibility
path for pre-release consumers; do not use them for a release.
