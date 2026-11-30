import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { OrderWithCounter } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a seller I want to sell two NFTs into one collection offer in a batch",
  fixture => {
    let offerer: Address
    let fulfiller: Address
    let zone: Address
    let order: OrderWithCounter

    const firstNftId = 1n
    const secondNftId = 2n

    beforeEach(async () => {
      const { accounts, seaport, testErc20, testErc721 } = fixture
      ;[offerer, zone, fulfiller] = accounts

      await testErc721.write.mint([fulfiller, firstNftId])
      await testErc721.write.mint([fulfiller, secondNftId])
      await testErc20.write.mint([offerer, parseEther("10")])

      // A collection offer for two NFTs: 10 ERC20 for any two, filled one NFT
      // per unit.
      order = await (
        await seaport.createOrder({
          startTime: 0n,
          allowPartialFills: true,
          offer: [
            {
              amount: parseEther("10"),
              token: testErc20.address,
            },
          ],
          consideration: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifiers: [],
              amount: 2n,
              recipient: offerer,
            },
          ],
          fees: [{ recipient: zone, basisPoints: 250 }],
        })
      ).executeAllActions()
    })

    it("fills one unit with each NFT", async () => {
      const { seaport, publicClient, testErc20, testErc721 } = fixture

      const { executeAllActions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [
          {
            order,
            unitsToFill: 1n,
            considerationCriteria: [{ identifier: firstNftId, proof: [] }],
          },
          {
            order,
            unitsToFill: 1n,
            considerationCriteria: [{ identifier: secondNftId, proof: [] }],
          },
        ],
        account: fulfiller,
      })

      const hash = await executeAllActions()
      await publicClient.waitForTransactionReceipt({ hash })

      expect(await testErc721.read.ownerOf([firstNftId])).to.eq(offerer)
      expect(await testErc721.read.ownerOf([secondNftId])).to.eq(offerer)
      // 10 ERC20 offered, minus the 2.5% fee the fulfiller pays out of it.
      expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
        parseEther("9.75"),
      )
    })

    it("counts both units against the offerer's balance", async () => {
      const { seaport, testErc20 } = fixture

      // The offerer now holds 5 of the 10 the two units take together.
      await testErc20.write.transfer([zone, parseEther("5")], {
        account: offerer,
      })

      await expect(
        seaport.fulfillOrders({
          fulfillOrderDetails: [
            {
              order,
              unitsToFill: 1n,
              considerationCriteria: [{ identifier: firstNftId, proof: [] }],
            },
            {
              order,
              unitsToFill: 1n,
              considerationCriteria: [{ identifier: secondNftId, proof: [] }],
            },
          ],
          account: fulfiller,
        }),
      ).to.be.rejectedWith(
        "The offerer does not have the amount needed to create or fulfill.",
      )
    })
  },
)
