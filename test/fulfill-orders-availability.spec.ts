import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { CreateOrderInput, OrderWithCounter } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want a batch fulfill to survive one unfillable order",
  fixture => {
    let offerer: Address
    let fulfiller: Address
    let firstOrder: OrderWithCounter
    let secondOrder: OrderWithCounter

    const firstNftId = 1n
    const secondNftId = 2n
    const price = parseEther("1")

    const listingFor = (nftId: bigint): CreateOrderInput => ({
      startTime: 0n,
      offer: [
        {
          itemType: ItemType.ERC721,
          token: fixture.testErc721.address,
          identifier: nftId,
        },
      ],
      consideration: [{ amount: price, recipient: offerer }],
    })

    beforeEach(async () => {
      const { accounts, seaport, testErc721 } = fixture
      ;[offerer, , fulfiller] = accounts

      await testErc721.write.mint([offerer, firstNftId])
      await testErc721.write.mint([offerer, secondNftId])

      firstOrder = await (
        await seaport.createOrder(listingFor(firstNftId))
      ).executeAllActions()
      secondOrder = await (
        await seaport.createOrder(listingFor(secondNftId))
      ).executeAllActions()
    })

    it("drops a cancelled order and still fulfills the other", async () => {
      const { seaport, publicClient, testErc721 } = fixture

      await publicClient.waitForTransactionReceipt({
        hash: await seaport
          .cancelOrders([firstOrder.parameters], { account: offerer })
          .transact(),
      })

      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order: firstOrder }, { order: secondOrder }],
        account: fulfiller,
      })

      const fulfillAction = actions[actions.length - 1]

      // Only the surviving order is paid for.
      const transaction =
        await fulfillAction.transactionMethods.buildTransaction()
      expect(transaction.value).to.eq(price)

      await publicClient.waitForTransactionReceipt({
        hash: await fulfillAction.transactionMethods.transact(),
      })

      expect(await testErc721.read.ownerOf([secondNftId])).to.eq(fulfiller)
      expect(await testErc721.read.ownerOf([firstNftId])).to.eq(offerer)
    })

    it("drops an already filled order and still fulfills the other", async () => {
      const { seaport, publicClient, testErc721 } = fixture

      await (
        await seaport.fulfillOrder({
          order: firstOrder,
          account: fulfiller,
        })
      ).executeAllActions()

      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order: firstOrder }, { order: secondOrder }],
        account: fulfiller,
      })

      await publicClient.waitForTransactionReceipt({
        hash: await actions[actions.length - 1].transactionMethods.transact(),
      })

      expect(await testErc721.read.ownerOf([secondNftId])).to.eq(fulfiller)
    })

    // Seaport skips an order whose endTime has passed, the same way it skips a
    // cancelled one, so an expired order must not hold the rest of the batch
    // to its offerer's balance or to the fulfiller paying for it.
    const expiredListing = async (nftId: bigint, token?: Address) => {
      const { publicClient, testClient, seaport } = fixture
      const latest = await publicClient.getBlock({ blockTag: "latest" })
      const endTime = latest.timestamp + 1000n

      const order = await (
        await seaport.createOrder({
          ...listingFor(nftId),
          endTime,
          consideration: [
            {
              amount: price,
              token,
              recipient: offerer,
            },
          ],
        })
      ).executeAllActions()

      await testClient.setNextBlockTimestamp({ timestamp: endTime + 1n })
      await testClient.mine({ blocks: 1 })

      return order
    }

    it("drops an expired order whose offerer no longer holds the item", async () => {
      const { seaport, publicClient, testErc721, accounts } = fixture
      const expiredNftId = 3n
      await testErc721.write.mint([offerer, expiredNftId])

      const expiredOrder = await expiredListing(expiredNftId)

      // The listing lapsed, so the seller moved the token on.
      const [, , , elsewhere] = accounts
      await testErc721.write.transferFrom([offerer, elsewhere, expiredNftId], {
        account: offerer,
      })

      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order: expiredOrder }, { order: secondOrder }],
        account: fulfiller,
      })

      const fulfillAction = actions[actions.length - 1]
      const transaction =
        await fulfillAction.transactionMethods.buildTransaction()
      expect(transaction.value).to.eq(price)

      await publicClient.waitForTransactionReceipt({
        hash: await fulfillAction.transactionMethods.transact(),
      })

      expect(await testErc721.read.ownerOf([secondNftId])).to.eq(fulfiller)
    })

    it("does not count an expired order against the fulfiller's balance", async () => {
      const { seaport, publicClient, testErc721, testErc20 } = fixture
      const token = testErc20.address
      const expiredNftId = 3n
      const liveNftId = 4n
      await testErc721.write.mint([offerer, expiredNftId])
      await testErc721.write.mint([offerer, liveNftId])

      const expiredOrder = await expiredListing(expiredNftId, token)
      const liveOrder = await (
        await seaport.createOrder({
          ...listingFor(liveNftId),
          consideration: [
            {
              amount: price,
              token,
              recipient: offerer,
            },
          ],
        })
      ).executeAllActions()

      // Enough for the live order, not for both.
      await testErc20.write.mint([fulfiller, price])

      const { executeAllActions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order: expiredOrder }, { order: liveOrder }],
        account: fulfiller,
      })

      await publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })

      expect(await testErc721.read.ownerOf([liveNftId])).to.eq(fulfiller)
      expect(await testErc721.read.ownerOf([expiredNftId])).to.eq(offerer)
      expect(await testErc20.read.balanceOf([fulfiller])).to.eq(0n)
    })

    it("still reports when nothing in the batch can be filled", async () => {
      const { seaport, publicClient } = fixture

      await publicClient.waitForTransactionReceipt({
        hash: await seaport
          .cancelOrders([firstOrder.parameters, secondOrder.parameters], {
            account: offerer,
          })
          .transact(),
      })

      await expect(
        seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: firstOrder }, { order: secondOrder }],
          account: fulfiller,
        }),
      ).to.be.rejectedWith("None of the orders can be fulfilled")
    })
  },
)
