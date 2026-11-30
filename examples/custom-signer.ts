// Signs with a key you hold. The signer must be connected to a provider.
import { Seaport } from "@opensea/seaport-js"
import { ethers } from "ethers"

const provider = new ethers.JsonRpcProvider(
  "https://<network>.g.alchemy.com/v2/YOUR-API-KEY",
)

const privateKey = process.env.PRIVATE_KEY
if (!privateKey) {
  throw new Error("Set PRIVATE_KEY")
}

const signer = new ethers.Wallet(privateKey, provider)

export const seaport = new Seaport(signer)
