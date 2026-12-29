import { expect } from "chai"
import { type Address, type Hex, parseEther, zeroAddress, zeroHash } from "viem"
import { ItemType, MAX_INT, OrderType, Side } from "../src/constants"
import { SeaportError, type SeaportErrorCode } from "../src/errors"
import type {
  CreateOrderAction,
  OrderWithCounter,
  TipInputItem,
} from "../src/types"
import { getMaximumSizeForOrder } from "../src/utils/item"
import { TestContractOfferer } from "./utils/artifacts"
import { describeWithFixture } from "./utils/setup"

type Details = {
  order: OrderWithCounter
  tips?: TipInputItem[]
  unitsToFill?: bigint
}

describeWithFixture("Fulfillments Seaport would reject or accept", fixture => {
  let offerer: Address
  let fulfiller: Address
  let recipient: Address
  const price = parseEther("1")

  beforeEach(async () => {
    ;[offerer, fulfiller, recipient] = fixture.accounts
    await fixture.testErc721.write.mint([offerer, 1n])
  })

  const list = async (endTime = MAX_INT) =>
    (
      await fixture.seaport.createOrder({
        startTime: 0n,
        endTime,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: fixture.testErc721.address,
            identifier: 1n,
          },
        ],
        consideration: [{ amount: price, recipient: offerer }],
      })
    ).executeAllActions()

  const rejectsWithCode = async (
    promise: Promise<unknown>,
    code: SeaportErrorCode,
  ) => {
    const error = await promise.then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error, `expected a SeaportError ${code}`).to.be.instanceOf(
      SeaportError,
    )
    expect((error as SeaportError).code).to.eq(code)
  }

  const paths = {
    fulfillOrder: (details: Details) =>
      fixture.seaport.fulfillOrder({ ...details, account: fulfiller }),
    "fulfillOrder to a recipient": (details: Details) =>
      fixture.seaport.fulfillOrder({
        ...details,
        account: fulfiller,
        recipient,
      }),
    fulfillOrders: (details: Details) =>
      fixture.seaport.fulfillOrders({
        fulfillOrderDetails: [details],
        account: fulfiller,
      }),
  }

  const send = async (
    useCase: Awaited<ReturnType<typeof paths.fulfillOrder>>,
  ) =>
    (
      await fixture.publicClient.waitForTransactionReceipt({
        hash: await useCase.executeAllActions(),
      })
    ).status

  for (const [name, fulfill] of Object.entries(paths)) {
    describe(name, () => {
      it("drops a zero tip and still pays the others", async () => {
        const order = await list()
        const before = await fixture.publicClient.getBalance({
          address: recipient,
        })
        const useCase = await fulfill({
          order,
          tips: [
            { amount: 0n, recipient },
            { amount: 7n, recipient },
          ],
        })
        expect(await send(useCase as never)).to.eq("success")
        expect(
          await fixture.publicClient.getBalance({ address: recipient }),
        ).to.eq(before + 7n)
      })

      it("refuses a tip amount that is negative or not a bigint", async () => {
        const order = await list()
        for (const amount of [-1n, 1000, "1000"]) {
          await rejectsWithCode(
            fulfill({
              order,
              tips: [{ amount: amount as unknown as bigint, recipient }],
            }),
            "INVALID_AMOUNT",
          )
        }
      })

      it("refuses unitsToFill that is not a bigint", async () => {
        const order = await list()
        for (const unitsToFill of [1, "1", 2.5]) {
          await rejectsWithCode(
            fulfill({ order, unitsToFill: unitsToFill as unknown as bigint }),
            "INVALID_UNITS",
          )
        }
      })

      it("refuses an order that offers the native token", async () => {
        await fixture.testErc721.write.mint([fulfiller, 2n])
        const order = await (
          await fixture.seaport.createOrder({
            startTime: 0n,
            offer: [{ amount: price }],
            consideration: [
              {
                itemType: ItemType.ERC721,
                token: fixture.testErc721.address,
                identifier: 2n,
                recipient: offerer,
              },
            ],
          })
        ).executeAllActions()
        await rejectsWithCode(fulfill({ order }), "NATIVE_OFFER_UNSUPPORTED")
      })

      it("fills a contract order whose offerer mints on demand", async () => {
        const { deploy, testErc721 } = fixture
        const contractOfferer = await deploy(TestContractOfferer)
        const order: OrderWithCounter = {
          parameters: {
            offerer: contractOfferer,
            zone: zeroAddress,
            zoneHash: zeroHash,
            startTime: 0n,
            endTime: MAX_INT,
            orderType: OrderType.CONTRACT,
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifierOrCriteria: 7n,
                startAmount: 1n,
                endAmount: 1n,
              },
            ],
            consideration: [
              {
                itemType: ItemType.NATIVE,
                token: zeroAddress,
                identifierOrCriteria: 0n,
                startAmount: price,
                endAmount: price,
                recipient: contractOfferer,
              },
            ],
            totalOriginalConsiderationItems: 1n,
            salt: 0n,
            conduitKey: zeroHash,
            counter: 0n,
          },
          signature: "0x",
        }
        expect(await send((await fulfill({ order })) as never)).to.eq("success")
        expect(await testErc721.read.ownerOf([7n])).to.eq(
          name === "fulfillOrder to a recipient" ? recipient : fulfiller,
        )
      })
    })
  }

  it("fulfillOrder refuses an expired order at its endTime and not a second before", async () => {
    const { publicClient, seaport } = fixture
    const { timestamp } = await publicClient.getBlock()
    const expired = await list(timestamp)
    await rejectsWithCode(
      seaport.fulfillOrder({ order: expired, account: fulfiller }),
      "ORDER_EXPIRED",
    )

    const { timestamp: now } = await publicClient.getBlock()
    const live = await list(now + 1n)
    const { timestamp: latest } = await publicClient.getBlock()
    expect(latest).to.eq(now)
    const { actions } = await seaport.fulfillOrder({
      order: live,
      account: fulfiller,
    })
    expect(actions.at(-1)?.type).to.eq("exchange")
  })
})

// Seaport moves exactly one token per ERC721 transfer, so a fill that would
// move several NFTs from one ERC721 item reverts with
// InvalidERC721TransferAmount. Such a fill used to reach the balance checks,
// which reported that the fulfiller lacked NFTs. It is now refused with
// INVALID_UNITS, checked on the amounts the fill moves, so finishing the last
// NFT of a partly filled order still goes through.
describeWithFixture(
  "Fulfillments that would move several NFTs from one ERC721 item",
  fixture => {
    let offerer: Address
    let zone: Address
    let fulfiller: Address

    beforeEach(async () => {
      ;[offerer, zone, fulfiller] = fixture.accounts
      await fixture.testErc20.write.mint([offerer, parseEther("100")])
      await fixture.testErc721.write.mint([fulfiller, 1n])
      await fixture.testErc721.write.mint([fulfiller, 2n])
    })

    const criteriaFor = (identifier: bigint) => [{ identifier, proof: [] }]

    const rejectsWithInvalidUnits = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
      )
      expect(error, "expected a SeaportError INVALID_UNITS").to.be.instanceOf(
        SeaportError,
      )
      expect((error as SeaportError).code).to.eq("INVALID_UNITS")
      return (error as SeaportError).message
    }

    const paths = {
      fulfillOrder: (order: OrderWithCounter, unitsToFill?: bigint) =>
        fixture.seaport.fulfillOrder({
          order,
          unitsToFill,
          considerationCriteria: criteriaFor(1n),
          account: fulfiller,
        }),
      fulfillOrders: (order: OrderWithCounter, unitsToFill?: bigint) =>
        fixture.seaport.fulfillOrders({
          fulfillOrderDetails: [
            { order, unitsToFill, considerationCriteria: criteriaFor(1n) },
          ],
          account: fulfiller,
        }),
    }

    const send = async (useCase: { executeAllActions: () => Promise<Hex> }) =>
      (
        await fixture.publicClient.waitForTransactionReceipt({
          hash: await useCase.executeAllActions(),
        })
      ).status

    // 2 NFTs for 10 ERC20 with a 2.5% fee: the amounts split into 2 units of
    // one NFT each.
    const twoNftOffer = async () =>
      (
        await fixture.seaport.createOrder({
          startTime: 0n,
          allowPartialFills: true,
          offer: [
            { amount: parseEther("10"), token: fixture.testErc20.address },
          ],
          consideration: [
            {
              itemType: ItemType.ERC721,
              token: fixture.testErc721.address,
              identifiers: [],
              amount: 2n,
              recipient: offerer,
            },
          ],
          fees: [{ recipient: zone, basisPoints: 250 }],
        })
      ).executeAllActions()

    // An order for several NFTs for 10 ERC20 with a 2.5% fee, of a shape
    // createOrder refuses. Built as a single-NFT offer, then signed with
    // signOrder (which takes raw components) asking for `amount`: the order an
    // older seaport-js would have returned.
    const legacyOffer = async (
      amount: bigint,
      orderType: OrderType,
    ): Promise<OrderWithCounter> => {
      const { seaport, testErc20, testErc721 } = fixture
      const { actions, executeApprovals } = await seaport.createOrder({
        startTime: 0n,
        offer: [{ amount: parseEther("10"), token: testErc20.address }],
        consideration: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifiers: [],
            recipient: offerer,
          },
        ],
        fees: [{ recipient: zone, basisPoints: 250 }],
      })
      await executeApprovals()
      const { orderComponents } = actions.at(-1) as CreateOrderAction
      const [nft, ...fees] = orderComponents.consideration
      const parameters = {
        ...orderComponents,
        orderType,
        consideration: [
          { ...nft, startAmount: amount, endAmount: amount },
          ...fees,
        ],
      }
      return { parameters, signature: await seaport.signOrder(parameters) }
    }

    // 3 NFTs on an order that allows partial fills, but whose amounts only
    // split into 1 unit.
    const legacyThreeNftOffer = () => legacyOffer(3n, OrderType.PARTIAL_OPEN)

    for (const [name, fulfill] of Object.entries(paths)) {
      describe(name, () => {
        it("asks for one unit per NFT when a fill would move 2 NFTs", async () => {
          const order = await twoNftOffer()
          expect(getMaximumSizeForOrder(order)).to.eq(2n)

          const message = await rejectsWithInvalidUnits(fulfill(order))
          expect(message).to.include("Cannot fill 2 NFTs")
          expect(message).to.include("pass `unitsToFill: 1n`")
        })

        it("moves exactly one NFT for one unit", async () => {
          const { testErc721 } = fixture
          const order = await twoNftOffer()

          expect(await send(await fulfill(order, 1n))).to.eq("success")
          expect(await testErc721.read.ownerOf([1n])).to.eq(offerer)
          expect(await testErc721.read.ownerOf([2n])).to.eq(fulfiller)
        })

        it("says an order whose amounts do not split per NFT cannot be filled, before any balance check", async () => {
          const order = await legacyThreeNftOffer()
          expect(getMaximumSizeForOrder(order)).to.eq(1n)

          // The fulfiller holds 2 of the 3 NFTs, so a balance check would
          // have thrown FULFILLER_INSUFFICIENT_BALANCE first.
          for (const unitsToFill of [undefined, 1n]) {
            const message = await rejectsWithInvalidUnits(
              fulfill(order, unitsToFill),
            )
            expect(message).to.include(
              "cannot be filled through fulfillOrder or fulfillOrders",
            )
            expect(message).to.include("asks for 3 NFTs")
            expect(message).to.include("only divide into 1 unit(s)")
          }
        })

        it("says a FULL order for 2 NFTs cannot be filled, though its amounts split per NFT", async () => {
          // A FULL order only takes a whole fill, which moves both NFTs in one
          // transfer.
          const order = await legacyOffer(2n, OrderType.FULL_OPEN)
          expect(getMaximumSizeForOrder(order)).to.eq(2n)

          const message = await rejectsWithInvalidUnits(fulfill(order))
          expect(message).to.include(
            "cannot be filled through fulfillOrder or fulfillOrders",
          )
          expect(message).to.include(
            "does not allow partial fills, so it can only be filled whole",
          )
          expect(message).to.not.include("unitsToFill: 1n")
        })
      })
    }

    it("fulfillOrder fills the last NFT of a half-filled order without unitsToFill", async () => {
      const { seaport, testErc721 } = fixture
      const order = await twoNftOffer()
      expect(await send(await paths.fulfillOrder(order, 1n))).to.eq("success")

      // What is left is one unit, one NFT, so the default fill moves one.
      const useCase = await seaport.fulfillOrder({
        order,
        considerationCriteria: criteriaFor(2n),
        account: fulfiller,
      })
      expect(await send(useCase)).to.eq("success")

      expect(await testErc721.read.ownerOf([1n])).to.eq(offerer)
      expect(await testErc721.read.ownerOf([2n])).to.eq(offerer)
      const { totalFilled, totalSize } = await seaport.getOrderStatus(
        seaport.getOrderHash(order.parameters),
      )
      expect(totalFilled).to.eq(totalSize)
    })

    it("Seaport rejects the whole fill of the 3-NFT order", async () => {
      const { seaportContract } = fixture
      const order = await legacyThreeNftOffer()

      // The whole order is the only fill its amounts allow, and it moves all
      // 3 NFTs in one transfer.
      await expect(
        seaportContract.simulate.fulfillAdvancedOrder(
          [
            { ...order, numerator: 1n, denominator: 1n, extraData: "0x" },
            [
              {
                orderIndex: 0n,
                side: Side.CONSIDERATION,
                index: 0n,
                identifier: 1n,
                criteriaProof: [],
              },
            ],
            zeroHash,
            fulfiller,
          ],
          { account: fulfiller },
        ),
      ).to.be.revertedWithCustomError("InvalidERC721TransferAmount")
    })
  },
)
