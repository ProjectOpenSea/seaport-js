// Lists two ERC-721s as separate orders, then buys both in one transaction.
//
// Unlike `createBulkOrders`, each order here has its own signature. Pass them
// to `fulfillOrders` as `fulfillOrderDetails`: the fulfiller pays for both in
// a single transaction, and `executeAllActions` resolves to its hash.
import { ItemType } from "@opensea/seaport-js"
import { parseEther } from "viem"
import { seaport } from "./rpc-provider"

const offerer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
const fulfiller = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

// Seaport compares startTime with the block time, and a local fork's clock can
// be behind this machine's, which is what startTime defaults to.
const { timestamp: startTime } = await seaport.publicClient.getBlock()

const list = async (identifier: bigint) => {
  const { executeAllActions } = await seaport.createOrder(
    {
      startTime,
      offer: [
        {
          itemType: ItemType.ERC721,
          token: "0x8a90CAb2b38dba80c64b7734e58Ee1dB38B8992e",
          identifier,
        },
      ],
      consideration: [{ amount: parseEther("10"), recipient: offerer }],
    },
    { account: offerer },
  )
  return executeAllActions()
}

// One after the other: the first call sends the collection approval, which
// the second then finds already granted.
const first = await list(1n)
const second = await list(2n)

const { executeAllActions } = await seaport.fulfillOrders({
  fulfillOrderDetails: [{ order: first }, { order: second }],
  account: fulfiller,
})

const hash = await executeAllActions()
const receipt = await seaport.publicClient.waitForTransactionReceipt({ hash })
if (receipt.status !== "success") throw new Error("Fulfillment reverted")
console.log(`Fulfilled both in block ${receipt.blockNumber}`)
