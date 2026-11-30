// Every setting is optional. Pass only the ones you want to change.
import { Seaport } from "@opensea/seaport-js"
import { ethers } from "ethers"

const provider = new ethers.JsonRpcProvider(
  "https://<network>.g.alchemy.com/v2/YOUR-API-KEY",
)

const customConduitKey = "<your conduit key>"

export const seaport = new Seaport(provider, {
  ascendingAmountFulfillmentBuffer: 120,
  balanceAndApprovalChecksOnOrderCreation: true,
  // Maps a custom conduit's key to its address, so approvals are checked
  // against that conduit.
  conduitKeyToConduit: {
    [customConduitKey]: "<your conduit address>",
  },
  overrides: {
    contractAddress: "0x0000000000000068F116a894984e2DB1123eB395",
    seaportVersion: "1.6",
    domainRegistryAddress: "0x000000000DaD0DE04D2B2D4a5A74581EBA94124A",
    defaultConduitKey: customConduitKey,
  },
})
