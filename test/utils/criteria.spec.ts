import { expect } from "chai"
import { zeroAddress, zeroHash } from "viem"
import { ItemType, OrderType, Side } from "../../src/constants"
import type {
  ConsiderationItem,
  InputCriteria,
  OfferItem,
  Order,
} from "../../src/types"
import { generateCriteriaResolvers } from "../../src/utils/criteria"

const offerItem = (
  itemType: ItemType,
  identifierOrCriteria = 0n,
): OfferItem => ({
  itemType,
  token: zeroAddress,
  identifierOrCriteria,
  startAmount: 1n,
  endAmount: 1n,
})

const considerationItem = (
  itemType: ItemType,
  identifierOrCriteria = 0n,
): ConsiderationItem => ({
  ...offerItem(itemType, identifierOrCriteria),
  recipient: zeroAddress,
})

const order = (
  offer: OfferItem[],
  consideration: ConsiderationItem[] = [],
): Order => ({
  parameters: {
    offerer: zeroAddress,
    zone: zeroAddress,
    orderType: OrderType.FULL_OPEN,
    startTime: 0n,
    endTime: 0n,
    zoneHash: zeroHash,
    salt: 0n,
    offer,
    consideration,
    totalOriginalConsiderationItems: BigInt(consideration.length),
    conduitKey: zeroHash,
  },
  signature: "0x",
})

describe("generateCriteriaResolvers", () => {
  it("resolves criteria by criteria-item order, not by position in the offer array", () => {
    // The ERC20 at index 0 is not a criteria item, so offerCriterias holds a
    // single entry while the criteria item sits at index 1. Indexing the flat
    // criteria array by the item's offer position looked up criterias[0][1],
    // which is undefined.
    const criteria: InputCriteria = { identifier: 42n, proof: [] }

    const resolvers = generateCriteriaResolvers({
      orders: [
        order([
          offerItem(ItemType.ERC20),
          offerItem(ItemType.ERC721_WITH_CRITERIA),
        ]),
      ],
      offerCriterias: [[criteria]],
    })

    expect(resolvers).to.have.lengthOf(1)
    expect(resolvers[0].identifier).to.equal(42n)
    // index stays the position in the full offer array, which is what Seaport's
    // criteria resolvers expect.
    expect(resolvers[0].index).to.equal(1n)
    expect(resolvers[0].orderIndex).to.equal(0n)
    expect(resolvers[0].side).to.equal(Side.OFFER)
  })

  it("pairs multiple criteria items with their criteria in order", () => {
    const resolvers = generateCriteriaResolvers({
      orders: [
        order([
          offerItem(ItemType.ERC20),
          offerItem(ItemType.ERC721_WITH_CRITERIA),
          offerItem(ItemType.ERC1155),
          offerItem(ItemType.ERC1155_WITH_CRITERIA),
        ]),
      ],
      offerCriterias: [
        [
          { identifier: 11n, proof: [] },
          { identifier: 22n, proof: [] },
        ],
      ],
    })

    expect(
      resolvers.map(({ index, identifier }) => ({ index, identifier })),
    ).to.deep.equal([
      { index: 1n, identifier: 11n },
      { index: 3n, identifier: 22n },
    ])
  })

  it("resolves consideration criteria independently of offer criteria", () => {
    const resolvers = generateCriteriaResolvers({
      orders: [
        order(
          [offerItem(ItemType.ERC721_WITH_CRITERIA)],
          [
            considerationItem(ItemType.NATIVE),
            considerationItem(ItemType.ERC1155_WITH_CRITERIA),
          ],
        ),
      ],
      offerCriterias: [[{ identifier: 7n, proof: [] }]],
      considerationCriterias: [[{ identifier: 9n, proof: [] }]],
    })

    expect(
      resolvers.map(({ side, index, identifier }) => ({
        side,
        index,
        identifier,
      })),
    ).to.deep.equal([
      { side: Side.OFFER, index: 0n, identifier: 7n },
      { side: Side.CONSIDERATION, index: 1n, identifier: 9n },
    ])
  })

  it("resolves criteria per order across multiple orders", () => {
    const resolvers = generateCriteriaResolvers({
      orders: [
        order([offerItem(ItemType.ERC721_WITH_CRITERIA)]),
        order([
          offerItem(ItemType.ERC20),
          offerItem(ItemType.ERC721_WITH_CRITERIA),
        ]),
      ],
      offerCriterias: [
        [{ identifier: 100n, proof: [] }],
        [{ identifier: 200n, proof: [] }],
      ],
    })

    expect(
      resolvers.map(({ orderIndex, index, identifier }) => ({
        orderIndex,
        index,
        identifier,
      })),
    ).to.deep.equal([
      { orderIndex: 0n, index: 0n, identifier: 100n },
      { orderIndex: 1n, index: 1n, identifier: 200n },
    ])
  })

  it("throws a clear error when criteria are missing for a criteria item", () => {
    // Previously this threw "Cannot read properties of undefined" from the
    // criterias[orderIndex] lookup rather than a meaningful message.
    expect(() =>
      generateCriteriaResolvers({
        orders: [
          order([offerItem(ItemType.ERC721_WITH_CRITERIA)]),
          order([offerItem(ItemType.ERC721_WITH_CRITERIA)]),
        ],
        offerCriterias: [[{ identifier: 1n, proof: [] }]],
      }),
    ).to.throw(
      "You must supply the appropriate criterias for criteria based items",
    )
  })

  it("returns no resolvers when no items are criteria based", () => {
    expect(
      generateCriteriaResolvers({
        orders: [order([offerItem(ItemType.ERC20)])],
      }),
    ).to.deep.equal([])
  })
})
