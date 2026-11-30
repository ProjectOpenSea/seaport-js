import { expect } from "chai"
import { zeroAddress, zeroHash } from "viem"
import { ItemType, OrderType } from "../src/constants"
import type { ConsiderationItem, Order, OrderParameters } from "../src/types"
import type { FulfillOrdersMetadata } from "../src/utils/fulfill"
import { generateFulfillOrdersFulfillments } from "../src/utils/fulfill"

const OFFERER = "0x1111111111111111111111111111111111111111" as const
const RECIPIENT = "0x2222222222222222222222222222222222222222" as const
const NFT = "0x3333333333333333333333333333333333333333" as const

const erc721Item = (tokenId: bigint) => ({
  itemType: ItemType.ERC721,
  token: NFT,
  identifierOrCriteria: tokenId,
  startAmount: 1n,
  endAmount: 1n,
})

const makeMeta = ({
  offer = [] as Order["parameters"]["offer"],
  consideration = [] as ConsiderationItem[],
}): FulfillOrdersMetadata[number] => ({
  order: {
    parameters: {
      offerer: OFFERER,
      zone: zeroAddress,
      orderType: OrderType.FULL_OPEN,
      startTime: 0n,
      endTime: 99999999999n,
      zoneHash: zeroHash,
      salt: 0n,
      offer,
      consideration,
      totalOriginalConsiderationItems: BigInt(consideration.length),
      conduitKey: zeroHash,
    } satisfies OrderParameters,
    signature: "0x",
  },
  // Not read by generateFulfillOrdersFulfillments.
  orderHash: zeroHash,
  orderStatus: {
    isValidated: false,
    isCancelled: false,
    totalFilled: 0n,
    totalSize: 1n,
  },
  offerCriteria: [],
  considerationCriteria: [],
  tips: [],
  extraData: "0x",
  offererBalancesAndApprovals: [],
  offererOperator: zeroAddress,
})

describe("ERC721 aggregate key collision", () => {
  it("does not merge offer ERC721s when id and order index concatenate identically", () => {
    const metadata: FulfillOrdersMetadata = Array.from(
      { length: 12 },
      (_, i) =>
        i === 1
          ? makeMeta({ offer: [erc721Item(11n)] })
          : i === 11
            ? makeMeta({ offer: [erc721Item(1n)] })
            : makeMeta({}),
    )
    const { offerFulfillments } = generateFulfillOrdersFulfillments(metadata)
    expect(offerFulfillments).to.deep.equal([
      [{ orderIndex: 1n, itemIndex: 0n }],
      [{ orderIndex: 11n, itemIndex: 0n }],
    ])
  })

  it("does not merge consideration ERC721s when id and order index concatenate identically", () => {
    const c = (id: bigint): ConsiderationItem => ({
      ...erc721Item(id),
      recipient: RECIPIENT,
    })
    const metadata: FulfillOrdersMetadata = Array.from(
      { length: 12 },
      (_, i) =>
        i === 1
          ? makeMeta({ consideration: [c(11n)] })
          : i === 11
            ? makeMeta({ consideration: [c(1n)] })
            : makeMeta({}),
    )
    const { considerationFulfillments } =
      generateFulfillOrdersFulfillments(metadata)
    expect(considerationFulfillments).to.deep.equal([
      [{ orderIndex: 1n, itemIndex: 0n }],
      [{ orderIndex: 11n, itemIndex: 0n }],
    ])
  })
})
