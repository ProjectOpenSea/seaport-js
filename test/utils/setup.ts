import {
  type Abi,
  type Address,
  type GetContractReturnType,
  getContract,
} from "viem"
import { domainRegistryAbi, seaportAbi } from "../../src/abi"
import { Seaport } from "../../src/seaport"
import {
  ConduitController,
  DomainRegistry,
  Multicall3,
  Seaport as SeaportArtifact,
  TestERC20,
  TestERC20USDC,
  TestERC721,
  TestERC1155,
  TestERC1271Wallet,
} from "./artifacts"
import { getTestChain, MULTICALL3_ADDRESS, type TestChain } from "./chain"

/**
 * Pulls the chain's clock forward to wall-clock time.
 *
 * Each test starts by reverting to a snapshot taken after the shared
 * deployments, and evm_revert also rewinds the chain's clock to that snapshot.
 * Wall clock keeps running regardless, so without a resync every test would
 * start further behind real time than the last.
 *
 * That matters because `createOrder` defaults `startTime` to
 * `Math.floor(Date.now() / 1000)`, which is wall clock. When the chain is
 * behind, every order a test creates has a `startTime` in the chain's future,
 * Seaport skips them all as not yet active, and a multi-order fulfillment
 * reverts with `NoSpecifiedOrdersAvailable()`.
 *
 * Only ever moves the clock forward. When a test has put chain time ahead of
 * wall clock, this is a no-op.
 */
export type ChainTimeClients = {
  publicClient: {
    getBlock: (args: {
      blockTag: "latest"
    }) => Promise<{ timestamp: bigint } | null>
  }
  testClient: {
    setNextBlockTimestamp: (args: { timestamp: bigint }) => Promise<unknown>
    mine: (args: { blocks: number }) => Promise<unknown>
  }
}

export const syncChainTimeToWallClock = async (
  { publicClient, testClient }: ChainTimeClients,
  // Rounded up so the chain is never behind an order stamped with
  // Math.floor(Date.now() / 1000) later in the same second. Anvil can mine
  // several blocks with one timestamp, so nothing else closes that gap.
  nowSeconds = Math.ceil(Date.now() / 1000),
) => {
  const latest = await publicClient.getBlock({ blockTag: "latest" })

  if (!latest || latest.timestamp >= BigInt(nowSeconds)) {
    return false
  }

  await testClient.setNextBlockTimestamp({ timestamp: BigInt(nowSeconds) })
  await testClient.mine({ blocks: 1 })
  return true
}

type Deployment = {
  seaportAddress: Address
  domainRegistryAddress: Address
  testErc721: Address
  testErc1155: Address
  testErc20: Address
  testErc20USDC: Address
  testERC1271Wallet: Address
}

/**
 * Contracts every suite starts with. They are deployed once per run, then
 * the chain is snapshotted; each test reverts to that snapshot, so it sees the
 * same addresses and fresh state without paying for the deployments again.
 */
let deployment: Deployment | undefined
let snapshotId: `0x${string}` | undefined

const deployAll = async ({
  deploy,
  publicClient,
  testClient,
}: TestChain): Promise<Deployment> => {
  // Multicall3 has no constructor or storage, so its runtime code works at
  // any address.
  await testClient.setCode({
    address: MULTICALL3_ADDRESS,
    bytecode: (await publicClient.getCode({
      address: await deploy(Multicall3),
    })) as `0x${string}`,
  })
  const conduitController = await deploy(ConduitController)
  return {
    seaportAddress: await deploy(SeaportArtifact, [conduitController]),
    domainRegistryAddress: await deploy(DomainRegistry),
    testErc721: await deploy(TestERC721),
    testErc1155: await deploy(TestERC1155),
    testErc20: await deploy(TestERC20),
    testErc20USDC: await deploy(TestERC20USDC),
    testERC1271Wallet: await deploy(TestERC1271Wallet),
  }
}

/** Returns the chain to the post-deployment snapshot, deploying on first use. */
const resetChain = async (chain: TestChain): Promise<Deployment> => {
  if (deployment && snapshotId) {
    await chain.testClient.revert({ id: snapshotId })
  } else {
    deployment = await deployAll(chain)
  }
  // A snapshot is consumed by reverting to it, so take a fresh one each time.
  snapshotId = await chain.testClient.snapshot()
  return deployment
}

type Contract<TAbi extends Abi> = GetContractReturnType<
  TAbi,
  { public: TestChain["publicClient"]; wallet: TestChain["walletClient"] }
>

type Contracts = {
  seaportContract: Contract<typeof seaportAbi>
  domainRegistry: Contract<typeof domainRegistryAbi>
  testErc721: Contract<typeof TestERC721.abi>
  testErc1155: Contract<typeof TestERC1155.abi>
  testErc20: Contract<typeof TestERC20.abi>
  testErc20USDC: Contract<typeof TestERC20USDC.abi>
  testERC1271Wallet: Contract<typeof TestERC1271Wallet.abi>
}

const contracts = (chain: TestChain, deployed: Deployment): Contracts => {
  const client = { public: chain.publicClient, wallet: chain.walletClient }
  return {
    seaportContract: getContract({
      address: deployed.seaportAddress,
      abi: seaportAbi,
      client,
    }),
    domainRegistry: getContract({
      address: deployed.domainRegistryAddress,
      abi: domainRegistryAbi,
      client,
    }),
    testErc721: getContract({
      address: deployed.testErc721,
      abi: TestERC721.abi,
      client,
    }),
    testErc1155: getContract({
      address: deployed.testErc1155,
      abi: TestERC1155.abi,
      client,
    }),
    testErc20: getContract({
      address: deployed.testErc20,
      abi: TestERC20.abi,
      client,
    }),
    testErc20USDC: getContract({
      address: deployed.testErc20USDC,
      abi: TestERC20USDC.abi,
      client,
    }),
    testERC1271Wallet: getContract({
      address: deployed.testERC1271Wallet,
      abi: TestERC1271Wallet.abi,
      client,
    }),
  }
}

export type Fixture = TestChain &
  Contracts & {
    /** Signs and sends as `accounts[0]` unless a call passes `account`. */
    seaport: Seaport
  }

export const describeWithFixture = (
  name: string,
  suiteCb: (fixture: Fixture) => unknown,
) => {
  describe(name, () => {
    const fixture: Partial<Fixture> = {}

    beforeEach(async () => {
      const chain = await getTestChain()
      const deployed = await resetChain(chain)

      // In order for cb to get the correct fixture values we have
      // to pass a reference to an object that we mutate.
      Object.assign(fixture, chain, contracts(chain, deployed), {
        seaport: new Seaport({
          publicClient: chain.publicClient,
          walletClient: chain.walletClient,
          seaportAddress: deployed.seaportAddress,
          domainRegistryAddress: deployed.domainRegistryAddress,
        }),
      })

      await syncChainTimeToWallClock(chain)
    })

    suiteCb(fixture as Fixture)
  })
}
