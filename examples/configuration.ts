// Every setting other than publicClient is optional. Pass only the ones you
// want to change.
import { Seaport } from "@opensea/seaport-js"
import { createPublicClient, http } from "viem"
import { mainnet } from "viem/chains"

const customConduitKey =
  "0x0000000000000000000000000000000000000000000000000000000000000001"

export const seaport = new Seaport({
  publicClient: createPublicClient({
    chain: mainnet,
    transport: http("https://<network>.g.alchemy.com/v2/YOUR-API-KEY"),
  }),
  ascendingAmountFulfillmentBuffer: 120,
  balanceAndApprovalChecksOnOrderCreation: true,
  // Maps a custom conduit's key to its address, so approvals are checked
  // against that conduit.
  conduitKeyToConduit: {
    [customConduitKey]: "0x0000000000000000000000000000000000000002",
  },
  seaportAddress: "0x0000000000000068F116a894984e2DB1123eB395",
  seaportVersion: "1.6",
  domainRegistryAddress: "0x000000000DaD0DE04D2B2D4a5A74581EBA94124A",
  defaultConduitKey: customConduitKey,
})
