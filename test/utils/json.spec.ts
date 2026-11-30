import { expect } from "chai"
import { maxUint256, zeroAddress, zeroHash } from "viem"
import { ItemType, OrderType } from "../../src/constants"
import type { OrderWithCounter } from "../../src/types"
import { getOrderHash } from "../../src/utils/hash"
import {
  orderComponentsFromJson,
  orderComponentsToJson,
  orderFromJson,
  orderToJson,
} from "../../src/utils/json"

describe("orderToJson and orderFromJson", () => {
  const order: OrderWithCounter = {
    parameters: {
      offerer: "0x1111111111111111111111111111111111111111",
      zone: zeroAddress,
      offer: [
        {
          itemType: ItemType.ERC721,
          token: "0x3333333333333333333333333333333333333333",
          identifierOrCriteria: maxUint256,
          startAmount: 1n,
          endAmount: 1n,
        },
      ],
      consideration: [
        {
          itemType: ItemType.NATIVE,
          token: zeroAddress,
          identifierOrCriteria: 0n,
          startAmount: 10n ** 18n,
          endAmount: 10n ** 17n,
          recipient: "0x4444444444444444444444444444444444444444",
        },
      ],
      orderType: OrderType.PARTIAL_OPEN,
      startTime: 1n,
      endTime: maxUint256,
      zoneHash: zeroHash,
      salt: 2n ** 200n + 7n,
      totalOriginalConsiderationItems: 1n,
      conduitKey: zeroHash,
      counter: 3n,
    },
    signature: "0x1234",
  }

  it("produces a value JSON.stringify accepts", () => {
    expect(() => JSON.stringify(order)).to.throw(TypeError)
    const json = JSON.parse(JSON.stringify(orderToJson(order)))
    expect(json.parameters.salt).to.eq((2n ** 200n + 7n).toString())
    expect(json.parameters.offer[0].identifierOrCriteria).to.eq(
      maxUint256.toString(),
    )
    expect(json.parameters.consideration[0].startAmount).to.eq(
      (10n ** 18n).toString(),
    )
  })

  it("round-trips without changing the order or its hash", () => {
    const roundTripped = orderFromJson(
      JSON.parse(JSON.stringify(orderToJson(order))),
    )
    expect(roundTripped).to.deep.equal(order)
    expect(getOrderHash(roundTripped.parameters)).to.eq(
      getOrderHash(order.parameters),
    )
  })

  it("reads the shapes an API returns: hex salts, numbers and numeric strings", () => {
    const json = orderToJson(order)
    const fromApi = orderFromJson({
      ...json,
      parameters: {
        ...json.parameters,
        salt: `0x${(2n ** 200n + 7n).toString(16)}`,
        orderType: "1",
        startTime: 1,
        totalOriginalConsiderationItems: 1,
        offer: json.parameters.offer.map(item => ({ ...item, itemType: "2" })),
      },
    })
    expect(fromApi).to.deep.equal(order)
  })

  it("leaves behind fields an API adds that are not part of the order", () => {
    const json = orderToJson(order)
    const withExtras = {
      ...json,
      parameters: {
        ...json.parameters,
        orderHash: "0xabc",
        offer: json.parameters.offer.map(item => ({ ...item, name: "x" })),
      },
    }
    const parsed = orderFromJson(withExtras)
    expect(parsed).to.deep.equal(order)
    expect(parsed.parameters).to.not.have.property("orderHash")
    expect(parsed.parameters.offer[0]).to.not.have.property("name")
    expect(orderComponentsFromJson(withExtras.parameters)).to.deep.equal(
      order.parameters,
    )
    expect(orderComponentsToJson(order.parameters)).to.deep.equal(
      json.parameters,
    )
  })
})
