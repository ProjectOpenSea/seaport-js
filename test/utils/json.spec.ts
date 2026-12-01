import { expect } from "chai"
import { maxUint256, zeroAddress, zeroHash } from "viem"
import { ItemType, OrderType } from "../../src/constants"
import { SeaportError } from "../../src/errors"
import type {
  OrderWithCounter,
  OrderWithCounterJsonInput,
} from "../../src/types"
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

  it("takes plain strings and bigints, as an API client may hold them", () => {
    const json = orderToJson(order)
    // Typed with the plain input types, no cast: this pins that strings (not
    // viem's Address and Hex) and bigints type-check as orderFromJson input.
    const offerer: string = json.parameters.offerer
    const signature: string = json.signature
    const plain: OrderWithCounterJsonInput = {
      signature,
      parameters: {
        ...json.parameters,
        offerer,
        salt: order.parameters.salt,
        counter: order.parameters.counter,
      },
    }
    expect(orderFromJson(plain)).to.deep.equal(order)
    expect(() =>
      orderFromJson({
        ...json,
        parameters: { ...json.parameters, salt: -1n },
      }),
    ).to.throw(SeaportError)
  })

  it("rejects malformed shapes with INVALID_ORDER_JSON, not a TypeError", () => {
    const json = orderToJson(order)
    const shapes: unknown[] = [
      null,
      "order",
      { signature: json.signature },
      { ...json, parameters: null },
      { ...json, parameters: { ...json.parameters, offer: null } },
      { ...json, parameters: { ...json.parameters, offer: [null] } },
      { ...json, parameters: { ...json.parameters, consideration: {} } },
      {
        ...json,
        parameters: { ...json.parameters, salt: { nested: 1n } },
      },
    ]
    for (const shape of shapes) {
      expect(() => orderFromJson(shape as OrderWithCounterJsonInput))
        .to.throw(SeaportError)
        .with.property("code", "INVALID_ORDER_JSON")
    }
  })

  it("rejects malformed values instead of coercing them", () => {
    const json = orderToJson(order)
    const withParameters = (parameters: Record<string, unknown>) => ({
      ...json,
      parameters: { ...json.parameters, ...parameters },
    })
    const cases: [string, unknown][] = [
      ["salt", ""],
      ["salt", " "],
      // biome-ignore lint/correctness/noPrecisionLoss: the unsafe JSON number is the input under test
      ["salt", 12345678901234567890123],
      ["salt", "1.5"],
      ["salt", "-1"],
      ["startTime", (2n ** 256n).toString()],
      ["orderType", 5],
      ["orderType", null],
      ["zoneHash", "0x"],
      ["zoneHash", `0x${"0".repeat(63)}`],
      ["conduitKey", `0x${"a".repeat(63)}`],
      ["conduitKey", "0x1234"],
      ["offerer", "0x123"],
    ]
    for (const [field, value] of cases) {
      expect(
        () => orderFromJson(withParameters({ [field]: value }) as never),
        `${field} = ${JSON.stringify(value)}`,
      )
        .to.throw(SeaportError)
        .with.property("code", "INVALID_ORDER_JSON")
    }
    expect(() =>
      orderFromJson({
        ...json,
        parameters: {
          ...json.parameters,
          offer: [{ ...json.parameters.offer[0], itemType: 6 }],
        },
      }),
    ).to.throw(SeaportError)
    expect(() =>
      orderFromJson({ ...json, signature: "nothex" as `0x${string}` }),
    ).to.throw(SeaportError)
    expect(() => orderFromJson({ ...json, signature: "0x123" })).to.throw(
      SeaportError,
    )
  })
})
