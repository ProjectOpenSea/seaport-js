// Round-trip a sample order through JSON without a wallet or RPC connection.
// In an application, use the signed order from createOrder's executeAllActions.
import {
  getOrderHash,
  ItemType,
  OrderType,
  type OrderWithCounter,
  orderFromJson,
  orderToJson,
} from "@opensea/seaport-js"
import { parseEther, zeroAddress, zeroHash } from "viem"

const offerer = "0x1111111111111111111111111111111111111111"

// Synthetic data for serialization only; this is not a signed order.
const order: OrderWithCounter = {
  parameters: {
    offerer,
    zone: zeroAddress,
    offer: [
      {
        itemType: ItemType.ERC721,
        token: "0x2222222222222222222222222222222222222222",
        identifierOrCriteria: 9007199254740993n,
        startAmount: 1n,
        endAmount: 1n,
      },
    ],
    consideration: [
      {
        itemType: ItemType.NATIVE,
        token: zeroAddress,
        identifierOrCriteria: 0n,
        startAmount: parseEther("1"),
        endAmount: parseEther("1"),
        recipient: offerer,
      },
    ],
    orderType: OrderType.FULL_OPEN,
    startTime: 1n,
    endTime: 2n,
    zoneHash: zeroHash,
    salt: 1n,
    conduitKey: zeroHash,
    totalOriginalConsiderationItems: 1n,
    counter: 0n,
  },
  signature: "0x",
}

// JSON.stringify does not support bigint. Convert the order's bigint fields
// to decimal strings before storing or sending it as JSON.
const serialized = JSON.stringify(orderToJson(order))

// JSON.parse alone leaves those fields as strings. Restore the SDK's types.
const restored = orderFromJson(JSON.parse(serialized))
console.log(restored.parameters.offer[0].identifierOrCriteria) // 9007199254740993n
console.log(restored.parameters.consideration[0].startAmount) // 1000000000000000000n

// The hash is unchanged. This is not signature or fulfillment validation.
console.log(
  getOrderHash(restored.parameters) === getOrderHash(order.parameters),
) // true
