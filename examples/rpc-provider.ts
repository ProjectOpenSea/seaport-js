// Connects through a JSON-RPC endpoint such as Alchemy. Orders are signed by
// the node's own accounts, so this suits a node that manages them, such as a
// local Hardhat node.
import { Seaport } from "@opensea/seaport-js"
import { ethers } from "ethers"

const provider = new ethers.JsonRpcProvider(
  "https://<network>.g.alchemy.com/v2/YOUR-API-KEY",
)

export const seaport = new Seaport(provider)
