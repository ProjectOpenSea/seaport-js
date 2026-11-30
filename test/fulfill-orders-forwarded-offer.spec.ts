import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { CreateOrderInput, OrderWithCounter } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user accepting several bids I want the batch check to know where the proceeds go",
  fixture => {
    let offerer: Address
    let zone: Address
    let fulfiller: Address
    let recipient: Address
    let firstBid: OrderWithCounter
    let secondBid: OrderWithCounter

    const bidAmount = parseEther("10")
    // A 250bp fee on each bid is 0.25, so the batch costs the fulfiller 0.5.
    // They hold 0.3: enough for either bid alone, not for both.
    const fulfillerBalance = parseEther("0.3")

    beforeEach(async () => {
      const { accounts, seaport, testErc20, testErc721 } = fixture
      ;[offerer, zone, fulfiller, recipient] = accounts

      await testErc721.write.mint([fulfiller, 301n])
      await testErc721.write.mint([fulfiller, 302n])
      await testErc20.write.mint([offerer, bidAmount * 2n])
      await testErc20.write.mint([fulfiller, fulfillerBalance])

      const buildBid = async (nftId: bigint) => {
        const input: CreateOrderInput = {
          startTime: 0n,
          offer: [
            {
              token: testErc20.address,
              amount: bidAmount,
            },
          ],
          consideration: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
              recipient: offerer,
            },
          ],
          fees: [{ recipient: zone, basisPoints: 250 }],
        }
        return (
          await seaport.createOrder(input, { account: offerer })
        ).executeAllActions()
      }

      firstBid = await buildBid(301n)
      secondBid = await buildBid(302n)
    })

    it("reports the shortfall when the batch's proceeds go elsewhere", async () => {
      const { seaport } = fixture

      // The offer never reaches the fulfiller, so both fees come out of the
      // 0.3 they hold. Crediting the batch's own offer here would clear a
      // fulfillment that reverts on transfer.
      await expect(
        seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: firstBid }, { order: secondBid }],
          account: fulfiller,
          recipientAddress: recipient,
        }),
      ).to.be.rejectedWith("The fulfiller does not have the balances needed")
    })

    it("still lets the batch fund its own fees when the proceeds are kept", async () => {
      const { seaport, publicClient, testErc20 } = fixture

      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order: firstBid }, { order: secondBid }],
        account: fulfiller,
      })

      for (const action of actions) {
        const hash = await action.transactionMethods.transact()
        await publicClient.waitForTransactionReceipt({ hash })
      }

      // 0.3 held, 20 received, 0.5 paid out in fees.
      expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
        parseEther("19.8"),
      )
    })

    it("still accepts a single order the fulfiller can cover alone", async () => {
      const { seaport } = fixture

      const { actions } = await seaport.fulfillOrder({
        order: firstBid,
        account: fulfiller,
        recipientAddress: recipient,
      })

      expect(actions.length).to.be.greaterThan(0)
    })
  },
)
