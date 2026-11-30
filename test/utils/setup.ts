import { Seaport } from "../../src/seaport"
import type {
  DomainRegistry,
  Seaport as SeaportContract,
  TestERC20,
  TestERC20USDC,
  TestERC721,
  TestERC1155,
  TestERC1271Wallet,
} from "../typechain-types"
import { getTestEthers, type TestEthers } from "./chain"

type Fixture = {
  seaportContract: SeaportContract
  seaport: Seaport
  domainRegistry: DomainRegistry
  testErc721: TestERC721
  testErc20: TestERC20
  testErc20USDC: TestERC20USDC
  testErc1155: TestERC1155
  testERC1271Wallet: TestERC1271Wallet
  seaportWithSigner: Seaport
  ethers: TestEthers
}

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
export type ChainTimeProvider = {
  provider: {
    getBlock: (tag: string) => Promise<{ timestamp: number } | null>
    send: (method: string, params: unknown[]) => Promise<unknown>
  }
}

export const syncChainTimeToWallClock = async (
  ethers: ChainTimeProvider,
  // Rounded up so the chain is never behind an order stamped with
  // Math.floor(Date.now() / 1000) later in the same second. Anvil, unlike
  // Hardhat, can mine several blocks with one timestamp, so nothing else
  // closes that gap.
  nowSeconds = Math.ceil(Date.now() / 1000),
) => {
  const latest = await ethers.provider.getBlock("latest")

  if (!latest || latest.timestamp >= nowSeconds) {
    return false
  }

  await ethers.provider.send("evm_setNextBlockTimestamp", [nowSeconds])
  await ethers.provider.send("evm_mine", [])
  return true
}

type Deployment = {
  seaportContract: SeaportContract
  domainRegistry: DomainRegistry
  testErc721: TestERC721
  testErc1155: TestERC1155
  testErc20: TestERC20
  testErc20USDC: TestERC20USDC
  testERC1271Wallet: TestERC1271Wallet
}

/**
 * Contracts every suite starts with. They are deployed once per run, then
 * the chain is snapshotted; each test reverts to that snapshot, so it sees the
 * same addresses and fresh state without paying for the deployments again.
 */
let deployment: Deployment | undefined
let snapshotId: string | undefined

const deploy = async (ethers: TestEthers): Promise<Deployment> => {
  const deployed = async <T extends { waitForDeployment(): Promise<T> }>(
    contract: Promise<T>,
  ) => (await contract).waitForDeployment()

  const conduitController = await deployed(
    (await ethers.getContractFactory("ConduitController")).deploy(),
  )
  const seaportContract = await deployed(
    (await ethers.getContractFactory("Seaport")).deploy(
      await conduitController.getAddress(),
    ),
  )

  return {
    // The test build of Seaport and the library's ABI-only binding describe
    // the same contract, so the cast only swaps one generated type for the
    // other.
    seaportContract: seaportContract as unknown as SeaportContract,
    domainRegistry: await deployed(
      (await ethers.getContractFactory("DomainRegistry")).deploy(),
    ),
    testErc721: await deployed(
      (await ethers.getContractFactory("TestERC721")).deploy(),
    ),
    testErc1155: await deployed(
      (await ethers.getContractFactory("TestERC1155")).deploy(),
    ),
    testErc20: await deployed(
      (await ethers.getContractFactory("TestERC20")).deploy(),
    ),
    testErc20USDC: await deployed(
      (await ethers.getContractFactory("TestERC20USDC")).deploy(),
    ),
    testERC1271Wallet: await deployed(
      (await ethers.getContractFactory("TestERC1271Wallet")).deploy(),
    ),
  }
}

/** Returns the chain to the post-deployment snapshot, deploying on first use. */
const resetChain = async (ethers: TestEthers): Promise<Deployment> => {
  if (deployment && snapshotId) {
    const reverted = await ethers.provider.send("evm_revert", [snapshotId])
    if (reverted !== true) {
      throw new Error(`evm_revert(${snapshotId}) failed`)
    }
  } else {
    deployment = await deploy(ethers)
  }
  // A snapshot is consumed by reverting to it, so take a fresh one each time.
  snapshotId = await ethers.provider.send("evm_snapshot", [])
  return deployment
}

export const describeWithFixture = (
  name: string,
  suiteCb: (fixture: Fixture) => unknown,
) => {
  describe(name, () => {
    const fixture: Partial<Fixture> = {}

    beforeEach(async () => {
      const ethers = getTestEthers()
      const contracts = await resetChain(ethers)

      const overrides = {
        contractAddress: await contracts.seaportContract.getAddress(),
        domainRegistryAddress: await contracts.domainRegistry.getAddress(),
      }
      const [signer] = await ethers.getSigners()

      // In order for cb to get the correct fixture values we have
      // to pass a reference to an object that we mutate.
      Object.assign(fixture, contracts, {
        seaport: new Seaport(ethers.provider, { overrides }),
        seaportWithSigner: new Seaport(signer, { overrides }),
        ethers,
      })

      await syncChainTimeToWallClock(ethers)
    })

    suiteCb(fixture as Fixture)
  })
}
