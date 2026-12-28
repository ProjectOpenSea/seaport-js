// Lists an ERC-721 for 10 ETH, then fulfills the listing.
import { ItemType } from "@opensea/seaport-js"
import { parseEther } from "viem"
import { seaport } from "./rpc-provider"

const offerer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
const fulfiller = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"

// Seaport compares startTime with the block time, and a local fork's clock can
// be behind this machine's, which is what startTime defaults to.
const { timestamp: startTime } = await seaport.publicClient.getBlock()

const { executeAllActions } = await seaport.createOrder(
  {
    startTime,
    offer: [
      {
        itemType: ItemType.ERC721,
        token: "0x8a90CAb2b38dba80c64b7734e58Ee1dB38B8992e",
        identifier: 1n,
      },
    ],
    consideration: [{ amount: parseEther("10"), recipient: offerer }],
  },
  { account: offerer },
)

const order = await executeAllActions()

const { executeAllActions: executeAllFulfillActions } =
  await seaport.fulfillOrder({ order, account: fulfiller })

const hash = await executeAllFulfillActions()
const receipt = await seaport.publicClient.waitForTransactionReceipt({ hash })
if (receipt.status !== "success") throw new Error("Fulfillment reverted")
console.log(`Fulfilled in block ${receipt.blockNumber}`)
