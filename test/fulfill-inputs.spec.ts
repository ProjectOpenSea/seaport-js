import { expect } from "chai"
import { type Address, parseEther, zeroAddress, zeroHash } from "viem"
import { ItemType, MAX_INT, OrderType } from "../src/constants"
import { SeaportError, type SeaportErrorCode } from "../src/errors"
import type { OrderWithCounter, TipInputItem } from "../src/types"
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
