import { expect } from "chai"
import { type Address, parseEther, zeroHash } from "viem"
import { ItemType, MAX_INT } from "../src/constants"
import { SeaportError } from "../src/errors"
import type {
  CreateOrderInput,
  CurrencyItem,
  FulfillOrderDetails,
  OrderWithCounter,
} from "../src/types"
import { getPresentItemAmount } from "../src/utils/item"
import { describeWithFixture } from "./utils/setup"

// Seaport multiplies an amount that changes over time by the order's duration.
// createOrder's default endTime is the largest uint256, so that overflows.
describeWithFixture("An amount that changes over an endless order", fixture => {
  const start = parseEther("10")
  const end = parseEther("5")
  // 2100-01-01
  const endTime = 4_102_444_800n

  let offerer: Address
  let fulfiller: Address

  beforeEach(async () => {
    ;[offerer, fulfiller] = fixture.accounts
    await fixture.testErc721.write.mint([offerer, 1n])
    await fixture.testErc721.write.mint([offerer, 2n])
    await fixture.testErc20.write.mint([offerer, start])
    await fixture.testErc20.write.mint([fulfiller, start * 2n])
  })

  const nft = (identifier = 1n) => ({
    itemType: ItemType.ERC721 as const,
    token: fixture.testErc721.address,
    identifier,
  })

  const listing = (
    price: CurrencyItem,
    input: Partial<CreateOrderInput> = {},
  ): CreateOrderInput => ({
    startTime: 0n,
    offer: [nft()],
    consideration: [{ ...price, recipient: offerer }],
    ...input,
  })

  const refuses = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error, "expected a SeaportError INVALID_TIME").to.be.instanceOf(
      SeaportError,
    )
    expect((error as SeaportError).code).to.eq("INVALID_TIME")
  }

  const send = async (useCase: { executeAllActions: () => Promise<unknown> }) =>
    (
      await fixture.publicClient.waitForTransactionReceipt({
        hash: (await useCase.executeAllActions()) as `0x${string}`,
      })
    ).status

  /** An endless order for a changing price, signed without createOrder. */
  const signedElsewhere = async (
    price: CurrencyItem,
  ): Promise<OrderWithCounter> => {
    const { parameters } = await (
      await fixture.seaport.createOrder(
        listing({ ...price, endAmount: undefined }),
      )
    ).executeAllActions()
    const changing = {
      ...parameters,
      consideration: parameters.consideration.map(item => ({
        ...item,
        endAmount: price.endAmount ?? item.endAmount,
      })),
    }
    return {
      parameters: changing,
      signature: await fixture.seaport.signOrder(changing),
    }
  }

  it("is one Seaport reverts on (premise)", async () => {
    for (const [amount, endAmount] of [
      [start, end],
      [end, start],
      [2n, 1n],
    ]) {
      const order = await signedElsewhere({ amount, endAmount })
      await expect(
        fixture.seaportContract.simulate.fulfillOrder([order, zeroHash], {
          account: fulfiller,
          value: start,
        }),
      ).to.be.rejectedWith("Arithmetic operation resulted in underflow")
    }
  })

  const creations = {
    createOrder: (input: CreateOrderInput) =>
      fixture.seaport.createOrder(input),
    createBulkOrders: (input: CreateOrderInput) =>
      fixture.seaport.createBulkOrders([
        listing({ amount: start }, { offer: [nft(2n)] }),
        input,
      ]),
  }

  for (const [name, create] of Object.entries(creations)) {
    describe(name, () => {
      it("refuses a falling or a rising price without an endTime", async () => {
        await refuses(create(listing({ amount: start, endAmount: end })))
        await refuses(create(listing({ amount: end, endAmount: start })))
        await refuses(create(listing({ amount: 0n, endAmount: start })))
      })

      it("refuses an offer that changes without an endTime", async () => {
        const token = fixture.testErc20.address
        await refuses(
          create({
            startTime: 0n,
            offer: [{ token, amount: start, endAmount: end }],
            consideration: [{ ...nft(), recipient: offerer }],
          }),
        )
      })

      it("allows a duration up to what Seaport can calculate", async () => {
        const price = { amount: 100n, endAmount: 50n }
        const longest = MAX_INT / 100n
        await create(listing(price, { endTime: longest }))
        await refuses(create(listing(price, { endTime: longest + 1n })))
      })

      it("still allows a constant price without an endTime", async () => {
        await create(listing({ amount: start }))
        await create(listing({ amount: start, endAmount: start }))
      })
    })
  }

  it("fills the same auction once it has an endTime", async () => {
    const { seaport, testErc721 } = fixture
    const order = await (
      await seaport.createOrder(
        listing({ amount: start, endAmount: end }, { endTime }),
      )
    ).executeAllActions()

    expect(
      await send(await seaport.fulfillOrder({ order, account: fulfiller })),
    ).to.eq("success")
    expect(await testErc721.read.ownerOf([1n])).to.eq(fulfiller)
  })

  const fulfillments = {
    fulfillOrder: (details: FulfillOrderDetails) =>
      fixture.seaport.fulfillOrder({ ...details, account: fulfiller }),
    fulfillOrders: (details: FulfillOrderDetails) =>
      fixture.seaport.fulfillOrders({
        fulfillOrderDetails: [details],
        account: fulfiller,
      }),
  }

  for (const [name, fulfill] of Object.entries(fulfillments)) {
    it(`${name} refuses one signed elsewhere before asking for an approval`, async () => {
      const token = fixture.testErc20.address
      await refuses(
        fulfill({
          order: await signedElsewhere({
            token,
            amount: start,
            endAmount: end,
          }),
        }),
      )
      await refuses(
        fulfill({
          order: await signedElsewhere({
            token,
            amount: end,
            endAmount: start,
          }),
        }),
      )
    })

    it(`${name} still fills a constant price that never ends`, async () => {
      const order = await signedElsewhere({ amount: start })
      expect(order.parameters.endTime).to.eq(MAX_INT)
      expect(await send((await fulfill({ order })) as never)).to.eq("success")
    })
  }

  it("getPresentItemAmount refuses it only where Seaport's sum overflows", () => {
    const present = (startAmount: bigint, endAmount: bigint, now: bigint) =>
      getPresentItemAmount({
        startAmount,
        endAmount,
        timeBasedItemParams: {
          startTime: 0n,
          endTime: MAX_INT,
          currentBlockTimestamp: now,
          ascendingAmountTimestampBuffer: 0,
          isConsiderationItem: true,
        },
      })

    // 1 * (MAX_INT - now) + 2 * now
    expect(present(1n, 2n, 0n)).to.eq(1n)
    expect(() => present(1n, 2n, 1n)).to.throw(SeaportError, "overflows")
    expect(present(7n, 7n, 1n)).to.eq(7n)
  })
})
