import { expect } from "chai"
import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  publicActions,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { base, mainnet, optimism, zksync } from "viem/chains"
import { Seaport } from "../../src/seaport"

// Compile-time checks: clients for chains with custom formatters (OP stack,
// zkSync) and clients extended with more actions, as wagmi hands out, have to
// be accepted as they are. tsc runs over this file in `npm run lint`.
describe("Seaport client types", () => {
  const transport = http("http://127.0.0.1:1")
  const account = privateKeyToAccount(
    "0x0123456789012345678901234567890123456789012345678901234567890123",
  )

  it("accepts clients for chains with custom formatters and extended clients", () => {
    const instances = [
      new Seaport({ publicClient: createPublicClient({ transport }) }),
      new Seaport({
        publicClient: createPublicClient({ chain: base, transport }),
        walletClient: createWalletClient({ chain: base, transport, account }),
      }),
      new Seaport({
        publicClient: createPublicClient({ chain: optimism, transport }),
        walletClient: createWalletClient({ chain: optimism, transport }),
      }),
      new Seaport({
        publicClient: createPublicClient({ chain: zksync, transport }),
      }),
      // A wallet client extended with public actions, used for both roles.
      new Seaport({
        publicClient: createWalletClient({
          chain: base,
          transport,
          account,
        }).extend(publicActions),
      }),
      new Seaport({
        publicClient: createPublicClient({ chain: mainnet, transport }),
        walletClient: createWalletClient({
          chain: mainnet,
          transport: custom({ request: async () => null }),
          account,
        }).extend(publicActions),
      }),
    ]
    expect(instances).to.have.length(6)
  })
})
