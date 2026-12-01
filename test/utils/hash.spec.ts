import { expect } from "chai"
import { type Address, type Hex, hashStruct, keccak256 } from "viem"
import { EIP_712_ORDER_TYPE, ItemType, OrderType } from "../../src/constants"
import type { OrderComponents } from "../../src/types"
import { getBulkOrderTree } from "../../src/utils/eip712/bulk-orders"
import { getOrderHash, toTypedOrderComponents } from "../../src/utils/hash"

// getOrderHash and the bulk order digest are built from hand-written type
// strings rather than viem's hashStruct, for speed. These check them against
// hashStruct and hashTypedData, which derive the types from EIP_712_ORDER_TYPE.
describe("order hashing", () => {
  const word = (seed: number) =>
    keccak256(`0x${seed.toString(16).padStart(2, "0")}`)
  const address = (seed: number) => word(seed).slice(0, 42) as Address

  const order = (seed: number): OrderComponents => ({
    offerer: address(seed),
    zone: address(seed + 1),
    offer: [
      {
        itemType: ItemType.ERC721_WITH_CRITERIA,
        token: address(seed + 2),
        identifierOrCriteria: BigInt(word(seed + 3)),
        startAmount: 1n,
        endAmount: 1n,
      },
      {
        itemType: ItemType.ERC1155,
        token: address(seed + 4),
        identifierOrCriteria: 7n,
        startAmount: 5n,
        endAmount: 3n,
      },
    ],
    consideration: [
      {
        itemType: ItemType.NATIVE,
        token: address(0),
        identifierOrCriteria: 0n,
        startAmount: 10n ** 18n,
        endAmount: 2n * 10n ** 18n,
        recipient: address(seed + 5),
      },
      {
        itemType: ItemType.ERC20,
        token: address(seed + 6),
        identifierOrCriteria: 0n,
        startAmount: 25n,
        endAmount: 25n,
        recipient: address(seed + 7),
      },
    ],
    orderType: OrderType.PARTIAL_RESTRICTED,
    startTime: 1_700_000_000n,
    endTime: 2n ** 256n - 1n,
    zoneHash: word(seed + 8),
    salt: BigInt(word(seed + 9)),
    conduitKey: word(seed + 10) as Hex,
    counter: BigInt(seed),
    totalOriginalConsiderationItems: 2n,
  })

  it("matches hashStruct over EIP_712_ORDER_TYPE", () => {
    for (const components of [
      order(1),
      { ...order(2), offer: [], consideration: [] },
    ]) {
      expect(getOrderHash(components)).to.eq(
        hashStruct({
          data: toTypedOrderComponents(components),
          primaryType: "OrderComponents",
          types: EIP_712_ORDER_TYPE,
        }),
      )
    }
  })

  it("matches hashStruct for a bulk order", () => {
    for (const count of [1, 3, 5]) {
      const tree = getBulkOrderTree(
        Array.from({ length: count }, (_, i) =>
          toTypedOrderComponents(order(i * 20)),
        ),
      )
      expect(tree.getBulkOrderHash()).to.eq(
        hashStruct({
          data: { tree: tree.getDataToSign() },
          primaryType: "BulkOrder",
          types: tree.types,
        } as Parameters<typeof hashStruct>[0]),
      )
    }
  })
})
