import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { CreateOrderInput } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to wait on the transaction a fulfillment sends",
  fixture => {
    let offerer: Address
    let fulfiller: Address

    const price = parseEther("1")

    beforeEach(async () => {
      ;[offerer, , fulfiller] = fixture.accounts
    })

    const erc721Listing = (nftId: bigint): CreateOrderInput => ({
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

    it("hands back a sent transaction from the basic route", async () => {
      const { seaport, publicClient, testErc721 } = fixture
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])

      const order = await (
        await seaport.createOrder(erc721Listing(nftId), { account: offerer })
      ).executeAllActions()

      const { executeAllActions } = await seaport.fulfillOrder({
        order,
        account: fulfiller,
      })

      const hash = await executeAllActions()
      const receipt = await publicClient.waitForTransactionReceipt({ hash })

      expect(hash).to.match(/^0x[0-9a-f]{64}$/)
      expect(receipt.status).to.eq("success")
      expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
    })

    it("hands back a sent transaction from the advanced route", async () => {
      const { seaport, publicClient, testErc1155 } = fixture
      const nftId = 1n
      await testErc1155.write.mint([offerer, nftId, 10n])

      const order = await (
        await seaport.createOrder(
          {
            startTime: 0n,
            allowPartialFills: true,
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId,
                amount: 10n,
              },
            ],
            consideration: [
              {
                amount: parseEther("10"),
                recipient: offerer,
              },
            ],
          },
          { account: offerer },
        )
      ).executeAllActions()

      const { executeAllActions } = await seaport.fulfillOrder({
        order,
        unitsToFill: 4n,
        account: fulfiller,
      })

      const receipt = await publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })

      expect(receipt.status).to.eq("success")
      expect(await testErc1155.read.balanceOf([fulfiller, nftId])).to.eq(4n)
    })

    it("hands back a sent transaction from a batch fulfillment", async () => {
      const { seaport, publicClient, testErc721 } = fixture
      const first = 1n
      const second = 2n
      await testErc721.write.mint([offerer, first])
      await testErc721.write.mint([offerer, second])

      const orders = []
      for (const nftId of [first, second]) {
        orders.push(
          await (
            await seaport.createOrder(erc721Listing(nftId), {
              account: offerer,
            })
          ).executeAllActions(),
        )
      }

      const { executeAllActions } = await seaport.fulfillOrders({
        fulfillOrderDetails: orders.map(order => ({ order })),
        account: fulfiller,
      })

      const receipt = await publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })

      expect(receipt.status).to.eq("success")
      expect(await testErc721.read.ownerOf([first])).to.eq(fulfiller)
      expect(await testErc721.read.ownerOf([second])).to.eq(fulfiller)
    })
  },
)
