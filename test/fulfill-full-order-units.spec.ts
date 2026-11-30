import { expect } from "chai"
import { type Address, parseEther, zeroHash } from "viem"
import { ItemType, OrderType } from "../src/constants"
import type { OrderWithCounter } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want a clear error when I ask for part of an order that cannot be split",
  fixture => {
    let offerer: Address
    let secondOfferer: Address
    let fulfiller: Address
    let order: OrderWithCounter
    let otherOrder: OrderWithCounter

    const nftId = 1n
    const totalUnits = 10n
    const price = parseEther("10")

    beforeEach(async () => {
      const { accounts, seaport, testErc1155, testErc721 } = fixture
      ;[offerer, secondOfferer, fulfiller] = accounts

      await testErc1155.write.mint([offerer, nftId, totalUnits])
      await testErc721.write.mint([secondOfferer, nftId])

      // No allowPartialFills, so the order is FULL_OPEN.
      order = await (
        await seaport.createOrder(
          {
            startTime: 0n,
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId,
                amount: totalUnits,
              },
            ],
            consideration: [{ amount: price, recipient: offerer }],
          },
          { account: offerer },
        )
      ).executeAllActions()
      expect(order.parameters.orderType).to.eq(OrderType.FULL_OPEN)

      otherOrder = await (
        await seaport.createOrder(
          {
            startTime: 0n,
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("1"),
                recipient: secondOfferer,
              },
            ],
          },
          { account: secondOfferer },
        )
      ).executeAllActions()
    })

    it("is refused onchain by Seaport when half of it is submitted", async () => {
      const { seaportContract } = fixture

      await expect(
        seaportContract.simulate.fulfillAdvancedOrder(
          [
            {
              parameters: order.parameters,
              numerator: 1n,
              denominator: 2n,
              signature: order.signature,
              extraData: "0x",
            },
            [],
            zeroHash,
            fulfiller,
          ],
          { account: fulfiller, value: parseEther("5") },
        ),
      ).to.be.revertedWithCustomError("PartialFillsNotEnabledForOrder")
    })

    it("rejects unitsToFill short of the whole order in fulfillOrder", async () => {
      const { seaport } = fixture

      await expect(
        seaport.fulfillOrder({
          order,
          unitsToFill: 5n,
          account: fulfiller,
        }),
      ).to.be.rejectedWith(
        "Cannot fill 5 of 10 units: this order does not allow partial fills, so it can only be filled whole.",
      )
    })

    it("rejects unitsToFill short of the whole order in fulfillOrders", async () => {
      const { seaport } = fixture

      await expect(
        seaport.fulfillOrders({
          fulfillOrderDetails: [
            { order, unitsToFill: 5n },
            { order: otherOrder },
          ],
          account: fulfiller,
        }),
      ).to.be.rejectedWith(
        "Cannot fill 5 of 10 units: this order does not allow partial fills, so it can only be filled whole.",
      )
    })

    it("still fills the whole order when unitsToFill asks for all of it", async () => {
      const { seaport, publicClient, testErc1155 } = fixture

      const { actions } = await seaport.fulfillOrder({
        order,
        unitsToFill: totalUnits,
        account: fulfiller,
      })
      const fulfillAction = actions[actions.length - 1]

      const transaction =
        await fulfillAction.transactionMethods.buildTransaction()
      expect(transaction.value).to.eq(price)

      await publicClient.waitForTransactionReceipt({
        hash: await fulfillAction.transactionMethods.transact(),
      })

      expect(await testErc1155.read.balanceOf([fulfiller, nftId])).to.eq(
        totalUnits,
      )
    })

    it("still fills the whole order next to another one in fulfillOrders", async () => {
      const { seaport, publicClient, testErc1155, testErc721 } = fixture

      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [
          { order, unitsToFill: totalUnits },
          { order: otherOrder },
        ],
        account: fulfiller,
      })
      const fulfillAction = actions[actions.length - 1]

      const transaction =
        await fulfillAction.transactionMethods.buildTransaction()
      expect(transaction.value).to.eq(price + parseEther("1"))

      await publicClient.waitForTransactionReceipt({
        hash: await fulfillAction.transactionMethods.transact(),
      })

      expect(await testErc1155.read.balanceOf([fulfiller, nftId])).to.eq(
        totalUnits,
      )
      expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
    })
  },
)
