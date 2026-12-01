import { expect } from "chai"
import type { Address } from "viem"
import { ItemType } from "../../src/constants"
import type { Item } from "../../src/types"
import {
  getPresentItemAmount,
  getSummedTokenAndIdentifierAmounts,
} from "../../src/utils/item"

describe("getPresentItemAmount", () => {
  describe("zero-duration order (startTime === endTime)", () => {
    it("returns endAmount without throwing RangeError for ascending amounts", () => {
      const result = getPresentItemAmount({
        startAmount: 1000n,
        endAmount: 2000n,
        timeBasedItemParams: {
          startTime: 1000n,
          endTime: 1000n,
          currentBlockTimestamp: 1001n,
          ascendingAmountTimestampBuffer: 0,
          isConsiderationItem: false,
        },
      })
      expect(result).to.equal(2000n)
    })

    it("returns endAmount without throwing RangeError for descending amounts", () => {
      const result = getPresentItemAmount({
        startAmount: 2000n,
        endAmount: 1000n,
        timeBasedItemParams: {
          startTime: 1000n,
          endTime: 1000n,
          currentBlockTimestamp: 1001n,
          ascendingAmountTimestampBuffer: 0,
          isConsiderationItem: false,
        },
      })
      expect(result).to.equal(1000n)
    })

    it("returns endAmount for consideration items", () => {
      const result = getPresentItemAmount({
        startAmount: 1000n,
        endAmount: 3000n,
        timeBasedItemParams: {
          startTime: 500n,
          endTime: 500n,
          currentBlockTimestamp: 600n,
          ascendingAmountTimestampBuffer: 300,
          isConsiderationItem: true,
        },
      })
      expect(result).to.equal(3000n)
    })

    it("still returns startAmount when the order has not started yet", () => {
      // This case never threw: the not-yet-started branch returns before the
      // division. The zero-duration guard sits below that branch so this keeps
      // returning startAmount rather than endAmount.
      const result = getPresentItemAmount({
        startAmount: 1000n,
        endAmount: 2000n,
        timeBasedItemParams: {
          startTime: 2000n,
          endTime: 2000n,
          currentBlockTimestamp: 1000n,
          ascendingAmountTimestampBuffer: 0,
          isConsiderationItem: false,
        },
      })
      expect(result).to.equal(1000n)
    })
  })
})

describe("getSummedTokenAndIdentifierAmounts", () => {
  const erc20Item = (token: Address, amount: bigint): Item => ({
    itemType: ItemType.ERC20,
    token,
    identifierOrCriteria: 0n,
    startAmount: amount,
    endAmount: amount,
  })

  it("sums amounts for the same token regardless of address casing", () => {
    const checksummed = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
    const lowercased = checksummed.toLowerCase() as Address

    const result = getSummedTokenAndIdentifierAmounts({
      items: [erc20Item(checksummed, 100n), erc20Item(lowercased, 200n)],
      criterias: [],
    })

    expect(Object.keys(result)).to.deep.equal([lowercased])
    expect(result[lowercased]["0"]).to.equal(300n)
  })
})
