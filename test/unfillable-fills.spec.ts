import { expect } from "chai"
import {
  type Address,
  type Hash,
  parseEther,
  zeroAddress,
  zeroHash,
} from "viem"
import { ItemType, OrderType } from "../src/constants"
import { SeaportError, type SeaportErrorCode } from "../src/errors"
import type {
  ConsiderationItem,
  FulfillOrderDetails,
  OrderParameters,
  OrderWithCounter,
} from "../src/types"
import { describeWithFixture } from "./utils/setup"

// createOrder refuses to sign these, but an order can be signed elsewhere.
describeWithFixture("Filling an order that Seaport always rejects", fixture => {
  const price = parseEther("1")
  // 2100-01-01
  const endTime = 4_102_444_800n

  let offerer: Address
  let fulfiller: Address
  let other: Address

  beforeEach(async () => {
    ;[offerer, fulfiller, other] = fixture.accounts
    await fixture.testErc721.write.mint([offerer, 1n])
    await fixture.testErc721.write.mint([offerer, 2n])
    await fixture.testErc20.write.mint([fulfiller, price * 3n])
  })

  /** A listing of one NFT for an ERC20, signed with the given changes. */
  const signedElsewhere = async (
    change: (parameters: OrderParameters) => Partial<OrderParameters>,
    identifier = 1n,
  ): Promise<OrderWithCounter> => {
    const { testErc20, testErc721, seaport } = fixture
    const { parameters } = await (
      await seaport.createOrder({
        startTime: 0n,
        endTime,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier,
          },
        ],
        consideration: [{ token: testErc20.address, amount: price }],
      })
    ).executeAllActions()
    const changed = { ...parameters, ...change(parameters) }
    changed.totalOriginalConsiderationItems = BigInt(
      changed.consideration.length,
    )
    return { parameters: changed, signature: await seaport.signOrder(changed) }
  }

  /** Adds a second payment, to another recipient, to a listing. */
  const payOther =
    (item: Partial<ConsiderationItem>) =>
    ({ consideration }: OrderParameters) => ({
      consideration: [
        ...consideration,
        { ...consideration[0], recipient: other, ...item },
      ],
    })

  const unfillable: Record<
    string,
    {
      code: SeaportErrorCode
      revert: string
      change: (parameters: OrderParameters) => Partial<OrderParameters>
    }
  > = {
    "a payment of zero": {
      code: "INVALID_AMOUNT",
      revert: "MissingItemAmount",
      change: payOther({ startAmount: 0n, endAmount: 0n }),
    },
    "an offered amount of zero": {
      code: "INVALID_AMOUNT",
      revert: "MissingItemAmount",
      change: ({ offer }) => ({
        offer: [
          ...offer,
          {
            itemType: ItemType.ERC20,
            token: fixture.testErc20.address,
            identifierOrCriteria: 0n,
            startAmount: 0n,
            endAmount: 0n,
          },
        ],
      }),
    },
    "a full restricted order with no zone": {
      code: "MISSING_ZONE",
      revert: "InvalidRestrictedOrder",
      change: () => ({ orderType: OrderType.FULL_RESTRICTED }),
    },
    "a partial restricted order with no zone": {
      code: "MISSING_ZONE",
      revert: "InvalidRestrictedOrder",
      change: () => ({ orderType: OrderType.PARTIAL_RESTRICTED }),
    },
  }

  const fulfillments = {
    fulfillOrder: (details: FulfillOrderDetails) =>
      fixture.seaport.fulfillOrder({ ...details, account: fulfiller }),
    fulfillOrders: async (details: FulfillOrderDetails) =>
      fixture.seaport.fulfillOrders({
        fulfillOrderDetails: [
          { order: await signedElsewhere(() => ({}), 2n) },
          details,
        ],
        account: fulfiller,
      }),
  }

  const refuses = async (promise: Promise<unknown>, code: SeaportErrorCode) => {
    const error = await promise.then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error, `expected a SeaportError ${code}`).to.be.instanceOf(
      SeaportError,
    )
    expect((error as SeaportError).code).to.eq(code)
  }

  for (const [name, { change, code, revert }] of Object.entries(unfillable)) {
    it(`Seaport reverts on ${name} (premise)`, async () => {
      const { seaportContract, testErc20 } = fixture
      await testErc20.write.approve([seaportContract.address, price * 3n], {
        account: fulfiller,
      })
      await expect(
        seaportContract.simulate.fulfillOrder(
          [await signedElsewhere(change), zeroHash],
          { account: fulfiller },
        ),
      ).to.be.rejectedWith(revert)
    })

    for (const [method, fulfill] of Object.entries(fulfillments)) {
      it(`${method} refuses ${name}`, async () => {
        await refuses(fulfill({ order: await signedElsewhere(change) }), code)
      })
    }
  }

  for (const [method, fulfill] of Object.entries(fulfillments)) {
    const fills = async (order: OrderWithCounter) => {
      const useCase = (await fulfill({ order })) as {
        executeAllActions: () => Promise<Hash>
      }
      const { status } = await fixture.publicClient.waitForTransactionReceipt({
        hash: await useCase.executeAllActions(),
      })
      expect(status).to.eq("success")
      expect(await fixture.testErc721.read.ownerOf([1n])).to.eq(fulfiller)
    }

    it(`${method} still fills a payment that is only zero at one end`, async () => {
      await fills(
        await signedElsewhere(payOther({ startAmount: 0n, endAmount: price })),
      )
      expect(await fixture.testErc20.read.balanceOf([other])).to.not.eq(0n)
    })

    it(`${method} still fills an open order with no zone`, async () => {
      const order = await signedElsewhere(() => ({}))
      expect(order.parameters.zone).to.eq(zeroAddress)
      await fills(order)
    })
  }
})
