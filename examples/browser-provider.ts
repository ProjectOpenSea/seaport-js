// Connects through an injected browser wallet such as MetaMask, signing with
// the account the wallet has selected.
import { Seaport } from "@opensea/seaport-js"
import {
  createPublicClient,
  createWalletClient,
  custom,
  type EIP1193Provider,
} from "viem"
import { mainnet } from "viem/chains"

declare global {
  interface Window {
    ethereum?: EIP1193Provider
  }
}

if (!window.ethereum) {
  throw new Error("No injected wallet found")
}

const transport = custom(window.ethereum)
const [account] = await window.ethereum.request({
  method: "eth_requestAccounts",
})

export const seaport = new Seaport({
  publicClient: createPublicClient({ chain: mainnet, transport }),
  walletClient: createWalletClient({ chain: mainnet, transport, account }),
})
