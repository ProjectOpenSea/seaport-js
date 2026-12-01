import {
  type Abi,
  type Account,
  type Address,
  type Chain,
  createPublicClient,
  createTestClient,
  createWalletClient,
  defineChain,
  getAddress,
  type Hex,
  http,
  type PublicClient,
  type TestClient,
  type Transport,
  type WalletClient,
} from "viem"

/**
 * viem clients talking to the anvil node mocha's global setup started (see
 * anvil.ts), or to the node in SEAPORT_JS_RPC_URL.
 */
export type TestChain = {
  chain: Chain
  publicClient: PublicClient<Transport, Chain>
  /** Sends from `accounts[0]` unless a call passes another `account`. */
  walletClient: WalletClient<Transport, Chain, Account>
  testClient: TestClient<"anvil", Transport, Chain>
  /** The node's unlocked accounts. */
  accounts: Address[]
  /** Deploys a contract and waits for it, from `accounts[0]` unless `account` is given. */
  deploy: (
    artifact: { abi: Abi; bytecode: Hex },
    args?: readonly unknown[],
    account?: Address,
  ) => Promise<Address>
}

export const MULTICALL3_ADDRESS = "0xcA11bde05977b3631167028862bE2a173976CA11"

let cached: Promise<TestChain> | undefined

const connect = async (): Promise<TestChain> => {
  const url = process.env.SEAPORT_JS_RPC_URL
  if (!url) {
    throw new Error(
      "SEAPORT_JS_RPC_URL is unset. Run the suite with `npm test`, which starts anvil.",
    )
  }

  // Every call in a test is sequential, so batching would only add latency.
  const rpc = http(url, { batch: false })

  // Anvil answers eth_sendTransaction before it has mined the transaction, so
  // a test that sends and then reads state can read the old state. Hold the
  // answer until the receipt exists, which is what the suite assumes (and what
  // Hardhat did). Library code waits for receipts on its own regardless.
  const transport: Transport = options => {
    const inner = rpc(options)
    const request = (async (args: Parameters<typeof inner.request>[0]) => {
      const result = await inner.request(args)
      if (
        args.method === "eth_sendTransaction" ||
        args.method === "eth_sendRawTransaction"
      ) {
        while (
          !(await inner.request({
            method: "eth_getTransactionReceipt",
            params: [result as Hex],
          }))
        ) {
          await new Promise(resolve => setTimeout(resolve, 5))
        }
      }
      return result
    }) as typeof inner.request
    return { ...inner, request }
  }

  const chainId = await createPublicClient({ transport }).getChainId()
  const chain = defineChain({
    id: chainId,
    name: "anvil",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [url] } },
    // setup.ts puts Multicall3 at its canonical address, as on every chain in
    // viem/chains, so the library batches its reads the way it does there.
    contracts: { multicall3: { address: MULTICALL3_ADDRESS } },
  })

  const publicClient = createPublicClient({
    chain,
    transport,
    // Tests revert the chain between cases, so a cached block number would be
    // wrong, and receipts arrive as soon as anvil mines.
    cacheTime: 0,
    pollingInterval: 50,
  })
  const testClient = createTestClient({ chain, mode: "anvil", transport })

  const accounts = await createWalletClient({ chain, transport }).getAddresses()
  if (accounts.length === 0) {
    throw new Error("the node exposes no unlocked accounts")
  }

  const walletClient = createWalletClient({
    chain,
    transport,
    account: accounts[0],
  })

  const deploy: TestChain["deploy"] = async (artifact, args = [], account) => {
    const hash = await walletClient.deployContract({
      abi: artifact.abi,
      bytecode: artifact.bytecode,
      args: args as unknown[],
      account: account ?? accounts[0],
    })
    const { contractAddress, status } =
      await publicClient.waitForTransactionReceipt({ hash })
    if (status !== "success" || !contractAddress) {
      throw new Error(`deployment ${hash} failed`)
    }
    return getAddress(contractAddress)
  }

  return { chain, publicClient, walletClient, testClient, accounts, deploy }
}

export const getTestChain = (): Promise<TestChain> => {
  cached ??= connect()
  return cached
}
