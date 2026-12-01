# Benchmarks

These compare this checkout of seaport-js with the two releases before it, each installed from npm: 5.0.0, the last on ethers, and 6.0.1, the first on viem. 6.0.1 runs twice: as its README configures the clients, and with viem's own batching turned on (`http(url, { batch: true })` and `batch: { multicall: true }`), its best case.

## Running

```sh
# In the repository root
npm install
npm run build                 # this branch runs from lib/
npm run build:test-contracts  # needs Foundry; the benchmark deploys the test contracts

cd bench
npm install                   # links viem to the root's copy, so every implementation uses the same viem
npm run bench                 # flags: -- --latency 50 --iterations 30 --only createOrder --impl ethers,this
npm run bench:merkle
```

`npm run bench` prints the tables below and writes the raw numbers to `results.json`.

## Method

- **Setup:** anvil runs with Seaport 1.6, the conduit controller, the domain registry, Multicall3 at its canonical address, and test ERC20 and ERC721 tokens.
- **Isolation:** every scenario runs in a fresh Node process per implementation (`worker.ts`), so no implementation's JIT state, caches or heap carries over into another's numbers.
- **Clients:** each implementation is configured the way its README shows. 5.0.0 gets a default `JsonRpcProvider`, which includes its 10 ms batching window. 6.0.1 and this branch get a public client and a private key wallet client on a plain `http` transport, with a chain that has Multicall3.
- **Network:** all RPC traffic goes through `proxy.mjs`. It counts HTTP requests, JSON-RPC calls and request and response body bytes (headers are not counted). It can also delay every request to simulate a hosted RPC endpoint.
- **Timing:** wall time and CPU time are medians over the iterations, after warm-up runs.
- **Memory:** allocation per operation comes from `v8.GCProfiler`. Startup is the median over every worker.
- **Bundle:** esbuild bundles a browser entry that creates and fulfills an order.

Ratios compare each implementation to 5.0.0, so higher is better.

## Results

### Local node (no added latency)

#### Wall time

| Scenario | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| createOrder: ERC721 listing | 51.5 ms | 8.2 ms (**6.3x**) | 14.2 ms (**3.6x**) | 2.4 ms (**21.5x**) |
| createOrder: ERC20 offer | 51.1 ms | 9.2 ms (**5.6x**) | 15.2 ms (**3.4x**) | 2.5 ms (**20.3x**) |
| createBulkOrders: 32 listings | 1162 ms | 35.5 ms (**32.7x**) | 31.7 ms (**36.7x**) | 7.5 ms (**155x**) |
| fulfillOrder: listing (build) | 36.7 ms | 5.8 ms (**6.3x**) | 7.3 ms (**5.0x**) | 2.0 ms (**17.9x**) |
| fulfillOrder: listing (build + send) | 98.0 ms | 13.0 ms (**7.5x**) | 18.6 ms (**5.3x**) | 7.2 ms (**13.6x**) |
| fulfillOrders: 20 listings (build) | 75.1 ms | 50.3 ms (**1.5x**) | 16.1 ms (**4.7x**) | 7.9 ms (**9.6x**) |
| getOrderHash: 1,000 orders | 175 ms | 174 ms (**1.0x**) | 171 ms (**1.0x**) | 106 ms (**1.7x**) |
| criteria tree: 10k ids, root + 100 proofs | 217 ms | 194 ms (**1.1x**) | 189 ms (**1.1x**) | 137 ms (**1.6x**) |

#### CPU time

| Scenario | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| createOrder: ERC721 listing | 9.7 ms | 7.2 ms (**1.3x**) | 7.8 ms (**1.2x**) | 2.2 ms (**4.4x**) |
| createOrder: ERC20 offer | 10.4 ms | 9.1 ms (**1.1x**) | 8.4 ms (**1.2x**) | 2.5 ms (**4.1x**) |
| createBulkOrders: 32 listings | 473 ms | 35.2 ms (**13.4x**) | 28.5 ms (**16.6x**) | 7.8 ms (**60.7x**) |
| fulfillOrder: listing (build) | 6.8 ms | 7.0 ms (**1.0x**) | 3.6 ms (**1.9x**) | 1.9 ms (**3.6x**) |
| fulfillOrder: listing (build + send) | 16.0 ms | 11.2 ms (**1.4x**) | 8.0 ms (**2.0x**) | 5.0 ms (**3.2x**) |
| fulfillOrders: 20 listings (build) | 57.9 ms | 55.3 ms (**1.0x**) | 16.2 ms (**3.6x**) | 7.7 ms (**7.6x**) |
| getOrderHash: 1,000 orders | 181 ms | 181 ms (**1.0x**) | 178 ms (**1.0x**) | 109 ms (**1.7x**) |
| criteria tree: 10k ids, root + 100 proofs | 245 ms | 201 ms (**1.2x**) | 196 ms (**1.3x**) | 140 ms (**1.7x**) |

#### Memory allocated per operation

| Scenario | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| createOrder: ERC721 listing | 3176 KB | 2093 KB (**1.5x**) | 1992 KB (**1.6x**) | 475 KB (**6.7x**) |
| createOrder: ERC20 offer | 3020 KB | 2065 KB (**1.5x**) | 1957 KB (**1.5x**) | 457 KB (**6.6x**) |
| createBulkOrders: 32 listings | 380798 KB | 15007 KB (**25.4x**) | 11217 KB (**33.9x**) | 3449 KB (**110x**) |
| fulfillOrder: listing (build) | 1553 KB | 1092 KB (**1.4x**) | 503 KB (**3.1x**) | 286 KB (**5.4x**) |
| fulfillOrder: listing (build + send) | n/a | n/a | n/a | n/a |
| fulfillOrders: 20 listings (build) | 29975 KB | 19283 KB (**1.6x**) | 7373 KB (**4.1x**) | 3417 KB (**8.8x**) |
| getOrderHash: 1,000 orders | 98408 KB | 62041 KB (**1.6x**) | 61999 KB (**1.6x**) | 31926 KB (**3.1x**) |
| criteria tree: 10k ids, root + 100 proofs | 87331 KB | 57643 KB (**1.5x**) | 57643 KB (**1.5x**) | 29885 KB (**2.9x**) |

#### JSON-RPC calls

| Scenario | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| createOrder: ERC721 listing | 7 | 6 (**1.2x**) | 5 (**1.4x**) | 1 (**7.0x**) |
| createOrder: ERC20 offer | 7 | 6 (**1.2x**) | 5 (**1.4x**) | 1 (**7.0x**) |
| createBulkOrders: 32 listings | 131 | 68 (**1.9x**) | 8 (**16.4x**) | 1 (**131x**) |
| fulfillOrder: listing (build) | 10 | 11 (**0.9x**) | 3 (**3.3x**) | 1 (**10.0x**) |
| fulfillOrder: listing (build + send) | 16 | 16 (**1.0x**) | 8 (**2.0x**) | 3 (**5.3x**) |
| fulfillOrders: 20 listings (build) | 143 | 201 (**0.7x**) | 10 (**14.3x**) | 1 (**143x**) |

#### HTTP requests

| Scenario | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| createOrder: ERC721 listing | 4 | 6 (**0.7x**) | 4 (**1.0x**) | 1 (**4.0x**) |
| createOrder: ERC20 offer | 4 | 6 (**0.7x**) | 4 (**1.0x**) | 1 (**4.0x**) |
| createBulkOrders: 32 listings | 66 | 68 (**1.0x**) | 5 (**13.2x**) | 1 (**66.0x**) |
| fulfillOrder: listing (build) | 3 | 11 (**0.3x**) | 2 (**1.5x**) | 1 (**3.0x**) |
| fulfillOrder: listing (build + send) | 8 | 16 (**0.5x**) | 6 (**1.3x**) | 3 (**2.7x**) |
| fulfillOrders: 20 listings (build) | 3 | 201 (**0.0x**) | 3 (**1.0x**) | 1 (**3.0x**) |

#### Request and response bytes

| Scenario | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| createOrder: ERC721 listing | 1.4 KB | 1.2 KB (**1.1x**) | 3.4 KB (**0.4x**) | 4.2 KB (**0.3x**) |
| createOrder: ERC20 offer | 1.4 KB | 1.2 KB (**1.1x**) | 3.4 KB (**0.4x**) | 3.4 KB (**0.4x**) |
| createBulkOrders: 32 listings | 28.6 KB | 21.8 KB (**1.3x**) | 53.2 KB (**0.5x**) | 50.7 KB (**0.6x**) |
| fulfillOrder: listing (build) | 2.7 KB | 4.8 KB (**0.6x**) | 10.5 KB (**0.3x**) | 7.4 KB (**0.4x**) |
| fulfillOrder: listing (build + send) | 7.1 KB | 19.0 KB (**0.4x**) | 24.7 KB (**0.3x**) | 15.4 KB (**0.5x**) |
| fulfillOrders: 20 listings (build) | 48.9 KB | 60.7 KB (**0.8x**) | 162 KB (**0.3x**) | 53.7 KB (**0.9x**) |

### 50 ms per request (hosted RPC)

#### Wall time

| Scenario | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| createOrder: ERC721 listing | 256 ms | 213 ms (**1.2x**) | 219 ms (**1.2x**) | 54.1 ms (**4.7x**) |
| createOrder: ERC20 offer | 255 ms | 213 ms (**1.2x**) | 218 ms (**1.2x**) | 53.3 ms (**4.8x**) |
| createBulkOrders: 32 listings | 4507 ms | 255 ms (**17.7x**) | 233 ms (**19.3x**) | 58.9 ms (**76.5x**) |
| fulfillOrder: listing (build) | 189 ms | 109 ms (**1.7x**) | 108 ms (**1.8x**) | 52.8 ms (**3.6x**) |
| fulfillOrder: listing (build + send) | 565 ms | 316 ms (**1.8x**) | 323 ms (**1.8x**) | 160 ms (**3.5x**) |
| fulfillOrders: 20 listings (build) | 231 ms | 145 ms (**1.6x**) | 118 ms (**2.0x**) | 59.8 ms (**3.9x**) |

#### JSON-RPC calls

| Scenario | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| createOrder: ERC721 listing | 7 | 6 (**1.2x**) | 5 (**1.4x**) | 1 (**7.0x**) |
| createOrder: ERC20 offer | 7 | 6 (**1.2x**) | 5 (**1.4x**) | 1 (**7.0x**) |
| createBulkOrders: 32 listings | 131 | 68 (**1.9x**) | 8 (**16.4x**) | 1 (**131x**) |
| fulfillOrder: listing (build) | 12 | 11 (**1.1x**) | 3 (**4.0x**) | 1 (**12.0x**) |
| fulfillOrder: listing (build + send) | 22 | 16 (**1.4x**) | 8 (**2.8x**) | 3 (**7.3x**) |
| fulfillOrders: 20 listings (build) | 145 | 201 (**0.7x**) | 10 (**14.5x**) | 1 (**145x**) |

#### HTTP requests

| Scenario | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| createOrder: ERC721 listing | 4 | 6 (**0.7x**) | 4 (**1.0x**) | 1 (**4.0x**) |
| createOrder: ERC20 offer | 4 | 6 (**0.7x**) | 4 (**1.0x**) | 1 (**4.0x**) |
| createBulkOrders: 32 listings | 66 | 68 (**1.0x**) | 5 (**13.2x**) | 1 (**66.0x**) |
| fulfillOrder: listing (build) | 3 | 11 (**0.3x**) | 2 (**1.5x**) | 1 (**3.0x**) |
| fulfillOrder: listing (build + send) | 9 | 16 (**0.6x**) | 6 (**1.5x**) | 3 (**3.0x**) |
| fulfillOrders: 20 listings (build) | 3 | 201 (**0.0x**) | 3 (**1.0x**) | 1 (**3.0x**) |

### Startup (median over every worker)

| | 5.0.0 (ethers) | 6.0.1 (viem) | 6.0.1, viem batching on | this branch |
|---|---|---|---|---|
| Import + construct two instances | 266 ms | 247 ms (**1.1x**) | 234 ms (**1.1x**) | 240 ms (**1.1x**) |
| Heap in use afterwards | 21.6 MB | 19.7 MB (**1.1x**) | 19.7 MB (**1.1x**) | 19.7 MB (**1.1x**) |

### Bundle size (create + fulfill, minified, browser)

| | 5.0.0 (ethers) | 6.0.1 (viem) | this branch |
|---|---|---|---|
| Minified | 947 KB | 427 KB (**2.2x** smaller) | 434 KB (**2.2x** smaller) |
| Gzipped | 313 KB | 129 KB (**2.4x** smaller) | 132 KB (**2.4x** smaller) |

### Criteria merkle tree (`npm run bench:merkle`)

All three trees produce the same roots and proofs; the benchmark checks this.

#### Build and root, ms

| ids | 5.0.0 | 6.0.1 | this branch |
|---|---|---|---|
| 100 | 2.4 | 2.6 (**0.9x**) | 3.2 (**0.7x**) |
| 1,000 | 20.0 | 20.1 (**1.0x**) | 15.3 (**1.3x**) |
| 10,000 | 182 | 190 (**1.0x**) | 144 (**1.3x**) |
| 100,000 | 1907 | 2030 (**0.9x**) | 1413 (**1.3x**) |

#### One proof, ms

| ids | 5.0.0 | 6.0.1 | this branch |
|---|---|---|---|
| 100 | 0.0239 | 0.0113 (**2.1x**) | 0.0015 (**16x**) |
| 1,000 | 0.0536 | 0.0124 (**4.3x**) | 0.0011 (**50x**) |
| 10,000 | 0.4182 | 0.0461 (**9.1x**) | 0.0042 (**100x**) |
| 100,000 | 6.3 | 0.9813 (**6.4x**) | 0.0041 (**1522x**) |

#### Heap held by the tree, MB

| ids | 5.0.0 | 6.0.1 | this branch |
|---|---|---|---|
| 100 | 0.05 | 0.0270 (**1.7x**) | 0.0154 (**3.1x**) |
| 1,000 | 0.48 | 0.4562 (**1.1x**) | 0.3508 (**1.4x**) |
| 10,000 | 3.59 | 4.1 (**0.9x**) | 5.1 (**0.7x**) |
| 100,000 | 33.82 | 23.5 (**1.4x**) | 17.6 (**1.9x**) |

viem keccak256 of 64 bytes: 6815 ns.

## Notes

- **One request per operation.** Each operation queues every read it needs and sends them as one Multicall3 call: balances, approvals, order statuses, counters, the block timestamp and the chain id. That holds however many orders and items there are.
  - viem's own batching only merges reads issued in the same tick. 6.0.1 awaits some reads before issuing the next (the counter before the balances, `isApprovedForAll` before `getApproved`), and fetches the chain id before signing. So it still makes 2 to 6 requests in sequence.
  - At 50 ms per request, a single order is therefore 3.6–4.8x faster than 5.0.0, about 4x faster than 6.0.1, and bounded by one round trip.
- **Sending.** For a private key account, the chain checks before a send or signature use the chain id the operation already read, and viem signs for the wallet client's `chain`. viem also fills in the gas itself and throws a decoded revert before signing, so no separate estimate is sent. Sending costs `eth_fillTransaction` and `eth_sendRawTransaction` (or `eth_estimateGas` plus nonce and fee reads on an older viem without `eth_fillTransaction`, such as 2.24). JSON-RPC accounts keep 6.0.1's checks and estimate.
- **Bytes.** This branch sends more bytes than 5.0.0 (0.3–0.9x), because Multicall3's ABI encoding adds framing to each call. In exchange, the operation takes one round trip instead of several.
- **Hashing.** Order hashing and criteria tree builds are limited by keccak-256 from `@noble/hashes`, which viem and ox share: about 6.5 µs per 64-byte hash.
  - Order hashing encodes with precomputed type hashes and is 1.7x faster than `hashStruct`.
  - A tree build is about 2n hashes, so builds gain only about 1.3x.
  - A WASM keccak would make both several times faster, but neither viem nor ox ships one.
- **Proofs.** Proofs look up the leaf's position in a map and read siblings from a flat buffer, so they hash nothing. That map is also why a 10,000-id tree holds more heap than 5.0.0's.
