import { expect } from "chai"
import {
  type Address,
  ContractFunctionRevertedError,
  getAddress,
  HttpRequestError,
  LimitExceededRpcError,
  maxUint256,
  TimeoutError,
  WebSocketRequestError,
  zeroAddress,
  zeroHash,
} from "viem"
import { domainRegistryAbi } from "../../src/abi"
import {
  DOMAIN_REGISTRY_ADDRESS,
  ItemType,
  MAX_INT,
  OrderType,
} from "../../src/constants"
import { SeaportError } from "../../src/errors"
import { Seaport } from "../../src/seaport"
import type {
  ConsiderationItem,
  InputCriteria,
  OfferItem,
  Order,
} from "../../src/types"
import { getApprovalDedupKey } from "../../src/utils/approval"
import { balanceOf } from "../../src/utils/balance"
import {
  type BalancesAndApprovals,
  getBalancesAndApprovals,
  validateCumulativeOffererBalancesAndApprovals,
  validateOfferBalancesAndApprovals,
  validateStandardFulfillBalancesAndApprovals,
} from "../../src/utils/balanceAndApprovalCheck"
import { generateCriteriaResolvers } from "../../src/utils/criteria"
import {
  generateFulfillOrdersFulfillments,
  shouldUseBasicFulfill,
} from "../../src/utils/fulfill"
import { getPresentItemAmount } from "../../src/utils/item"
import { orderComponentsFromJson } from "../../src/utils/json"
import {
  mapInputItemToOfferItem,
  mapTipAmountsFromUnitsToFill,
} from "../../src/utils/order"

const OFFERER = getAddress("0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2")
const TOKEN = getAddress("0xdac17f958d2ee523a2206206994597c13d831ec7")
const lower = (address: Address) => address.toLowerCase() as Address

const item = (
  itemType: ItemType,
  amount: bigint,
  overrides: Partial<ConsiderationItem> = {},
): ConsiderationItem => ({
  itemType,
  token: itemType === ItemType.NATIVE ? zeroAddress : TOKEN,
  identifierOrCriteria: 0n,
  startAmount: amount,
  endAmount: amount,
  recipient: OFFERER,
  ...overrides,
})

const order = (
  offer: OfferItem[],
  consideration: ConsiderationItem[],
): Order => ({
  parameters: {
    offerer: OFFERER,
    zone: zeroAddress,
    orderType: OrderType.FULL_OPEN,
    startTime: 0n,
    endTime: maxUint256,
    zoneHash: zeroHash,
    salt: 0n,
    offer,
    consideration,
    totalOriginalConsiderationItems: BigInt(consideration.length),
    conduitKey: zeroHash,
  },
  signature: "0x",
})

const isBasic = (offer: OfferItem[], consideration: ConsiderationItem[]) =>
  shouldUseBasicFulfill(order(offer, consideration).parameters, 0n)

const throwsWithCode = (run: () => unknown, code: string) =>
  expect(run).to.throw(SeaportError).with.property("code", code)

describe("shouldUseBasicFulfill limits", () => {
  const nft = item(ItemType.ERC721, 1n)
  const price = item(ItemType.NATIVE, 1000n)

  it("leaves an order that asks for nothing to the standard route", () => {
    expect(isBasic([nft], [])).to.eq(false)
  })

  it("takes a bid whose fees equal its offer, and not one whose fees exceed it", () => {
    const bidWithFees = (fees: bigint) =>
      isBasic([item(ItemType.ERC20, 100n)], [nft, item(ItemType.ERC20, fees)])
    expect(bidWithFees(100n)).to.eq(true)
    expect(bidWithFees(101n)).to.eq(false)
  })

  it("leaves items a basic order cannot encode to the standard route", () => {
    expect(isBasic([nft], [price])).to.eq(true)
    expect(isBasic([nft], [{ ...price, token: TOKEN }])).to.eq(false)
    expect(isBasic([nft], [{ ...price, identifierOrCriteria: 1n }])).to.eq(
      false,
    )
    expect(isBasic([item(ItemType.ERC721, 2n)], [price])).to.eq(false)
  })
})

describe("generateFulfillOrdersFulfillments with ERC1155 criteria items", () => {
  const criteriaItem = item(ItemType.ERC1155_WITH_CRITERIA, 1n)
  const metadata = (
    built: Order,
    offerCriteria: InputCriteria[],
    considerationCriteria: InputCriteria[],
  ) => ({
    order: built,
    orderHash: zeroHash,
    orderStatus: {
      isValidated: false,
      isCancelled: false,
      totalFilled: 0n,
      totalSize: 1n,
    },
    offerCriteria,
    considerationCriteria,
    tips: [],
    extraData: "0x" as const,
    offererBalancesAndApprovals: [],
    offererOperator: zeroAddress,
  })
  const separate = [
    [{ orderIndex: 0n, itemIndex: 0n }],
    [{ orderIndex: 1n, itemIndex: 0n }],
  ]

  it("does not merge different chosen ids of one criteria", () => {
    const chosen = [1n, 2n].map(identifier => [{ identifier, proof: [] }])
    expect(
      generateFulfillOrdersFulfillments(
        chosen.map(criteria =>
          metadata(order([], [{ ...criteriaItem }]), [], criteria),
        ),
      ).considerationFulfillments,
    ).to.deep.equal(separate)
    expect(
      generateFulfillOrdersFulfillments(
        chosen.map(criteria =>
          metadata(order([{ ...criteriaItem }], []), criteria, []),
        ),
      ).offerFulfillments,
    ).to.deep.equal(separate)
  })
})

describe("offerer checks", () => {
  const entry = (balance: bigint, approvedAmount: bigint) => ({
    token: TOKEN,
    identifierOrCriteria: 0n,
    balance,
    approvedAmount,
    itemType: ItemType.ERC20,
  })
  const batch = (
    casings: { offerer: Address; operator: Address }[],
    balances: BalancesAndApprovals,
  ) =>
    casings.map(casing => ({
      ...casing,
      offeredAmounts: { [lower(TOKEN)]: { "0": 10n } },
      balancesAndApprovals: balances,
    }))

  it("adds up a batch's orders whatever casing their offerer is in", () => {
    throwsWithCode(
      () =>
        validateCumulativeOffererBalancesAndApprovals(
          batch(
            [
              { offerer: OFFERER, operator: TOKEN },
              { offerer: lower(OFFERER), operator: TOKEN },
            ],
            [entry(15n, 100n)],
          ),
        ),
      "OFFERER_INSUFFICIENT_BALANCE",
    )
  })

  it("adds up a batch's approvals whatever casing their operator is in", () => {
    throwsWithCode(
      () =>
        validateCumulativeOffererBalancesAndApprovals(
          batch(
            [
              { offerer: OFFERER, operator: TOKEN },
              { offerer: OFFERER, operator: lower(TOKEN) },
            ],
            [entry(100n, 15n)],
          ),
        ),
      "OFFERER_INSUFFICIENT_APPROVAL",
    )
  })

  // 10 falling to 0 over 3 seconds is 6.67 after one: Seaport moves 6 of an
  // offer item and 7 of a consideration item.
  const descending = { startAmount: 10n, endAmount: 0n }
  const afterOneSecond = {
    startTime: 0n,
    endTime: 3n,
    currentBlockTimestamp: 1n,
    ascendingAmountTimestampBuffer: 0,
  }

  it("rounds a changing offer down when checking the offerer", () => {
    expect(
      validateOfferBalancesAndApprovals({
        offer: [item(ItemType.ERC20, 0n, descending)],
        criterias: [],
        balancesAndApprovals: [entry(6n, 6n)],
        timeBasedItemParams: afterOneSecond,
        throwOnInsufficientApprovals: true,
        operator: OFFERER,
      }),
    ).to.deep.equal([])
  })

  it("credits the fulfiller a changing offer rounded down", () => {
    const fill = (owed: bigint) => () =>
      validateStandardFulfillBalancesAndApprovals({
        orderType: OrderType.FULL_OPEN,
        offer: [item(ItemType.ERC20, 0n, descending)],
        consideration: [item(ItemType.ERC20, owed)],
        offerCriteria: [],
        considerationCriteria: [],
        offererBalancesAndApprovals: [entry(10n, 10n)],
        fulfillerBalancesAndApprovals: [entry(0n, 100n)],
        timeBasedItemParams: afterOneSecond,
        offererOperator: OFFERER,
        fulfillerOperator: OFFERER,
      })
    expect(fill(6n)).to.not.throw()
    throwsWithCode(fill(7n), "FULFILLER_INSUFFICIENT_BALANCE")
  })
})

describe("balanceOf", () => {
  it("rethrows a network failure instead of calling the balance zero", async () => {
    const failure = new HttpRequestError({ url: "http://node", status: 503 })
    const error = await balanceOf(OFFERER, item(ItemType.ERC721, 1n), {
      readContract: async () => {
        throw failure
      },
    } as never).then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error).to.eq(failure)
  })

  it("assumes an ERC1155 criteria item with no identifier is covered, whatever its amount", async () => {
    for (const [startAmount, endAmount] of [
      [10n, 1n],
      [1n, 10n],
    ]) {
      expect(
        await balanceOf(
          OFFERER,
          item(ItemType.ERC1155_WITH_CRITERIA, 0n, { startAmount, endAmount }),
          {} as never,
        ),
      ).to.eq(MAX_INT)
    }
  })
})

describe("getPresentItemAmount limits", () => {
  it("uses the larger end when there is no time to price at", () => {
    expect(getPresentItemAmount({ startAmount: 10n, endAmount: 5n })).to.eq(10n)
    expect(getPresentItemAmount({ startAmount: 5n, endAmount: 10n })).to.eq(10n)
  })

  it("stops the ascending buffer at the end amount", () => {
    expect(
      getPresentItemAmount({
        startAmount: 1000n,
        endAmount: 2000n,
        timeBasedItemParams: {
          startTime: 0n,
          endTime: 1000n,
          currentBlockTimestamp: 900n,
          ascendingAmountTimestampBuffer: 300,
          isConsiderationItem: true,
        },
      }),
    ).to.eq(2000n)
  })
})

describe("criteria items", () => {
  it("keeps a separate end amount", () => {
    expect(
      mapInputItemToOfferItem({
        itemType: ItemType.ERC1155,
        token: TOKEN,
        identifiers: [],
        amount: 10n,
        endAmount: 2n,
      }),
    ).to.deep.include({ startAmount: 10n, endAmount: 2n })
  })

  it("drops a proof passed for a collection-wide item, which takes none", () => {
    const [resolver] = generateCriteriaResolvers({
      orders: [order([item(ItemType.ERC721_WITH_CRITERIA, 1n)], [])],
      offerCriterias: [[{ identifier: 7n, proof: [zeroHash] }]],
    })
    expect(resolver.criteriaProof).to.deep.equal([])
  })
})

describe("small guards", () => {
  it("rethrows a failed approval read for an ERC1155 the owner holds none of", async () => {
    const failure = new Error("node unavailable")
    const error = await getBalancesAndApprovals({
      owner: OFFERER,
      items: [item(ItemType.ERC1155, 1n)],
      criterias: [],
      operator: TOKEN,
      reader: {
        readContract: async ({ functionName }: { functionName: string }) => {
          if (functionName === "balanceOf") return 0n
          throw failure
        },
      } as never,
    }).then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error).to.eq(failure)
  })

  it("names the smallest tip step for a fill fraction that reduces", () => {
    // 2/4 of the order is 1/2, so any even tip scales exactly.
    expect(() =>
      mapTipAmountsFromUnitsToFill([item(ItemType.NATIVE, 3n)], 2n, 4n),
    ).to.throw("Use a tip amount that is a multiple of 2.")
  })

  it("keys an approval the same whatever casing its addresses are in", () => {
    const key = (token: Address, operator: Address) =>
      getApprovalDedupKey(
        {
          token,
          operator,
          itemType: ItemType.ERC20,
          identifierOrCriteria: 0n,
        },
        false,
      )
    expect(key(TOKEN, OFFERER)).to.eq(key(lower(TOKEN), OFFERER))
    expect(key(TOKEN, OFFERER)).to.eq(key(TOKEN, lower(OFFERER)))
  })

  it("refuses a bigint above uint256 in order JSON", () => {
    const parameters = order([], []).parameters
    const parse = (salt: bigint) => () =>
      orderComponentsFromJson({ ...parameters, counter: 0n, salt } as never)
    expect(parse(maxUint256)).to.not.throw()
    throwsWithCode(parse(maxUint256 + 1n), "INVALID_ORDER_JSON")
  })

  it("refuses a negative JSON number and accepts the last order and item types", () => {
    const { parameters } = order([item(ItemType.ERC1155_WITH_CRITERIA, 1n)], [])
    const parse = (overrides: Record<string, unknown>) => () =>
      orderComponentsFromJson({
        ...parameters,
        counter: 0n,
        ...overrides,
      } as never)
    throwsWithCode(parse({ startTime: -1 }), "INVALID_ORDER_JSON")
    const parsed = parse({ orderType: OrderType.CONTRACT })()
    expect(parsed.orderType).to.eq(OrderType.CONTRACT)
    expect(parsed.offer[0].itemType).to.eq(ItemType.ERC1155_WITH_CRITERIA)
  })

  const registry = (reads: Record<string, (args: unknown[]) => unknown>) =>
    new Seaport({
      publicClient: {
        readContract: async ({
          functionName,
          args,
        }: {
          functionName: string
          args: unknown[]
        }) => reads[functionName](args),
      } as never,
    })
  const fail = (error: Error) => () => {
    throw error
  }

  it("reads every domain once when it falls back past the first 50", async () => {
    const domains = await registry({
      getDomains: fail(new Error("out of gas")),
      getNumberOfDomains: () => 120n,
      getDomain: ([, index]) => `domain-${index}`,
    }).getDomains("0x00000000")
    expect(domains).to.deep.equal(
      Array.from({ length: 120 }, (_, index) => `domain-${index}`),
    )
  })

  it("keeps the getDomain revert when the domain count cannot be read", async () => {
    const revert = new ContractFunctionRevertedError({
      abi: domainRegistryAbi,
      data: "0x",
      functionName: "getDomain",
    })
    const error = await registry({
      getDomain: fail(revert),
      getNumberOfDomains: fail(new Error("node unavailable")),
    })
      .getDomain("0x00000000", 0)
      .then(
        () => undefined,
        (e: unknown) => e,
      )
    expect(error).to.eq(revert)
  })

  it("talks to the cross-chain registry unless told otherwise", () => {
    expect(registry({}).domainRegistryAddress).to.eq(DOMAIN_REGISTRY_ADDRESS)
  })

  const url = "http://node"
  const body = {}
  for (const [name, failure] of [
    ["a timeout", new TimeoutError({ body, url })],
    ["a rate limit", new LimitExceededRpcError(new Error("slow down"))],
    ["a WebSocket failure", new WebSocketRequestError({ body, url })],
  ] as const) {
    it(`does not answer ${name} from getDomains with more reads`, async () => {
      const reads: string[] = []
      const seaport = new Seaport({
        publicClient: {
          readContract: async ({ functionName }: { functionName: string }) => {
            reads.push(functionName)
            throw failure
          },
        } as never,
      })
      const error = await seaport.getDomains("0x00000000").then(
        () => undefined,
        (e: unknown) => e,
      )
      expect(error).to.eq(failure)
      expect(reads).to.deep.equal(["getDomains"])
    })
  }
})
