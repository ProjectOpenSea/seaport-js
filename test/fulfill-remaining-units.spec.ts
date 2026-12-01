import { expect } from "chai"
import { type Address, type Hex, parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { CreateOrderInput, OrderWithCounter } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to fill what is left of an order someone else partly took",
  fixture => {
    let offerer: Address
    let fulfiller: Address
    let order: OrderWithCounter
    let orderHash: Hex

    const nftId = 1n
    const totalUnits = 10n
    const price = parseEther("10")

    beforeEach(async () => {
      const { accounts, publicClient, seaport, testErc1155 } = fixture
      ;[offerer, , fulfiller] = accounts

      await testErc1155.write.mint([offerer, nftId, totalUnits])

      const input: CreateOrderInput = {
        startTime: 0n,
        allowPartialFills: true,
        offer: [
          {
            itemType: ItemType.ERC1155,
            token: testErc1155.address,
            identifier: nftId,
            amount: totalUnits,
          },
        ],
        consideration: [{ amount: price, recipient: offerer }],
      }

      order = await (await seaport.createOrder(input)).executeAllActions()
      orderHash = seaport.getOrderHash(order.parameters)

      // Someone takes 6 of the 10 units first.
      const { actions } = await seaport.fulfillOrder({
        order,
        unitsToFill: 6n,
        account: fulfiller,
      })
      for (const action of actions) {
        await publicClient.waitForTransactionReceipt({
          hash: await action.transactionMethods.transact(),
        })
      }
    })

    it("fills the remaining units when asked for more than are left", async () => {
      const { seaport, publicClient, testErc1155 } = fixture

      const { actions } = await seaport.fulfillOrder({
        order,
        unitsToFill: 8n, // only 4 remain
        account: fulfiller,
      })

      const fulfillAction = actions[actions.length - 1]

      // Four units at 1 ETH each, not the eight that were asked for.
      const transaction =
        await fulfillAction.transactionMethods.buildTransaction()
      expect(transaction.value).to.eq(parseEther("4"))

      await publicClient.waitForTransactionReceipt({
        hash: await fulfillAction.transactionMethods.transact(),
      })

      expect(await testErc1155.read.balanceOf([fulfiller, nftId])).to.eq(
        totalUnits,
      )

      const status = await seaport.getOrderStatus(orderHash)
      expect(status.totalFilled).to.eq(status.totalSize)
    })

    it("does the same through fulfillOrders", async () => {
      const { seaport, publicClient, testErc1155 } = fixture

      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order, unitsToFill: 8n }],
        account: fulfiller,
      })

      const fulfillAction = actions[actions.length - 1]
      const transaction =
        await fulfillAction.transactionMethods.buildTransaction()
      expect(transaction.value).to.eq(parseEther("4"))

      await publicClient.waitForTransactionReceipt({
        hash: await fulfillAction.transactionMethods.transact(),
      })

      expect(await testErc1155.read.balanceOf([fulfiller, nftId])).to.eq(
        totalUnits,
      )
    })
  },
)
