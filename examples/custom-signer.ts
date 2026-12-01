// Signs with a private key you hold, sending through a JSON-RPC endpoint.
import { Seaport } from "@opensea/seaport-js"
import { createPublicClient, createWalletClient, type Hex, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { mainnet } from "viem/chains"

const privateKey = process.env.PRIVATE_KEY as Hex | undefined
if (!privateKey) {
  throw new Error("Set PRIVATE_KEY")
}

const transport = http("https://<network>.g.alchemy.com/v2/YOUR-API-KEY")

export const seaport = new Seaport({
  publicClient: createPublicClient({ chain: mainnet, transport }),
  walletClient: createWalletClient({
    chain: mainnet,
    transport,
    account: privateKeyToAccount(privateKey),
  }),
})
