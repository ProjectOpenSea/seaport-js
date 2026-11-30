import { getAddress, JsonRpcProvider, type JsonRpcSigner } from "ethers"
import {
  Conduit__factory,
  ConduitController__factory,
  DomainRegistry__factory,
  Seaport__factory,
  TestERC20__factory,
  TestERC20USDC__factory,
  TestERC721__factory,
  TestERC1155__factory,
  TestERC1271TwoOwnerWallet__factory,
  TestERC1271Wallet__factory,
  TestERC1271WrappedWallet__factory,
  TestExtraDataZone__factory,
} from "../typechain-types"

const FACTORIES = {
  Seaport: Seaport__factory,
  Conduit: Conduit__factory,
  ConduitController: ConduitController__factory,
  DomainRegistry: DomainRegistry__factory,
  TestERC20: TestERC20__factory,
  TestERC20USDC: TestERC20USDC__factory,
  TestERC721: TestERC721__factory,
  TestERC1155: TestERC1155__factory,
  TestERC1271Wallet: TestERC1271Wallet__factory,
  TestERC1271TwoOwnerWallet: TestERC1271TwoOwnerWallet__factory,
  TestERC1271WrappedWallet: TestERC1271WrappedWallet__factory,
  TestExtraDataZone: TestExtraDataZone__factory,
}

export type ContractName = keyof typeof FACTORIES
export type ContractFactoryFor<N extends ContractName> = InstanceType<
  (typeof FACTORIES)[N]
>

/**
 * The slice of Hardhat's `ethers` helper the suite used, backed by a plain
 * JsonRpcProvider talking to anvil.
 */
export type TestEthers = {
  provider: JsonRpcProvider
  getSigners: () => Promise<JsonRpcSigner[]>
  getSigner: (address: string) => Promise<JsonRpcSigner>
  /** Factory for a compiled contract, deploying from the first account. */
  getContractFactory: <N extends ContractName>(
    name: N,
    signer?: JsonRpcSigner,
  ) => Promise<ContractFactoryFor<N>>
  getAddress: typeof getAddress
}

let cached: TestEthers | undefined

export const getTestEthers = (): TestEthers => {
  if (cached) return cached

  const url = process.env.SEAPORT_JS_RPC_URL
  if (!url) {
    throw new Error(
      "SEAPORT_JS_RPC_URL is unset. Run the suite with `npm test`, which starts anvil.",
    )
  }

  // The network is detected once, so a node supplied through
  // SEAPORT_JS_RPC_URL signs with its own chain id. The node npm test starts
  // reports 1.
  const provider = new JsonRpcProvider(url, undefined, {
    staticNetwork: true,
    // Tests revert the chain between cases, so a cached block or balance from
    // the previous case would be wrong.
    cacheTimeout: -1,
    pollingInterval: 50,
    // Every call is sequential in a test, so batching only adds its 10ms
    // stall to each request.
    batchMaxCount: 1,
  })

  let signers: Promise<JsonRpcSigner[]> | undefined
  const getSigners = () => {
    signers ??= provider
      .listAccounts()
      .then(accounts =>
        accounts.length > 0
          ? accounts
          : Promise.reject(new Error("the node exposes no unlocked accounts")),
      )
    return signers
  }

  cached = {
    provider,
    getSigners,
    getSigner: address => provider.getSigner(address),
    getContractFactory: async (name, signer) => {
      const runner = signer ?? (await getSigners())[0]
      return new FACTORIES[name](runner) as ContractFactoryFor<typeof name>
    },
    getAddress,
  }
  return cached
}
