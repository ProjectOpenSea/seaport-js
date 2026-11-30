// Connects through an injected browser wallet such as MetaMask, signing with
// the account the wallet has selected.
import { Seaport } from "@opensea/seaport-js"
import { type Eip1193Provider, ethers } from "ethers"

declare global {
  interface Window {
    ethereum?: Eip1193Provider
  }
}

if (!window.ethereum) {
  throw new Error("No injected wallet found")
}

const provider = new ethers.BrowserProvider(window.ethereum)
const signer = await provider.getSigner()

export const seaport = new Seaport(signer)
