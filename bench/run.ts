/**
 * Benchmarks this checkout of seaport-js against the releases before it:
 * 5.0.0, the last on ethers, and 6.0.1, the first on viem.
 *
 *   npm run build                 # in the repository root: this side runs from lib/
 *   npm run build:test-contracts  # in the repository root: compiles the contracts
 *   cd bench && npm install
 *   npm run bench [-- --latency 50] [-- --iterations 20]
 *
 * Starts anvil, deploys Seaport, Multicall3 and test tokens, then runs every
 * scenario in worker.ts once per implementation, each in a fresh process, with
 * RPC traffic going through proxy.mjs, which counts it and adds the given
 * latency to every HTTP request. Prints markdown tables and writes
 * results.json.
 */
import {
  type ChildProcess,
  execFileSync,
  fork,
  spawn,
} from "node:child_process"
import { writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { build } from "esbuild"
import {
  type Abi,
  createPublicClient,
  createTestClient,
  createWalletClient,
  defineChain,
  type Hex,
  http,
  maxUint256,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { Seaport } from "../src/index"
import { orderToJson } from "../src/utils/json"
import {
  ConduitController,
  DomainRegistry,
  Multicall3,
  Seaport as SeaportArtifact,
  TestERC20,
  TestERC721,
} from "../test/utils/artifacts"

export type Context = {
  rpcUrl: string
  proxyUrl: string
  anvilUrl: string
  snapshot: string
  seaport: string
  domainRegistry: string
  erc721: string
  erc20: string
  offerer: string
  offererKey: string
  fulfiller: string
  fulfillerKey: string
  feeRecipient: string
  royaltyRecipient: string
  /** Signed orders, as JSON: decimal strings, which 5.x takes as they are. */
  orders: { listing: any; batch: any[]; hashing: any[] }
}

const args = process.argv.slice(2)
const option = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? undefined : args[i + 1]
}
const latencies = option("latency") ? [Number(option("latency"))] : [0, 50]
const iterations = Number(option("iterations") ?? 15)
// --only <text> runs the scenarios whose name contains it; --impl a
// comma-separated subset of the implementations.
const only = option("only")
const impls = option("impl")?.split(",") ?? [
  "ethers",
  "upstream",
  "upstream-batched",
  "this",
]
const LABELS: Record<string, string> = {
  ethers: "5.0.0 (ethers)",
  upstream: "6.0.1 (viem)",
  "upstream-batched": "6.0.1, viem batching on",
  this: "this branch",
}

// anvil's default accounts.
const KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
] as const
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"

const freePort = () =>
  new Promise<number>(resolve => {
    const server = createServer()
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

const children: ChildProcess[] = []
process.on("exit", () => {
  for (const child of children) child.kill()
})

const anvilPort = await freePort()
children.push(
  spawn(
    "anvil",
    [
      "--port",
      String(anvilPort),
      "--chain-id",
      "1",
      "--disable-code-size-limit",
      "--silent",
    ],
    { stdio: "ignore" },
  ),
)
const anvilUrl = `http://127.0.0.1:${anvilPort}`
for (let i = 0; ; i++) {
  try {
    await fetch(anvilUrl, {
      method: "POST",
      body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}',
      headers: { "content-type": "application/json" },
    })
    break
  } catch {
    if (i > 100) throw new Error("anvil did not start")
    await new Promise(r => setTimeout(r, 100))
  }
}

// Deploy and seed outside any measurement.
const chain = defineChain({
  id: 1,
  name: "anvil",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [anvilUrl] } },
  contracts: { multicall3: { address: MULTICALL3 } },
})
const transport = http(anvilUrl)
const publicClient = createPublicClient({ chain, transport })
const testClient = createTestClient({ chain, mode: "anvil", transport })
const [offererAccount, fulfillerAccount] = KEYS.map(key =>
  privateKeyToAccount(key),
)
const wallet = createWalletClient({ chain, transport, account: offererAccount })
const deploy = async (
  artifact: { abi: Abi; bytecode: Hex },
  args: unknown[] = [],
) => {
  const hash = await wallet.deployContract({ ...artifact, args })
  const { contractAddress } = await publicClient.waitForTransactionReceipt({
    hash,
  })
  return contractAddress as `0x${string}`
}
const write = async (
  address: `0x${string}`,
  abi: Abi,
  name: string,
  args: unknown[],
) =>
  publicClient.waitForTransactionReceipt({
    hash: await wallet.writeContract({
      address,
      abi,
      functionName: name,
      args,
    }),
  })

await testClient.setCode({
  address: MULTICALL3,
  bytecode: (await publicClient.getCode({
    address: await deploy(Multicall3),
  })) as Hex,
})
const seaportAddress = await deploy(SeaportArtifact, [
  await deploy(ConduitController),
])
const domainRegistryAddress = await deploy(DomainRegistry)
const erc721 = await deploy(TestERC721)
const erc20 = await deploy(TestERC20)

for (let id = 1n; id <= 40n; id++) {
  await write(erc721, TestERC721.abi, "mint", [offererAccount.address, id])
}
await write(erc721, TestERC721.abi, "setApprovalForAll", [seaportAddress, true])
await write(erc20, TestERC20.abi, "mint", [offererAccount.address, 10n ** 24n])
await write(erc20, TestERC20.abi, "approve", [seaportAddress, maxUint256])

const context: Omit<Context, "rpcUrl" | "proxyUrl" | "snapshot"> = {
  anvilUrl,
  seaport: seaportAddress,
  domainRegistry: domainRegistryAddress,
  erc721,
  erc20,
  offerer: offererAccount.address,
  offererKey: KEYS[0],
  fulfiller: fulfillerAccount.address,
  fulfillerKey: KEYS[1],
  feeRecipient: "0x0000000000000000000000000000000000000fee",
  royaltyRecipient: "0x000000000000000000000000000000000000c0de",
  orders: { listing: undefined, batch: [], hashing: [] },
}

// Signed orders for the fulfillment scenarios. Orders are plain data, valid
// for every implementation.
const seaport = new Seaport({
  publicClient,
  walletClient: wallet,
  seaportAddress,
  domainRegistryAddress,
})
const sign = async (identifier: bigint) =>
  orderToJson(
    await (
      await seaport.createOrder({
        startTime: 0n,
        offer: [{ itemType: 2, token: erc721, identifier }],
        consideration: [
          { amount: 9750000000000000000n, recipient: offererAccount.address },
        ],
        fees: [
          {
            recipient: context.feeRecipient as `0x${string}`,
            basisPoints: 100,
          },
          {
            recipient: context.royaltyRecipient as `0x${string}`,
            basisPoints: 150,
          },
        ],
      })
    ).executeAllActions(),
  )
context.orders.listing = await sign(1n)
for (let id = 2n; id <= 21n; id++) context.orders.batch.push(await sign(id))
context.orders.hashing = Array.from({ length: 1000 }, (_, i) => ({
  ...context.orders.listing,
  parameters: {
    ...context.orders.listing.parameters,
    salt: String(i + 1),
  },
}))
const snapshot = await testClient.snapshot()

const scenarios = [
  { name: "createOrder: ERC721 listing", network: true },
  { name: "createOrder: ERC20 offer", network: true },
  { name: "createBulkOrders: 32 listings", network: true },
  { name: "fulfillOrder: listing (build)", network: true },
  { name: "fulfillOrder: listing (build + send)", network: true },
  { name: "fulfillOrders: 20 listings (build)", network: true },
  { name: "getOrderHash: 1,000 orders", network: false },
  { name: "criteria tree: 10k ids, root + 100 proofs", network: false },
]

type Result = {
  impl: string
  scenario: string
  importMs: number
  startupHeap: number
  ms: number
  cpuMs: number
  httpRequests: number
  rpcCalls: number
  bytes: number
  methods: Record<string, number>
  allocatedBytes?: number
  retainedHeap: number
}

// Too large for an environment variable, so workers read it from a file.
const writeContext = (proxyUrl: string) => {
  const file = join(tmpdir(), `seaport-bench-${process.pid}.json`)
  writeFileSync(
    file,
    JSON.stringify({ ...context, rpcUrl: proxyUrl, proxyUrl, snapshot }),
  )
  return file
}

const runWorker = (
  impl: string,
  scenario: string,
  proxyUrl: string,
  latency: number,
  memory: boolean,
): Result => {
  const output = execFileSync(
    process.execPath,
    ["--expose-gc", "--import", "tsx", "worker.ts"],
    {
      env: {
        ...process.env,
        BENCH_CONTEXT: writeContext(proxyUrl),
        BENCH_IMPL: impl,
        BENCH_SCENARIO: scenario,
        BENCH_ITERATIONS: String(
          latency > 0 ? Math.max(5, Math.ceil(iterations / 3)) : iterations,
        ),
        BENCH_WARMUP: latency > 0 ? "1" : "3",
        BENCH_MEMORY: memory ? "1" : "0",
      },
      maxBuffer: 1 << 26,
    },
  )
  return JSON.parse(output.toString())
}

const startProxy = async (latency: number) => {
  const port = await freePort()
  const proxy = fork("proxy.mjs", [String(port), anvilUrl, String(latency)], {
    stdio: "ignore",
  })
  children.push(proxy)
  await new Promise(resolve => proxy.once("message", resolve))
  return { proxy, url: `http://127.0.0.1:${port}` }
}

const all: Record<string, Record<string, Result>>[] = []
const report: string[] = []
const fmt = (n: number, digits = 1) =>
  n >= 100 ? n.toFixed(0) : n.toFixed(digits)
const ratio = (a: number, b: number) =>
  b === 0 ? (a === 0 ? "=" : "∞") : `${fmt(a / b)}x`

/**
 * One table per metric: a row per scenario, a column per implementation,
 * each cell with its ratio to the first implementation (ethers).
 */
const table = (
  title: string,
  results: Record<string, Record<string, Result>>,
  value: (r: Result) => number | undefined,
  show: (n: number) => string,
) => {
  report.push(
    `#### ${title}\n`,
    `| Scenario | ${impls.map(i => LABELS[i] ?? i).join(" | ")} |`,
    `|---|${impls.map(() => "---").join("|")}|`,
  )
  for (const [name, byImpl] of Object.entries(results)) {
    const base = value(byImpl[impls[0]])
    const cells = impls.map((impl, i) => {
      const v = byImpl[impl] && value(byImpl[impl])
      if (v === undefined) return "n/a"
      return i === 0 || base === undefined
        ? show(v)
        : `${show(v)} (**${ratio(base, v)}**)`
    })
    report.push(`| ${name} | ${cells.join(" | ")} |`)
  }
  report.push("")
}

for (const latency of latencies) {
  const { proxy, url } = await startProxy(latency)
  const results: Record<string, Record<string, Result>> = {}
  for (const { name, network } of scenarios) {
    if (latency > 0 && !network) continue
    if (only && !name.includes(only)) continue
    results[name] = {}
    for (const impl of impls) {
      const timing = runWorker(impl, name, url, latency, false)
      if (latency === 0) {
        const memory = runWorker(impl, name, url, latency, true)
        timing.allocatedBytes = memory.allocatedBytes
      }
      results[name][impl] = timing
      process.stderr.write(
        `${latency}ms ${name} ${impl}: ${fmt(timing.ms)}ms, ${timing.httpRequests} req, ${timing.rpcCalls} calls\n`,
      )
    }
  }
  proxy.kill()
  all.push(results)

  report.push(
    `### ${latency === 0 ? "Local node (no added latency)" : `${latency} ms per request (hosted RPC)`}\n`,
  )
  const ms = (n: number) => `${fmt(n)} ms`
  const count = (n: number) => `${n}`
  table("Wall time", results, r => r.ms, ms)
  if (latency === 0) {
    table("CPU time", results, r => r.cpuMs, ms)
    table(
      "Memory allocated per operation",
      results,
      r =>
        r.allocatedBytes === undefined ? undefined : r.allocatedBytes / 1024,
      n => `${fmt(n)} KB`,
    )
  }
  const network = Object.fromEntries(
    Object.entries(results).filter(
      ([name]) => scenarios.find(s => s.name === name)?.network,
    ),
  )
  table("JSON-RPC calls", network, r => r.rpcCalls, count)
  table("HTTP requests", network, r => r.httpRequests, count)
  if (latency === 0) {
    table(
      "Request and response bytes",
      network,
      r => r.bytes / 1024,
      n => `${fmt(n)} KB`,
    )
  }
}

// Startup: import + construct, and the heap that stays live afterwards.
// Every worker measures it, so take the median over all of an
// implementation's workers.
{
  const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const startup = (impl: string, key: "importMs" | "startupHeap") =>
    median(
      all.flatMap(results =>
        Object.values(results).flatMap(byImpl =>
          byImpl[impl] ? [byImpl[impl][key]] : [],
        ),
      ),
    )
  const row = (key: "importMs" | "startupHeap", show: (n: number) => string) =>
    impls
      .map((impl, n) => {
        const v = startup(impl, key)
        return n
          ? `${show(v)} (**${ratio(startup(impls[0], key), v)}**)`
          : show(v)
      })
      .join(" | ")
  report.push(
    "### Startup (median over every worker)\n",
    `| | ${impls.map(i => LABELS[i] ?? i).join(" | ")} |`,
    `|---|${impls.map(() => "---").join("|")}|`,
    `| Import + construct two instances | ${row("importMs", n => `${fmt(n)} ms`)} |`,
    `| Heap in use afterwards | ${row("startupHeap", n => `${fmt(n / 2 ** 20)} MB`)} |`,
    "",
  )
}

// Bundle size of an app that creates and fulfills orders.
{
  const run = `export const run = (o) => Promise.all([seaport.createOrder(o), seaport.fulfillOrder({ order: o })])`
  const sources: Record<string, string> = {
    ethers: `import { Seaport } from "seaport-js-5.0.0"
import { JsonRpcProvider } from "ethers"
const seaport = new Seaport(new JsonRpcProvider("http://localhost"))
${run}`,
    upstream: `import { Seaport } from "seaport-js-6.0.1"
import { createPublicClient, http } from "viem"
import { mainnet } from "viem/chains"
const seaport = new Seaport({ publicClient: createPublicClient({ chain: mainnet, transport: http() }) })
${run}`,
    this: `import { Seaport } from "../src/index"
import { createPublicClient, http } from "viem"
import { mainnet } from "viem/chains"
const seaport = new Seaport({ publicClient: createPublicClient({ chain: mainnet, transport: http() }) })
${run}`,
  }
  const bundle = async (impl: string) => {
    const result = await build({
      stdin: {
        contents: sources[impl],
        resolveDir: process.cwd(),
        loader: "ts",
      },
      bundle: true,
      minify: true,
      format: "esm",
      platform: "browser",
      write: false,
      logLevel: "silent",
      // merkletreejs needs Node's buffer module in a browser bundle; mark it
      // external so every bundle is measured without a polyfill.
      external: ["buffer", "crypto"],
    })
    const code = result.outputFiles[0].contents
    return { raw: code.length, gzip: gzipSync(code).length }
  }
  // Client options do not change the bundle, so one column per package.
  const bundled = impls.filter(impl => sources[impl])
  const sizes = await Promise.all(bundled.map(bundle))
  report.push(
    "### Bundle size (create + fulfill, minified, browser)\n",
    `| | ${bundled.map(i => LABELS[i] ?? i).join(" | ")} |`,
    `|---|${bundled.map(() => "---").join("|")}|`,
    `| Minified | ${sizes.map((s, n) => `${fmt(s.raw / 1024)} KB${n ? ` (**${ratio(sizes[0].raw, s.raw)}** smaller)` : ""}`).join(" | ")} |`,
    `| Gzipped | ${sizes.map((s, n) => `${fmt(s.gzip / 1024)} KB${n ? ` (**${ratio(sizes[0].gzip, s.gzip)}** smaller)` : ""}`).join(" | ")} |`,
    "",
  )
}

writeFileSync("results.json", `${JSON.stringify(all, null, 2)}\n`)
process.stdout.write(`${report.join("\n")}\n`)
process.exit(0)
