// Connects through a JSON-RPC node that holds its own accounts, such as a
// local anvil node. The wallet client has no default account, so each call
// names the account it acts as.
//
// The examples that import this use mainnet contracts, so run anvil as a
// mainnet fork that keeps the chain id viem's `foundry` chain expects:
//
//   anvil --fork-url <mainnet RPC URL> --chain-id 31337
//
// The two accounts also need the tokens each example trades.
import { Seaport } from "@opensea/seaport-js"
import { createPublicClient, createWalletClient, http } from "viem"
import { foundry } from "viem/chains"

const transport = http("http://127.0.0.1:8545")

export const seaport = new Seaport({
  publicClient: createPublicClient({ chain: foundry, transport }),
  walletClient: createWalletClient({ chain: foundry, transport }),
})
