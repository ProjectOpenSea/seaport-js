// Offers 10 WETH for any ERC-721 in a collection, then fulfills the offer.
//
// A collection offer is a criteria-based item: instead of a single
// `identifier`, the consideration item takes `identifiers`, and an empty list
// matches any token in the collection. The fulfiller chooses the token they
// sell and passes it in `considerationCriteria`. A collection-wide offer needs
// no proof, so `proof` is an empty array.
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
        amount: parseEther("10"),
        // WETH
        token: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
      },
    ],
    consideration: [
      {
        itemType: ItemType.ERC721,
        token: "0x8a90CAb2b38dba80c64b7734e58Ee1dB38B8992e",
        identifiers: [],
        recipient: offerer,
      },
    ],
  },
  { account: offerer },
)

const order = await executeAllActions()

const { executeAllActions: executeAllFulfillActions } =
  await seaport.fulfillOrder({
    order,
    account: fulfiller,
    // The token the fulfiller sells into the offer
    considerationCriteria: [{ identifier: 1n, proof: [] }],
  })

const hash = await executeAllFulfillActions()
const receipt = await seaport.publicClient.waitForTransactionReceipt({ hash })
if (receipt.status !== "success") throw new Error("Fulfillment reverted")
console.log(`Fulfilled in block ${receipt.blockNumber}`)
