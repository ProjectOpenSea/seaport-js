import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types"
import { expect } from "chai"
import { parseEther } from "ethers"
import { ItemType } from "../src/constants"
import type { OrderWithCounter } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a seller I want to sell two NFTs into one collection offer in a batch",
  fixture => {
    let offerer: HardhatEthersSigner
    let fulfiller: HardhatEthersSigner
    let zone: HardhatEthersSigner
    let order: OrderWithCounter

    const firstNftId = "1"
    const secondNftId = "2"

    beforeEach(async () => {
      const { ethers, seaport, testErc20, testErc721 } = fixture
      ;[offerer, zone, fulfiller] = await ethers.getSigners()

      await testErc721.mint(await fulfiller.getAddress(), firstNftId)
      await testErc721.mint(await fulfiller.getAddress(), secondNftId)
      await testErc20.mint(await offerer.getAddress(), parseEther("10"))

      // A collection offer for two NFTs: 10 ERC20 for any two, filled one NFT
      // per unit.
      order = await (
        await seaport.createOrder({
          startTime: "0",
          allowPartialFills: true,
          offer: [
            {
              amount: parseEther("10").toString(),
              token: await testErc20.getAddress(),
            },
          ],
          consideration: [
            {
              itemType: ItemType.ERC721,
              token: await testErc721.getAddress(),
              identifiers: [],
              amount: "2",
              recipient: await offerer.getAddress(),
            },
          ],
          fees: [{ recipient: await zone.getAddress(), basisPoints: 250 }],
        })
      ).executeAllActions()
    })

    it("fills one unit with each NFT", async () => {
      const { seaport, testErc20, testErc721 } = fixture

      const { executeAllActions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [
          {
            order,
            unitsToFill: 1,
            considerationCriteria: [{ identifier: firstNftId, proof: [] }],
          },
          {
            order,
            unitsToFill: 1,
            considerationCriteria: [{ identifier: secondNftId, proof: [] }],
          },
        ],
        accountAddress: await fulfiller.getAddress(),
      })

      await (await executeAllActions()).wait()

      expect(await testErc721.ownerOf(firstNftId)).to.eq(
        await offerer.getAddress(),
      )
      expect(await testErc721.ownerOf(secondNftId)).to.eq(
        await offerer.getAddress(),
      )
      // 10 ERC20 offered, minus the 2.5% fee the fulfiller pays out of it.
      expect(await testErc20.balanceOf(await fulfiller.getAddress())).to.eq(
        parseEther("9.75"),
      )
    })

    it("counts both units against the offerer's balance", async () => {
      const { seaport, testErc20 } = fixture

      // The offerer now holds 5 of the 10 the two units take together.
      await testErc20
        .connect(offerer)
        .transfer(await zone.getAddress(), parseEther("5"))

      await expect(
        seaport.fulfillOrders({
          fulfillOrderDetails: [
            {
              order,
              unitsToFill: 1,
              considerationCriteria: [{ identifier: firstNftId, proof: [] }],
            },
            {
              order,
              unitsToFill: 1,
              considerationCriteria: [{ identifier: secondNftId, proof: [] }],
            },
          ],
          accountAddress: await fulfiller.getAddress(),
        }),
      ).to.be.rejectedWith(
        "The offerer does not have the amount needed to create or fulfill.",
      )
    })
  },
)
