import { expect } from "chai"
import { hexToBigInt, numberToHex } from "viem"
import { ItemType, OrderType } from "../../src/constants"
import type {
  ConsiderationItem,
  Fee,
  Order,
  OrderComponents,
  OrderParameters,
} from "../../src/types"
import { getMaximumSizeForOrder } from "../../src/utils/item"
import { MerkleTree } from "../../src/utils/merkletree"
import {
  deductFees,
  feeToConsiderationItem,
  freezeOrderComponents,
  generateRandomSalt,
  mapInputItemToOfferItem,
  mapTipAmountsFromUnitsToFill,
} from "../../src/utils/order"
import { getTagFromDomain } from "../../src/utils/usecase"

// deductFees subtracts the summed fee basisPoints from every currency item and
// is the point where an out-of-range fee first turns an order malformed: a total
// above 100% (10000 bp) makes the deduction larger than the item amount, leaving
// a negative consideration amount that later fails opaquely at ABI-encode time.
describe("deductFees fee-basisPoints bound", () => {
  const currencyItem = (amount: bigint): ConsiderationItem => ({
    itemType: ItemType.ERC20,
    token: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
    identifierOrCriteria: 0n,
    startAmount: amount,
    endAmount: amount,
    recipient: "0x0000000000000000000000000000000000000000",
  })

  it("deducts a normal fee without altering the item below zero", () => {
    const [item] = deductFees(
      [currencyItem(100n)],
      [
        {
          recipient: "0x0000000000000000000000000000000000000001",
          basisPoints: 250,
        },
      ],
    )
    expect(item.startAmount).to.eq(98n)
    expect(item.endAmount).to.eq(98n)
  })

  it("allows a total of exactly 100% (item amount becomes zero, not negative)", () => {
    const [item] = deductFees(
      [currencyItem(100n)],
      [
        {
          recipient: "0x0000000000000000000000000000000000000001",
          basisPoints: 10000,
        },
      ],
    )
    expect(item.startAmount).to.eq(0n)
    expect(item.endAmount).to.eq(0n)
  })

  it("throws a clear error when total fee basisPoints exceed 100%", () => {
    expect(() =>
      deductFees(
        [currencyItem(100n)],
        [
          {
            recipient: "0x0000000000000000000000000000000000000001",
            basisPoints: 7500,
          },
          {
            recipient: "0x0000000000000000000000000000000000000002",
            basisPoints: 7500,
          },
        ],
      ),
    ).to.throw("Total fee basisPoints (15000) cannot exceed 10000 (100%)")
  })

  it("throws for a single fee above 100% rather than emitting a negative amount", () => {
    expect(() =>
      deductFees(
        [currencyItem(100n)],
        [
          {
            recipient: "0x0000000000000000000000000000000000000001",
            basisPoints: 10001,
          },
        ],
      ),
    ).to.throw(
      "Fee basisPoints (10001) must be a safe integer between 0 and 10000 (100%).",
    )
  })

  it("rejects negative fee basisPoints", () => {
    expect(() =>
      deductFees(
        [currencyItem(100n)],
        [
          {
            recipient: "0x0000000000000000000000000000000000000001",
            basisPoints: -1,
          },
        ],
      ),
    ).to.throw(
      "Fee basisPoints (-1) must be a safe integer between 0 and 10000 (100%).",
    )
  })

  it("rejects fractional fee basisPoints", () => {
    expect(() =>
      deductFees(
        [currencyItem(100n)],
        [
          {
            recipient: "0x0000000000000000000000000000000000000001",
            basisPoints: 0.5,
          },
        ],
      ),
    ).to.throw(
      "Fee basisPoints (0.5) must be a safe integer between 0 and 10000 (100%).",
    )
  })
})

// createOrder builds a listing's consideration as deductFees over the price
// items followed by one feeToConsiderationItem per fee, each fee taken on the
// total price. The two must agree, or the order pays out more or less than the
// price the offerer asked for.
describe("deductFees agrees with the fee items createOrder adds", () => {
  const token = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"
  const priceItem = (start: bigint, end = start): ConsiderationItem => ({
    itemType: ItemType.ERC20,
    token,
    identifierOrCriteria: 0n,
    startAmount: start,
    endAmount: end,
    recipient: "0x0000000000000000000000000000000000000000",
  })
  const fee = (basisPoints: number, n = 1): Fee => ({
    recipient: `0x${n.toString(16).padStart(40, "0")}`,
    basisPoints,
  })
  const sum = (amounts: bigint[]) => amounts.reduce((a, b) => a + b, 0n)

  // The consideration createOrder builds, as Seaport._formatOrder does.
  const buildConsideration = (prices: ConsiderationItem[], fees: Fee[]) => [
    ...deductFees(prices, fees),
    ...fees.map(f =>
      feeToConsiderationItem({
        fee: f,
        token,
        baseAmount: sum(prices.map(item => item.startAmount)),
        baseEndAmount: sum(prices.map(item => item.endAmount)),
      }),
    ),
  ]

  const expectPaysExactly = (
    prices: ConsiderationItem[],
    fees: Fee[],
  ): ConsiderationItem[] => {
    const consideration = buildConsideration(prices, fees)
    for (const item of consideration) {
      expect(item.startAmount >= 0n && item.endAmount >= 0n).to.eq(
        true,
        `negative amount in ${JSON.stringify(consideration, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`,
      )
    }
    expect(sum(consideration.map(item => item.startAmount))).to.eq(
      sum(prices.map(item => item.startAmount)),
      "start amounts paid out",
    )
    expect(sum(consideration.map(item => item.endAmount))).to.eq(
      sum(prices.map(item => item.endAmount)),
      "end amounts paid out",
    )
    return consideration
  }

  it("pays out the price when two fees each floor to zero", () => {
    // 0.5% of 100 floors to 0 twice, but 1% of 100 is 1.
    const [seller] = expectPaysExactly(
      [priceItem(100n)],
      [fee(50, 1), fee(50, 2)],
    )
    expect(seller.startAmount).to.eq(100n)
  })

  it("pays out the price at both ends of an ascending or descending price", () => {
    expectPaysExactly([priceItem(100n, 300n)], [fee(50, 1), fee(50, 2)])
    expectPaysExactly([priceItem(300n, 100n)], [fee(50, 1), fee(50, 2)])
  })

  it("pays out the price when the price is split across several items", () => {
    // 0.5% of each 150 floors to 0, but the fee item on the 300 total is 1.
    const [first, second] = expectPaysExactly(
      [priceItem(150n), priceItem(150n)],
      [fee(50)],
    )
    expect(first.startAmount + second.startAmount).to.eq(299n)
  })

  it("takes nothing from a price item that starts at zero", () => {
    // The 1 unit the 0.5% fee on 300 needs must come from an item that has
    // something to give, not from the one at 0.
    const [rising, first, second] = expectPaysExactly(
      [priceItem(0n, 100n), priceItem(150n), priceItem(150n)],
      [fee(50)],
    )
    expect(rising.startAmount).to.eq(0n)
    expect(first.startAmount + second.startAmount).to.eq(299n)
  })

  it("pays out the price across generated prices and fees", () => {
    // A fixed linear congruential sequence keeps the cases reproducible.
    let state = 12345n
    const next = (bound: bigint) => {
      state = (state * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n
      return state % bound
    }
    for (let run = 0; run < 500; run++) {
      const prices = Array.from({ length: Number(next(3n)) + 1 }, () =>
        priceItem(next(1000n) + 1n, next(1000n) + 1n),
      )
      let remaining = 10000n
      const fees = Array.from({ length: Number(next(4n)) + 1 }, (_, n) => {
        const basisPoints = next(remaining + 1n)
        remaining -= basisPoints
        return fee(Number(basisPoints), n + 1)
      })
      expectPaysExactly(prices, fees)
    }
  })

  it("leaves amounts that divide evenly as they were", () => {
    const [seller, marketplace, royalty] = expectPaysExactly(
      [priceItem(10n ** 18n)],
      [fee(250, 1), fee(100, 2)],
    )
    expect(seller.startAmount).to.eq(965n * 10n ** 15n)
    expect(marketplace.startAmount).to.eq(25n * 10n ** 15n)
    expect(royalty.startAmount).to.eq(10n ** 16n)
  })
})

// freezeOrderComponents is what stops a caller from reading orderComponents off
// a create action, mutating it, and having the SDK sign different terms than
// what was exposed -- see the JSDoc on freezeOrderComponents for the full
// rationale. It's only otherwise exercised indirectly through the
// anvil-backed execute-approvals.spec.ts, so it's worth covering as a
// fast, isolated unit here.
describe("freezeOrderComponents", () => {
  const orderComponents = (): OrderComponents => ({
    offerer: "0x0000000000000000000000000000000000000001",
    zone: "0x0000000000000000000000000000000000000000",
    offer: [
      {
        itemType: ItemType.ERC721,
        token: "0x0000000000000000000000000000000000000002",
        identifierOrCriteria: 1n,
        startAmount: 1n,
        endAmount: 1n,
      },
    ],
    consideration: [
      {
        itemType: ItemType.NATIVE,
        token: "0x0000000000000000000000000000000000000000",
        identifierOrCriteria: 0n,
        startAmount: 100n,
        endAmount: 100n,
        recipient: "0x0000000000000000000000000000000000000003",
      },
    ],
    orderType: OrderType.FULL_OPEN,
    startTime: 0n,
    endTime: 999999n,
    zoneHash: `0x${"00".repeat(32)}`,
    salt: 1n,
    totalOriginalConsiderationItems: 1n,
    conduitKey: `0x${"00".repeat(32)}`,
    counter: 0n,
  })

  it("returns the same object reference rather than a clone", () => {
    const input = orderComponents()
    expect(freezeOrderComponents(input)).to.equal(input)
  })

  it("freezes the top-level order components", () => {
    const frozen = freezeOrderComponents(orderComponents())
    expect(Object.isFrozen(frozen)).to.be.true
    expect(() => {
      frozen.salt = 2n
    }).to.throw(TypeError)
  })

  it("deep-freezes offer items, not just the offer array", () => {
    const frozen = freezeOrderComponents(orderComponents())
    expect(Object.isFrozen(frozen.offer)).to.be.true
    expect(Object.isFrozen(frozen.offer[0])).to.be.true
    expect(() => {
      frozen.offer[0].startAmount = 999n
    }).to.throw(TypeError)
  })

  it("deep-freezes consideration items, not just the consideration array", () => {
    const frozen = freezeOrderComponents(orderComponents())
    expect(Object.isFrozen(frozen.consideration)).to.be.true
    expect(Object.isFrozen(frozen.consideration[0])).to.be.true
    expect(() => {
      frozen.consideration[0].recipient =
        "0x000000000000000000000000000000000000ff"
    }).to.throw(TypeError)
    expect(() => {
      frozen.offer.push(frozen.offer[0])
    }).to.throw(TypeError)
  })

  it("does not throw when a nested item is already frozen", () => {
    const input = orderComponents()
    Object.freeze(input.offer[0])
    expect(() => freezeOrderComponents(input)).to.not.throw()
    expect(Object.isFrozen(input)).to.be.true
  })
})

// A domain-tagged salt carries the first four bytes of keccak256(domain) so the
// order can be attributed back to the domain it came from. That only works if
// the salt keeps its full 32-byte width: dropping a leading zero byte shifts
// every following byte left, and the tag can no longer be read off the salt.
describe("generateRandomSalt domain tag", () => {
  const tagOf = (domain: string) => getTagFromDomain(domain)

  // keccak256 of each of these starts with a 0x00 byte
  const zeroLeadingDomains = ["d362", "d562", "d935"]

  it("keeps the tag readable for a domain hashing to a leading zero byte", () => {
    for (const domain of zeroLeadingDomains) {
      const tag = tagOf(domain)
      expect(tag.slice(2, 4), `${domain} should lead with a zero byte`).to.eq(
        "00",
      )

      const salt = numberToHex(generateRandomSalt(domain), { size: 32 })
      expect(salt.slice(0, 10), `tag for ${domain}`).to.eq(tag)
    }
  })

  it("lays out a salt as tag, twenty zero bytes, then eight random bytes", () => {
    for (const domain of [...zeroLeadingDomains, "opensea.io", "gem.xyz"]) {
      const salt = generateRandomSalt(domain)
      // Fits in a uint256, with the tag in the top four bytes.
      expect(salt < 2n ** 256n).to.be.true
      expect(BigInt(salt >> 224n)).to.eq(BigInt(tagOf(domain)))
      // The twenty bytes between the tag and the random tail are zero.
      expect((salt >> 64n) & ((1n << 160n) - 1n)).to.eq(0n)
    }
  })

  it("still tags an ordinary domain and pads when no domain is given", () => {
    expect(
      numberToHex(generateRandomSalt("opensea.io"), { size: 32 }).slice(0, 10),
    ).to.eq(tagOf("opensea.io"))
    expect(numberToHex(generateRandomSalt(), { size: 32 })).to.match(
      /^0x0{48}[0-9a-f]{16}$/,
    )
  })
})

// seaport-js is consumed from browsers as well as Node, and bundlers do not
// polyfill the `Buffer` global by default. `generateRandomSalt` is on the hot
// path -- opensea-sdk calls the no-domain branch when it builds a private
// listing counter order -- so pin that neither branch reaches for a Node global.
// Nothing else in the suite can catch this, because Node always defines Buffer.
describe("generateRandomSalt without Node globals", () => {
  it("builds a salt in an environment with no Buffer", () => {
    const originalBuffer = globalThis.Buffer
    // @ts-expect-error deleting a Node global to stand in for a browser bundle
    delete globalThis.Buffer
    try {
      expect(numberToHex(generateRandomSalt(), { size: 32 })).to.match(
        /^0x0{48}[0-9a-f]{16}$/,
      )
      expect(
        numberToHex(generateRandomSalt("opensea.io"), { size: 32 }).slice(
          0,
          10,
        ),
      ).to.eq(getTagFromDomain("opensea.io"))
    } finally {
      globalThis.Buffer = originalBuffer
    }
  })
})

// mapInputItemToOfferItem is the single normalizer every createOrder input item
// passes through on its way to a Seaport OfferItem: it fans a CreateInputItem
// (basic ERC721/ERC1155, criteria items, and bare currency items) out into the
// fully-populated { itemType, token, identifierOrCriteria, startAmount, endAmount }
// shape the protocol signs over, applying the amount defaults each variant
// relies on. It is only otherwise exercised indirectly through the
// anvil-backed create-order specs, so pin its branch-by-branch
// behavior here as fast, isolated units.
describe("mapInputItemToOfferItem", () => {
  const token = "0x0000000000000000000000000000000000000005"
  const ZERO = "0x0000000000000000000000000000000000000000"

  it("maps a basic ERC721 item, defaulting both amounts to 1", () => {
    expect(
      mapInputItemToOfferItem({
        itemType: ItemType.ERC721,
        token,
        identifier: 42n,
      }),
    ).to.deep.equal({
      itemType: ItemType.ERC721,
      token,
      identifierOrCriteria: 42n,
      startAmount: 1n,
      endAmount: 1n,
    })
  })

  it("maps a basic ERC1155 item, defaulting endAmount to the start amount", () => {
    expect(
      mapInputItemToOfferItem({
        itemType: ItemType.ERC1155,
        token,
        identifier: 7n,
        amount: 5n,
      }),
    ).to.deep.equal({
      itemType: ItemType.ERC1155,
      token,
      identifierOrCriteria: 7n,
      startAmount: 5n,
      endAmount: 5n,
    })
  })

  it("preserves distinct start and end amounts for an ascending ERC1155 item", () => {
    const offerItem = mapInputItemToOfferItem({
      itemType: ItemType.ERC1155,
      token,
      identifier: 7n,
      amount: 5n,
      endAmount: 10n,
    })
    expect(offerItem.startAmount).to.eq(5n)
    expect(offerItem.endAmount).to.eq(10n)
  })

  it("maps an ERC721 criteria item given an explicit merkle root", () => {
    expect(
      mapInputItemToOfferItem({
        itemType: ItemType.ERC721,
        token,
        criteria: numberToHex(123n, { size: 32 }),
      }),
    ).to.deep.equal({
      itemType: ItemType.ERC721_WITH_CRITERIA,
      token,
      identifierOrCriteria: 123n,
      startAmount: 1n,
      endAmount: 1n,
    })
  })

  it("maps an ERC1155 criteria item, keeping its amount", () => {
    expect(
      mapInputItemToOfferItem({
        itemType: ItemType.ERC1155,
        token,
        amount: 2n,
        criteria: numberToHex(456n, { size: 32 }),
      }),
    ).to.deep.equal({
      itemType: ItemType.ERC1155_WITH_CRITERIA,
      token,
      identifierOrCriteria: 456n,
      startAmount: 2n,
      endAmount: 2n,
    })
  })

  it("derives the merkle root from identifiers for a criteria item", () => {
    const identifiers = [1n, 2n, 3n]
    const offerItem = mapInputItemToOfferItem({
      itemType: ItemType.ERC721,
      token,
      identifiers,
    })
    expect(offerItem.itemType).to.eq(ItemType.ERC721_WITH_CRITERIA)
    expect(offerItem.identifierOrCriteria).to.eq(
      hexToBigInt(new MerkleTree(identifiers).getRoot()),
    )
  })

  it("maps a currency item with a token to ERC20", () => {
    expect(mapInputItemToOfferItem({ token, amount: 1000n })).to.deep.equal({
      itemType: ItemType.ERC20,
      token,
      identifierOrCriteria: 0n,
      startAmount: 1000n,
      endAmount: 1000n,
    })
  })

  it("maps a currency item without a token to native", () => {
    expect(mapInputItemToOfferItem({ amount: 1000n })).to.deep.equal({
      itemType: ItemType.NATIVE,
      token: ZERO,
      identifierOrCriteria: 0n,
      startAmount: 1000n,
      endAmount: 1000n,
    })
  })

  it("treats the zero-address token as native, not ERC20", () => {
    expect(
      mapInputItemToOfferItem({ token: ZERO, amount: 1000n }).itemType,
    ).to.eq(ItemType.NATIVE)
  })

  it("preserves a descending currency end amount", () => {
    const offerItem = mapInputItemToOfferItem({
      token,
      amount: 1000n,
      endAmount: 900n,
    })
    expect(offerItem.startAmount).to.eq(1000n)
    expect(offerItem.endAmount).to.eq(900n)
  })
})

// fulfillStandardOrder resolves a raw totalSize of 0 (an order that hasn't
// been partially filled yet) to the order's own maximum size via
// getMaximumSizeForOrder before scaling tips with mapTipAmountsFromUnitsToFill.
// scaleOrderStatusToMaxUnits already rewrites totalSize away from 0 at both
// of fulfillStandardOrder's call sites, so this resolution isn't reachable
// through the public API today - see ProjectOpenSea/seaport-js#971 and #972.
// This pins both halves of that hardening: mapTipAmountsFromUnitsToFill
// dividing by a raw totalSize of 0 (what the resolution exists to avoid),
// and the resolved order-maximum value producing the correct scaled tip.
describe("mapTipAmountsFromUnitsToFill zero-totalSize resolution", () => {
  const token = "0x0000000000000000000000000000000000000005"

  const tip = (amount: bigint): ConsiderationItem => ({
    itemType: ItemType.ERC20,
    token,
    identifierOrCriteria: 0n,
    startAmount: amount,
    endAmount: amount,
    recipient: "0x0000000000000000000000000000000000000001",
  })

  const orderWithMaximumSize = (maxSize: bigint): Order => {
    const parameters: OrderParameters = {
      offerer: "0x0000000000000000000000000000000000000002",
      zone: "0x0000000000000000000000000000000000000000",
      orderType: OrderType.FULL_OPEN,
      startTime: 0n,
      endTime: 0n,
      zoneHash:
        "0x0000000000000000000000000000000000000000000000000000000000000",
      salt: 0n,
      offer: [
        {
          itemType: ItemType.ERC1155,
          token,
          identifierOrCriteria: 1n,
          startAmount: maxSize,
          endAmount: maxSize,
        },
      ],
      consideration: [],
      totalOriginalConsiderationItems: 0n,
      conduitKey:
        "0x0000000000000000000000000000000000000000000000000000000000000",
    }
    return { parameters, signature: "0x" }
  }

  it("throws given a raw totalSize of 0, which is why fulfillStandardOrder resolves it first", () => {
    expect(() => mapTipAmountsFromUnitsToFill([tip(100n)], 1n, 0n)).to.throw(
      RangeError,
    )
  })

  it("scales the tip by the order's maximum size once totalSize is resolved away from 0", () => {
    const order = orderWithMaximumSize(50n)
    const resolvedTotalSize = getMaximumSizeForOrder(order)
    expect(resolvedTotalSize).to.eq(50n)

    const [adjustedTip] = mapTipAmountsFromUnitsToFill(
      [tip(100n)],
      25n,
      resolvedTotalSize,
    )
    // unitsToFill (25) is half of the resolved totalSize (50), so the tip
    // should be scaled to half its original amount.
    expect(adjustedTip.startAmount).to.eq(50n)
    expect(adjustedTip.endAmount).to.eq(50n)
  })
})
