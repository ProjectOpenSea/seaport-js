import { expect } from "chai"
import { OrderType } from "../src/constants"
import type { Order } from "../src/types"
import {
  clampUnitsToRemaining,
  getAdvancedOrderNumeratorDenominator,
} from "../src/utils/fulfill"
import { getMaximumSizeForOrder } from "../src/utils/item"

// Builds a minimal Order shaped just enough for the amount-based helpers under
// test (getMaximumSizeForOrder / getAdvancedOrderNumeratorDenominator only read
// offer/consideration start & end amounts).
const orderWithAmounts = (
  offerAmounts: bigint[],
  considerationAmounts: bigint[],
): Order =>
  ({
    parameters: {
      offer: offerAmounts.map(amount => ({
        startAmount: amount,
        endAmount: amount,
      })),
      consideration: considerationAmounts.map(amount => ({
        startAmount: amount,
        endAmount: amount,
      })),
    },
    signature: "0x",
  }) as unknown as Order

describe("units-to-fill validation (getAdvancedOrderNumeratorDenominator)", () => {
  // An ERC721 (amount 1) listed for 10 ETH with a 2.5% fee: the amounts share
  // no common divisor, so maxUnits collapses to 1. This is the scenario from
  // https://github.com/ProjectOpenSea/seaport-js/issues/904
  const feedErc721 = orderWithAmounts(
    [1n],
    [9750000000000000000n, 250000000000000000n],
  )

  it("reports maxUnits of 1 for a fee'd ERC721 (non-partially-fillable)", () => {
    expect(getMaximumSizeForOrder(feedErc721)).to.eq(1n)
  })

  it("full fills a fee'd ERC721 as 1/1 regardless of maxUnits", () => {
    // No unitsToFill => full fill. This is why fulfillOrder(s) works today for
    // ERC721s with fees, despite maxUnits being 1.
    expect(getAdvancedOrderNumeratorDenominator(feedErc721)).to.deep.eq({
      numerator: 1n,
      denominator: 1n,
    })
    // Explicitly filling the single available unit is also a full fill.
    expect(getAdvancedOrderNumeratorDenominator(feedErc721, 1n)).to.deep.eq({
      numerator: 1n,
      denominator: 1n,
    })
  })

  it("computes an exact fraction for a valid partial fill", () => {
    // ERC1155 amount 6 with cleanly divisible amounts => maxUnits 6.
    const partiallyFillable = orderWithAmounts([6n], [12n, 6n])
    expect(getMaximumSizeForOrder(partiallyFillable)).to.eq(6n)
    expect(
      getAdvancedOrderNumeratorDenominator(partiallyFillable, 4n),
    ).to.deep.eq({ numerator: 2n, denominator: 3n })
  })

  it("throws a clear error when unitsToFill exceeds the order's divisibility", () => {
    // Requesting 2 units of an order that can only be filled as a whole would
    // previously produce numerator/denominator 2/1 (an over-fill) and revert
    // on-chain with an opaque NoSpecifiedOrdersAvailable error.
    expect(() => getAdvancedOrderNumeratorDenominator(feedErc721, 2n)).to.throw(
      "Cannot fill 2 units: this order is only divisible into 1 unit(s)",
    )
  })
})

// Seaport only accepts a fill short of the whole order on a PARTIAL order type;
// a FULL order type reverts it with PartialFillsNotEnabledForOrder, and a
// contract order with BadFraction.
describe("units-to-fill on orders that do not allow partial fills", () => {
  // 10 units of an ERC1155 for 10 ETH, so maxUnits is 10.
  const withOrderType = (orderType: OrderType): Order => {
    const order = orderWithAmounts([10n], [10000000000000000000n])
    return {
      ...order,
      parameters: { ...order.parameters, orderType },
    }
  }

  for (const orderType of [
    OrderType.FULL_OPEN,
    OrderType.FULL_RESTRICTED,
    OrderType.CONTRACT,
  ]) {
    it(`rejects part of a ${OrderType[orderType]} order`, () => {
      expect(() =>
        getAdvancedOrderNumeratorDenominator(withOrderType(orderType), 5n),
      ).to.throw(
        "Cannot fill 5 of 10 units: this order does not allow partial fills, so it can only be filled whole.",
      )
    })

    it(`still fills all units of a ${OrderType[orderType]} order as 1/1`, () => {
      expect(
        getAdvancedOrderNumeratorDenominator(withOrderType(orderType), 10n),
      ).to.deep.eq({ numerator: 1n, denominator: 1n })
      expect(
        getAdvancedOrderNumeratorDenominator(withOrderType(orderType)),
      ).to.deep.eq({ numerator: 1n, denominator: 1n })
    })
  }

  for (const orderType of [
    OrderType.PARTIAL_OPEN,
    OrderType.PARTIAL_RESTRICTED,
  ]) {
    it(`still splits a ${OrderType[orderType]} order`, () => {
      expect(
        getAdvancedOrderNumeratorDenominator(withOrderType(orderType), 5n),
      ).to.deep.eq({ numerator: 1n, denominator: 2n })
    })
  }
})

// Seaport caps a fill at whatever is left of a partially filled order, so the
// SDK has to size its amounts against the same number. Status here is already
// scaled to the order's max units by scaleOrderStatusToMaxUnits.
describe("clamping units to what remains", () => {
  it("leaves a request that fits inside the remainder alone", () => {
    expect(
      clampUnitsToRemaining(3n, { totalFilled: 6n, totalSize: 10n }),
    ).to.eq(3n)
  })

  it("caps a request that runs past the remainder", () => {
    expect(
      clampUnitsToRemaining(8n, { totalFilled: 6n, totalSize: 10n }),
    ).to.eq(4n)
  })

  it("caps to the remainder when the whole rest is requested", () => {
    expect(
      clampUnitsToRemaining(10n, { totalFilled: 6n, totalSize: 10n }),
    ).to.eq(4n)
  })

  it("leaves an untouched order alone so divisibility is still enforced", () => {
    // totalFilled 0 means nothing has been taken yet; an oversized request
    // there is a caller error and stays with
    // getAdvancedOrderNumeratorDenominator to reject.
    expect(
      clampUnitsToRemaining(99n, { totalFilled: 0n, totalSize: 10n }),
    ).to.eq(99n)
  })
})
