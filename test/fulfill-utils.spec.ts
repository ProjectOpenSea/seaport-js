import { expect } from "chai"
import { type Address, getAddress, type Hex, zeroAddress, zeroHash } from "viem"
import { ItemType, OrderType } from "../src/constants"
import type {
  ConsiderationItem,
  OfferItem,
  Order,
  OrderParameters,
  OrderStatus,
} from "../src/types"
import type { FulfillOrdersMetadata } from "../src/utils/fulfill"
import {
  generateFulfillOrdersFulfillments,
  hasExtraData,
  hasOrderExpired,
  isOrderFulfillable,
  offerItemsLandWithFulfiller,
  shouldUseBasicFulfill,
  validateAndSanitizeFromOrderStatus,
} from "../src/utils/fulfill"

const OFFERER: Address = "0x1111111111111111111111111111111111111111"
const RECIPIENT: Address = "0x2222222222222222222222222222222222222222"
const NFT: Address = "0x3333333333333333333333333333333333333333"
const ZERO_ADDR = zeroAddress
const ZERO_HASH = zeroHash

const erc721Item = (tokenId = 1n): OfferItem => ({
  itemType: ItemType.ERC721,
  token: NFT,
  identifierOrCriteria: tokenId,
  startAmount: 1n,
  endAmount: 1n,
})

const erc1155Item = (tokenId = 1n, amount = 5n): OfferItem => ({
  itemType: ItemType.ERC1155,
  token: NFT,
  identifierOrCriteria: tokenId,
  startAmount: amount,
  endAmount: amount,
})

const makeOrder = ({
  offer = [] as OfferItem[],
  consideration = [] as ConsiderationItem[],
}): Order => ({
  parameters: {
    offerer: OFFERER,
    zone: ZERO_ADDR,
    orderType: OrderType.FULL_OPEN,
    startTime: 0n,
    endTime: 99999999999n,
    zoneHash: ZERO_HASH,
    salt: 0n,
    offer,
    consideration,
    totalOriginalConsiderationItems: BigInt(consideration.length),
    conduitKey: ZERO_HASH,
  } satisfies OrderParameters,
  signature: "0x",
})

const makeMeta = (order: Order): FulfillOrdersMetadata[number] => ({
  order,
  // Not read by generateFulfillOrdersFulfillments.
  orderHash: ZERO_HASH,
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
  offererOperator: ZERO_ADDR,
})

describe("generateFulfillOrdersFulfillments", () => {
  describe("ERC721 cross-order aggregation", () => {
    it("keeps offer ERC721s from different orders in separate fulfillment groups", () => {
      // Two orders from the same offerer for the same ERC721 token/id, both at
      // offer[0]. When these collapse into one group Seaport aggregates them
      // into a single transfer with amount = 2 and reverts with
      // InvalidERC721TransferAmount.
      const metadata: FulfillOrdersMetadata = [
        makeMeta(makeOrder({ offer: [erc721Item()] })),
        makeMeta(makeOrder({ offer: [erc721Item()] })),
      ]

      const { offerFulfillments } = generateFulfillOrdersFulfillments(metadata)

      expect(offerFulfillments).to.deep.equal([
        [{ orderIndex: 0n, itemIndex: 0n }],
        [{ orderIndex: 1n, itemIndex: 0n }],
      ])
    })

    it("keeps consideration ERC721s from different orders in separate fulfillment groups", () => {
      const item: ConsiderationItem = { ...erc721Item(), recipient: RECIPIENT }
      const metadata: FulfillOrdersMetadata = [
        makeMeta(makeOrder({ consideration: [item] })),
        makeMeta(makeOrder({ consideration: [item] })),
      ]

      const { considerationFulfillments } =
        generateFulfillOrdersFulfillments(metadata)

      expect(considerationFulfillments).to.deep.equal([
        [{ orderIndex: 0n, itemIndex: 0n }],
        [{ orderIndex: 1n, itemIndex: 0n }],
      ])
    })

    it("keeps ERC721s within a single order in separate fulfillment groups", () => {
      const metadata: FulfillOrdersMetadata = [
        makeMeta(makeOrder({ offer: [erc721Item(1n), erc721Item(1n)] })),
      ]

      const { offerFulfillments } = generateFulfillOrdersFulfillments(metadata)

      expect(offerFulfillments).to.deep.equal([
        [{ orderIndex: 0n, itemIndex: 0n }],
        [{ orderIndex: 0n, itemIndex: 1n }],
      ])
    })
  })

  describe("fungible aggregation is preserved", () => {
    it("still aggregates offer ERC1155s from different orders with the same token/id", () => {
      const metadata: FulfillOrdersMetadata = [
        makeMeta(makeOrder({ offer: [erc1155Item()] })),
        makeMeta(makeOrder({ offer: [erc1155Item()] })),
      ]

      const { offerFulfillments } = generateFulfillOrdersFulfillments(metadata)

      // ERC1155s are fungible per id, so a single transfer of amount 10 is valid.
      expect(offerFulfillments).to.deep.equal([
        [
          { orderIndex: 0n, itemIndex: 0n },
          { orderIndex: 1n, itemIndex: 0n },
        ],
      ])
    })

    it("still aggregates consideration ERC20s from different orders to the same recipient", () => {
      const item: ConsiderationItem = {
        itemType: ItemType.ERC20,
        token: NFT,
        identifierOrCriteria: 0n,
        startAmount: 100n,
        endAmount: 100n,
        recipient: RECIPIENT,
      }
      const metadata: FulfillOrdersMetadata = [
        makeMeta(makeOrder({ consideration: [item] })),
        makeMeta(makeOrder({ consideration: [item] })),
      ]

      const { considerationFulfillments } =
        generateFulfillOrdersFulfillments(metadata)

      expect(considerationFulfillments).to.deep.equal([
        [
          { orderIndex: 0n, itemIndex: 0n },
          { orderIndex: 1n, itemIndex: 0n },
        ],
      ])
    })

    // Addresses with hex letters, so the checksummed and lowercased forms differ.
    const MIXED_CASE_TOKEN = getAddress(
      "0xabcdef0123456789abcdef0123456789abcdef01",
    )
    const MIXED_CASE_PARTY = getAddress(
      "0xfedcba9876543210fedcba9876543210fedcba98",
    )
    const MIXED_CASE_OPERATOR = getAddress(
      "0xa1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
    )

    it("aggregates consideration ERC20s whose token or recipient differ only in casing", () => {
      const item = (
        casing: (address: Address) => Address,
      ): ConsiderationItem => ({
        itemType: ItemType.ERC20,
        token: casing(MIXED_CASE_TOKEN),
        identifierOrCriteria: 0n,
        startAmount: 100n,
        endAmount: 100n,
        recipient: casing(MIXED_CASE_PARTY),
      })
      const metadata: FulfillOrdersMetadata = [
        makeMeta(makeOrder({ consideration: [item(address => address)] })),
        makeMeta(
          makeOrder({
            consideration: [item(address => address.toLowerCase() as Address)],
          }),
        ),
      ]

      const { considerationFulfillments } =
        generateFulfillOrdersFulfillments(metadata)

      expect(considerationFulfillments).to.deep.equal([
        [
          { orderIndex: 0n, itemIndex: 0n },
          { orderIndex: 1n, itemIndex: 0n },
        ],
      ])
    })

    it("aggregates offer ERC20s whose token, offerer or operator differ only in casing", () => {
      const meta = (casing: (address: Address) => Address) => {
        const order = makeOrder({
          offer: [
            {
              itemType: ItemType.ERC20,
              token: casing(MIXED_CASE_TOKEN),
              identifierOrCriteria: 0n,
              startAmount: 100n,
              endAmount: 100n,
            },
          ],
        })
        return {
          ...makeMeta({
            ...order,
            parameters: {
              ...order.parameters,
              offerer: casing(MIXED_CASE_PARTY),
            },
          }),
          offererOperator: casing(MIXED_CASE_OPERATOR),
        }
      }
      const metadata: FulfillOrdersMetadata = [
        meta(address => address),
        meta(address => address.toLowerCase() as Address),
      ]

      const { offerFulfillments } = generateFulfillOrdersFulfillments(metadata)

      expect(offerFulfillments).to.deep.equal([
        [
          { orderIndex: 0n, itemIndex: 0n },
          { orderIndex: 1n, itemIndex: 0n },
        ],
      ])
    })
  })
})

describe("offerItemsLandWithFulfiller", () => {
  const FULFILLER: Address = "0x5555555555555555555555555555555555555555"
  const OTHER: Address = "0x6666666666666666666666666666666666666666"

  it("returns true when recipientAddress is the zero address", () => {
    expect(offerItemsLandWithFulfiller(ZERO_ADDR, FULFILLER)).to.be.true
  })

  it("returns true when recipientAddress is empty string", () => {
    expect(offerItemsLandWithFulfiller("" as Address, FULFILLER)).to.be.true
  })

  it("returns true when recipientAddress matches fulfillerAddress regardless of casing", () => {
    expect(
      offerItemsLandWithFulfiller(
        getAddress(FULFILLER),
        FULFILLER.toLowerCase() as Address,
      ),
    ).to.be.true
    expect(
      offerItemsLandWithFulfiller(
        FULFILLER.toLowerCase() as Address,
        getAddress(FULFILLER),
      ),
    ).to.be.true
  })

  it("returns false when recipientAddress is a different party", () => {
    expect(offerItemsLandWithFulfiller(OTHER, FULFILLER)).to.be.false
  })
})

describe("hasExtraData", () => {
  it("returns false when no extraData is given", () => {
    expect(hasExtraData(undefined)).to.be.false
    expect(hasExtraData("" as Hex)).to.be.false
    expect(hasExtraData("0x")).to.be.false
  })

  it("returns true for any non-empty extraData, including a zero byte", () => {
    expect(hasExtraData("0x00")).to.be.true
    expect(hasExtraData("0x1234abcd")).to.be.true
  })
})

describe("shouldUseBasicFulfill", () => {
  const ERC20_TOKEN: Address = "0x4444444444444444444444444444444444444444"

  const nativeItem = (amount = 1000n): ConsiderationItem => ({
    itemType: ItemType.NATIVE,
    token: ZERO_ADDR,
    identifierOrCriteria: 0n,
    startAmount: amount,
    endAmount: amount,
    recipient: OFFERER,
  })

  const erc20Item = (amount = 10n): ConsiderationItem => ({
    itemType: ItemType.ERC20,
    token: ERC20_TOKEN,
    identifierOrCriteria: 0n,
    startAmount: amount,
    endAmount: amount,
    recipient: RECIPIENT,
  })

  const listing = makeOrder({
    offer: [erc721Item()],
    consideration: [nativeItem()],
  })

  it("uses basic fulfill for a plain native listing", () => {
    expect(shouldUseBasicFulfill(listing.parameters, 0n)).to.equal(true)
  })

  it("uses basic fulfill when an ERC20 bid starts with the NFT", () => {
    const bid = makeOrder({
      offer: [erc20Item(100n)],
      consideration: [
        { ...erc721Item(), recipient: OFFERER },
        { ...erc20Item(10n), recipient: OFFERER },
      ],
    })
    expect(shouldUseBasicFulfill(bid.parameters, 0n)).to.equal(true)
  })

  it("falls back to standard fulfill when an ERC20 bid starts with an ERC20 consideration item", () => {
    const bid = makeOrder({
      offer: [erc20Item(100n)],
      consideration: [
        { ...erc20Item(10n), recipient: OFFERER },
        { ...erc721Item(), recipient: OFFERER },
      ],
    })
    expect(shouldUseBasicFulfill(bid.parameters, 0n)).to.equal(false)
  })

  it("falls back to standard fulfill when the order has no offer items", () => {
    const paymentRequest = makeOrder({
      offer: [],
      consideration: [nativeItem()],
    })
    expect(shouldUseBasicFulfill(paymentRequest.parameters, 0n)).to.equal(false)
  })

  it("keeps a contract order off the basic path, whose basicOrderType only fits types 0 to 3", () => {
    expect(
      shouldUseBasicFulfill(
        { ...listing.parameters, orderType: OrderType.CONTRACT },
        0n,
      ),
    ).to.equal(false)
  })

  it("still uses basic fulfill when a tip shares the order's currency", () => {
    expect(
      shouldUseBasicFulfill(listing.parameters, 0n, [nativeItem(5n)]),
    ).to.equal(true)
  })

  it("falls back to standard fulfill when a tip uses a different currency", () => {
    // fulfillBasicOrder passes tips through additionalRecipients, which Seaport
    // pays out in considerationToken. An ERC20 tip on a native order would be
    // paid as native currency, so the basic route must be rejected here.
    expect(
      shouldUseBasicFulfill(listing.parameters, 0n, [erc20Item()]),
    ).to.equal(false)
  })
})

const orderStatus = (overrides: Partial<OrderStatus> = {}): OrderStatus => ({
  isValidated: false,
  isCancelled: false,
  totalFilled: 0n,
  totalSize: 0n,
  ...overrides,
})

// validateAndSanitizeFromOrderStatus gates a single-order fulfill on the order's
// onchain status: it throws on a filled or cancelled order (so the fulfill fails
// loudly rather than reverting deep in Seaport) and, for an already-validated
// order, wipes the signature to save the gas of re-supplying it.
describe("validateAndSanitizeFromOrderStatus", () => {
  const signedOrder = (): Order => ({
    ...makeOrder({ offer: [erc721Item()] }),
    signature: "0xdeadbeef",
  })

  it("returns the order untouched when it is open, unfilled, and unvalidated", () => {
    const order = signedOrder()
    const result = validateAndSanitizeFromOrderStatus(order, orderStatus())
    // The else branch returns the same reference, signature intact.
    expect(result).to.equal(order)
    expect(result.signature).to.equal("0xdeadbeef")
  })

  it("wipes the signature of an already-validated order", () => {
    const order = signedOrder()
    const result = validateAndSanitizeFromOrderStatus(
      order,
      orderStatus({ isValidated: true }),
    )
    expect(result.signature).to.equal("0x")
    // A fresh object, so the caller's order is left untouched.
    expect(result).to.not.equal(order)
    expect(order.signature).to.equal("0xdeadbeef")
    expect(result.parameters).to.deep.equal(order.parameters)
  })

  it("throws when the order is already fully filled", () => {
    expect(() =>
      validateAndSanitizeFromOrderStatus(
        signedOrder(),
        orderStatus({ totalFilled: 4n, totalSize: 4n }),
      ),
    ).to.throw("already filled")
  })

  it("does not treat a partial fill as fully filled", () => {
    const order = signedOrder()
    const result = validateAndSanitizeFromOrderStatus(
      order,
      orderStatus({ totalFilled: 2n, totalSize: 4n }),
    )
    expect(result).to.equal(order)
  })

  it("throws when the order is cancelled", () => {
    expect(() =>
      validateAndSanitizeFromOrderStatus(
        signedOrder(),
        orderStatus({ isCancelled: true }),
      ),
    ).to.throw("cancelled")
  })

  it("reports the filled order first when it is both filled and cancelled", () => {
    // The filled check runs before the cancelled check.
    expect(() =>
      validateAndSanitizeFromOrderStatus(
        signedOrder(),
        orderStatus({ isCancelled: true, totalFilled: 4n, totalSize: 4n }),
      ),
    ).to.throw("already filled")
  })
})

// isOrderFulfillable mirrors the two rejections above without throwing, so a
// batch fulfill can drop the stale orders and settle the rest instead of taking
// the whole call down.
describe("isOrderFulfillable", () => {
  it("is true for an open, unfilled order", () => {
    expect(isOrderFulfillable(orderStatus())).to.equal(true)
  })

  it("is true for a partially filled order", () => {
    expect(
      isOrderFulfillable(orderStatus({ totalFilled: 2n, totalSize: 4n })),
    ).to.equal(true)
  })

  it("is false for a fully filled order", () => {
    expect(
      isOrderFulfillable(orderStatus({ totalFilled: 4n, totalSize: 4n })),
    ).to.equal(false)
  })

  it("is false for a cancelled order", () => {
    expect(isOrderFulfillable(orderStatus({ isCancelled: true }))).to.equal(
      false,
    )
  })

  it("treats a zero totalSize as fulfillable rather than dividing by zero", () => {
    // Seaport reports totalSize 0 for an order that has never been filled.
    expect(
      isOrderFulfillable(orderStatus({ totalFilled: 0n, totalSize: 0n })),
    ).to.equal(true)
  })
})

// Seaport accepts an order while startTime <= block.timestamp < endTime, so an
// order is expired from the second its endTime is reached.
describe("hasOrderExpired", () => {
  const orderEndingAt = (endTime: bigint): Order => {
    const order = makeOrder({ offer: [erc721Item()] })
    return { ...order, parameters: { ...order.parameters, endTime } }
  }

  it("is false before the endTime", () => {
    expect(hasOrderExpired(orderEndingAt(1000n), 999n)).to.equal(false)
  })

  it("is true at the endTime itself", () => {
    expect(hasOrderExpired(orderEndingAt(1000n), 1000n)).to.equal(true)
  })

  it("is true after the endTime", () => {
    expect(hasOrderExpired(orderEndingAt(1000n), 1001n)).to.equal(true)
  })

  it("is false for an order that has not started yet", () => {
    const order = orderEndingAt(2000n)
    order.parameters.startTime = 1500n
    expect(hasOrderExpired(order, 1000n)).to.equal(false)
  })
})
