/**
 * Runs one scenario against one implementation and prints its measurements
 * as JSON. Started by bench/run.ts, one fresh process per scenario and
 * implementation, so neither implementation's JIT state, caches or heap leak
 * into the other's numbers.
 */
import { readFileSync } from "node:fs"
import { GCProfiler, getHeapStatistics } from "node:v8"
import type { Context } from "./run"

const context = JSON.parse(
  readFileSync(process.env.BENCH_CONTEXT as string, "utf8"),
) as Context
const impl = process.env.BENCH_IMPL as
  | "ethers"
  | "upstream"
  | "upstream-batched"
  | "this"
const scenario = process.env.BENCH_SCENARIO as string
const iterations = Number(process.env.BENCH_ITERATIONS)
const warmup = Number(process.env.BENCH_WARMUP)
const measureMemory = process.env.BENCH_MEMORY === "1"

type Seaport = {
  createOrder: (input: any) => Promise<any>
  createBulkOrders: (input: any[]) => Promise<any>
  fulfillOrder: (input: any) => Promise<any>
  fulfillOrders: (input: any) => Promise<any>
  getOrderHash: (orderComponents: any) => string
}

type Adapter = {
  offerer: Seaport
  fulfiller: Seaport
  MerkleTree: new (
    ids: any[],
  ) => {
    getRoot(): string
    getProof(id: any): string[]
  }
  /** Sends the exchange action and resolves once the node has the transaction. */
  send: (useCase: any) => Promise<string>
  /**
   * Converts the benchmark's inputs (decimal strings, as 5.x takes them) to
   * the implementation's types ahead of time, outside the measurements.
   */
  convert: {
    input: (input: any) => any
    order: (order: any) => any
    id: (id: string) => any
  }
  /** The fulfiller option: 5.x names it `accountAddress`, 6.x `account`. */
  fulfillerOption: Record<string, string>
}

const importStart = performance.now()

const same = (x: any) => x

// 5.0.0, configured as its README shows: a JsonRpcProvider with default
// options (batching and network detection on) and a Wallet per account.
const loadEthers = async (): Promise<Adapter> => {
  const { Seaport } = await import("seaport-js-5.0.0")
  const { MerkleTree } = await import(
    "seaport-js-5.0.0/lib/utils/merkletree.js"
  )
  const { JsonRpcProvider, Wallet } = await import("ethers")
  const provider = new JsonRpcProvider(context.rpcUrl)
  const overrides = {
    contractAddress: context.seaport,
    domainRegistryAddress: context.domainRegistry,
  }
  const seaport = (key: string) =>
    new Seaport(new Wallet(key, provider), { overrides }) as unknown as Seaport
  return {
    offerer: seaport(context.offererKey),
    fulfiller: seaport(context.fulfillerKey),
    MerkleTree,
    send: async useCase => {
      const action = useCase.actions[useCase.actions.length - 1]
      return (await action.transactionMethods.transact()).hash
    },
    convert: { input: same, order: same, id: same },
    fulfillerOption: { accountAddress: context.fulfiller },
  }
}

// 6.x, configured as its README shows: a public client and a wallet client
// with a private key account, on a plain http transport. The chain is
// mainnet's id and Multicall3, defined inline so that startup does not count
// loading every chain in viem/chains.
const loadViem = async (
  module: "seaport-js-6.0.1" | "../lib/index.js",
): Promise<Adapter> => {
  const { Seaport, MerkleTree, orderFromJson } = await import(module)
  const { createPublicClient, createWalletClient, defineChain, http } =
    await import("viem")
  const { privateKeyToAccount } = await import("viem/accounts")
  const chain = defineChain({
    id: 1,
    name: "Ethereum",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [context.rpcUrl] } },
    contracts: {
      multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" },
    },
  })
  // "upstream-batched" also turns on viem's own batching: JSON-RPC batches on
  // the transport and Multicall3 aggregation of contract reads on the client.
  const batch = impl === "upstream-batched"
  const transport = http(context.rpcUrl, { batch })
  const publicClient = createPublicClient({
    chain,
    transport,
    batch: { multicall: batch },
  })
  const seaport = (key: string) =>
    new Seaport({
      publicClient,
      walletClient: createWalletClient({
        account: privateKeyToAccount(key as `0x${string}`),
        chain,
        transport,
      }),
      seaportAddress: context.seaport,
      domainRegistryAddress: context.domainRegistry,
    })
  const bigints = (value: any): any =>
    Array.isArray(value)
      ? value.map(bigints)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [
              k,
              ["amount", "identifier", "startTime", "endTime"].includes(k)
                ? BigInt(v as string)
                : bigints(v),
            ]),
          )
        : value
  return {
    offerer: seaport(context.offererKey),
    fulfiller: seaport(context.fulfillerKey),
    MerkleTree,
    send: useCase =>
      useCase.actions[useCase.actions.length - 1].transactionMethods.transact(),
    convert: { input: bigints, order: orderFromJson, id: BigInt },
    fulfillerOption: { account: context.fulfiller },
  }
}

const adapter =
  impl === "ethers"
    ? await loadEthers()
    : await loadViem(impl === "this" ? "../lib/index.js" : "seaport-js-6.0.1")
const { convert, fulfillerOption } = adapter
const importMs = performance.now() - importStart
globalThis.gc?.()
// What stays live once the library is loaded and two instances exist.
const startupHeap = process.memoryUsage().heapUsed

const rpc = async (url: string, method: string, params: unknown[] = []) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  return ((await response.json()) as { result: unknown }).result
}

const listing = (identifier: string) =>
  convert.input({
    offer: [{ itemType: 2, token: context.erc721, identifier }],
    consideration: [
      { amount: "9750000000000000000", recipient: context.offerer },
    ],
    fees: [
      { recipient: context.feeRecipient, basisPoints: 100 },
      { recipient: context.royaltyRecipient, basisPoints: 150 },
    ],
  })

const offerFor = (identifier: string) =>
  convert.input({
    offer: [{ token: context.erc20, amount: "10000000000000000000" }],
    consideration: [
      {
        itemType: 2,
        token: context.erc721,
        identifier,
        recipient: context.offerer,
      },
    ],
    fees: [{ recipient: context.feeRecipient, basisPoints: 250 }],
  })

let lastHash: string | undefined

const criteriaIds = Array.from({ length: 10_000 }, (_, i) =>
  convert.id(String(i * 7 + 1)),
)
const orders = {
  listing: convert.order(context.orders.listing),
  batch: context.orders.batch.map(convert.order),
  hashing: context.orders.hashing.map(convert.order),
}

/** Each scenario: what one iteration does, and work to undo it afterwards. */
const scenarios: Record<
  string,
  { run: () => Promise<unknown>; after?: () => Promise<void> }
> = {
  "createOrder: ERC721 listing": {
    run: async () =>
      (await adapter.offerer.createOrder(listing("1"))).executeAllActions(),
  },
  "createOrder: ERC20 offer": {
    run: async () =>
      (await adapter.offerer.createOrder(offerFor("1"))).executeAllActions(),
  },
  "createBulkOrders: 32 listings": {
    run: async () =>
      (
        await adapter.offerer.createBulkOrders(
          Array.from({ length: 32 }, (_, i) => listing(String(i + 1))),
        )
      ).executeAllActions(),
  },
  "fulfillOrder: listing (build)": {
    run: () =>
      adapter.fulfiller.fulfillOrder({
        order: orders.listing,
        ...fulfillerOption,
      }),
  },
  "fulfillOrder: listing (build + send)": {
    run: async () => {
      lastHash = await adapter.send(
        await adapter.fulfiller.fulfillOrder({
          order: orders.listing,
          ...fulfillerOption,
        }),
      )
    },
    after: async () => {
      // Undo the fill outside the measurement, directly on the node, once it
      // has mined.
      while (
        !(await rpc(context.anvilUrl, "eth_getTransactionReceipt", [lastHash]))
      ) {
        await new Promise(r => setTimeout(r, 5))
      }
      await rpc(context.anvilUrl, "evm_revert", [context.snapshot])
      context.snapshot = (await rpc(context.anvilUrl, "evm_snapshot")) as string
    },
  },
  "fulfillOrders: 20 listings (build)": {
    run: () =>
      adapter.fulfiller.fulfillOrders({
        fulfillOrderDetails: orders.batch.map(order => ({ order })),
        ...fulfillerOption,
      }),
  },
  "getOrderHash: 1,000 orders": {
    run: async () => {
      for (const order of orders.hashing) {
        adapter.fulfiller.getOrderHash(order.parameters)
      }
    },
  },
  "criteria tree: 10k ids, root + 100 proofs": {
    run: async () => {
      const tree = new adapter.MerkleTree(criteriaIds)
      tree.getRoot()
      for (let i = 0; i < 100; i++) tree.getProof(criteriaIds[i * 97])
    },
  },
}

const { run, after } = scenarios[scenario]

// The state this worker starts from, for scenarios that undo their changes.
context.snapshot = (await rpc(context.anvilUrl, "evm_snapshot")) as string

const stats = async () =>
  (await (await fetch(`${context.proxyUrl}/__stats`)).json()) as {
    httpRequests: number
    rpcCalls: number
    bytesSent: number
    bytesReceived: number
    methods: Record<string, number>
  }
const resetStats = () => fetch(`${context.proxyUrl}/__reset`)

for (let i = 0; i < warmup; i++) {
  await run()
  await after?.()
}

const samples: {
  ms: number
  cpuMs: number
  httpRequests: number
  rpcCalls: number
  bytes: number
  methods: Record<string, number>
}[] = []

for (let i = 0; i < iterations; i++) {
  await resetStats()
  const cpu = process.cpuUsage()
  const start = performance.now()
  await run()
  const ms = performance.now() - start
  const { user, system } = process.cpuUsage(cpu)
  const s = await stats()
  samples.push({
    ms,
    cpuMs: (user + system) / 1000,
    httpRequests: s.httpRequests,
    rpcCalls: s.rpcCalls,
    bytes: s.bytesSent + s.bytesReceived,
    methods: s.methods,
  })
  await after?.()
}

// Bytes allocated per iteration, from V8's own accounting: the heap's growth
// between collections, plus what each collection found in use when it ran.
let allocatedBytes: number | undefined
// Scenarios that change chain state cannot repeat without undoing it, so their
// build-only counterparts stand in for them here.
if (measureMemory && !after) {
  const memoryIterations = Math.max(3, Math.min(iterations, 10))
  globalThis.gc?.()
  const profiler = new GCProfiler()
  let previous = getHeapStatistics().used_heap_size
  profiler.start()
  for (let i = 0; i < memoryIterations; i++) {
    await run()
  }
  const end = getHeapStatistics().used_heap_size
  let allocated = 0
  for (const { beforeGC, afterGC } of profiler.stop()?.statistics ?? []) {
    allocated += beforeGC.heapStatistics.usedHeapSize - previous
    previous = afterGC.heapStatistics.usedHeapSize
  }
  allocated += end - previous
  allocatedBytes = allocated / memoryIterations
}

globalThis.gc?.()
const retainedHeap = process.memoryUsage().heapUsed

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

process.stdout.write(
  JSON.stringify({
    impl,
    scenario,
    importMs,
    startupHeap,
    ms: median(samples.map(s => s.ms)),
    cpuMs: median(samples.map(s => s.cpuMs)),
    httpRequests: median(samples.map(s => s.httpRequests)),
    rpcCalls: median(samples.map(s => s.rpcCalls)),
    bytes: median(samples.map(s => s.bytes)),
    methods: samples[samples.length - 1].methods,
    allocatedBytes,
    retainedHeap,
  }),
)
process.exit(0)
