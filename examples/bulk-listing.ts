// Lists three ERC-721s for 10 ETH each with one signature, then fulfills one
// of the listings.
//
// `createBulkOrders` builds a Merkle tree from the orders and asks the wallet
// to sign only its root. Each returned order's `signature` holds that root
// signature, the order's position in the tree and its proof, so Seaport
// checks every order on its own: a buyer can fill one listing and leave the
// others open.
import { type CreateOrderInput, ItemType } from "@opensea/seaport-js"
import { parseEther } from "viem"
import { seaport } from "./rpc-provider"

const offerer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
const fulfiller = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

// Seaport compares startTime with the block time, and a local fork's clock can
// be behind this machine's, which is what startTime defaults to.
const { timestamp: startTime } = await seaport.publicClient.getBlock()

const listing = (identifier: bigint): CreateOrderInput => ({
  startTime,
  offer: [
    {
      itemType: ItemType.ERC721,
      token: "0x8a90CAb2b38dba80c64b7734e58Ee1dB38B8992e",
      identifier,
    },
  ],
  consideration: [{ amount: parseEther("10"), recipient: offerer }],
})

const { executeAllActions } = await seaport.createBulkOrders(
  [listing(1n), listing(2n), listing(3n)],
  { account: offerer },
)

// One signature request covers all three orders
const orders = await executeAllActions()

const { executeAllActions: executeAllFulfillActions } =
  await seaport.fulfillOrder({ order: orders[1], account: fulfiller })

const hash = await executeAllFulfillActions()
const receipt = await seaport.publicClient.waitForTransactionReceipt({ hash })
if (receipt.status !== "success") throw new Error("Fulfillment reverted")
console.log(`Fulfilled in block ${receipt.blockNumber}`)
