// Lists ten units of an ERC-1155 for 10 ETH in total, then buys three of them
// and adds a tip for the marketplace.
//
// With `allowPartialFills` the order can be filled in parts. A fill is
// measured in units of `getMaximumSizeForOrder(order)`, the greatest common
// divisor of the order's amounts: here 10, so one unit is one token for 1 ETH.
//
// Tips are given for the whole order and Seaport scales them by the fill
// fraction, so a 1 ETH tip on a 3/10 fill pays 0.3 ETH. A tip that does not
// divide evenly by the fraction throws `SeaportError` with code `INEXACT_TIP`,
// because Seaport would revert the fill.
import { getMaximumSizeForOrder, ItemType } from "@opensea/seaport-js"
import { parseEther } from "viem"
import { seaport } from "./rpc-provider"

const offerer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
const fulfiller = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
const marketplace = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"

// Seaport compares startTime with the block time, and a local fork's clock can
// be behind this machine's, which is what startTime defaults to.
const { timestamp: startTime } = await seaport.publicClient.getBlock()

const { executeAllActions } = await seaport.createOrder(
  {
    startTime,
    offer: [
      {
        itemType: ItemType.ERC1155,
        token: "0x88B48F654c30e99bc2e4A1559b4Dcf1aD93FA656",
        identifier: 1n,
        amount: 10n,
      },
    ],
    consideration: [{ amount: parseEther("10"), recipient: offerer }],
    allowPartialFills: true,
  },
  { account: offerer },
)

const order = await executeAllActions()

// 10 units, so each unit is one token for 1 ETH
const units = getMaximumSizeForOrder(order)
console.log(`Order has ${units} units`)

const { executeAllActions: executeAllFulfillActions } =
  await seaport.fulfillOrder({
    order,
    unitsToFill: 3n,
    // 1 ETH for the whole order; this fill pays 0.3 ETH of it
    tips: [{ amount: parseEther("1"), recipient: marketplace }],
    account: fulfiller,
  })

const hash = await executeAllFulfillActions()
const receipt = await seaport.publicClient.waitForTransactionReceipt({ hash })
if (receipt.status !== "success") throw new Error("Fulfillment reverted")
console.log(`Filled 3 of ${units} units in block ${receipt.blockNumber}`)
