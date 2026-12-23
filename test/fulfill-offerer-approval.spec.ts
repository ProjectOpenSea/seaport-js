import { expect } from "chai"
import { type Address, decodeFunctionData, parseEther } from "viem"
import { seaportAbi } from "../src/abi"
import { ItemType } from "../src/constants"
import { SeaportError } from "../src/errors"
import type { OrderWithCounter } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a fulfiller I want to know when the offerer no longer lets Seaport move their item",
  fixture => {
    let offerer: Address
    let fulfiller: Address

    const nftId = 1n

    beforeEach(() => {
      ;[offerer, , fulfiller] = fixture.accounts
    })

    const rejectsWithCode = async (promise: Promise<unknown>, code: string) => {
      const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
      )
      expect(error, `expected a SeaportError ${code}`).to.be.instanceOf(
        SeaportError,
      )
      expect((error as SeaportError).code).to.eq(code)
    }

    const listErc721 = async (): Promise<OrderWithCounter> => {
      const { seaport, testErc721 } = fixture
      await testErc721.write.mint([offerer, nftId])
      return (
        await seaport.createOrder({
          startTime: 0n,
          offer: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
            },
          ],
          consideration: [{ amount: parseEther("1"), recipient: offerer }],
        })
      ).executeAllActions()
    }

    const setOffererApprovalForAll = async (approved: boolean) => {
      const { seaport, testErc721, publicClient } = fixture
      await publicClient.waitForTransactionReceipt({
        hash: await testErc721.write.setApprovalForAll(
          [seaport.seaportAddress, approved],
          { account: offerer },
        ),
      })
    }

    it("names an ERC721 listing whose offerer has revoked the approval", async () => {
      const order = await listErc721()
      await setOffererApprovalForAll(false)

      await rejectsWithCode(
        fixture.seaport.fulfillOrder({ order, account: fulfiller }),
        "OFFERER_INSUFFICIENT_APPROVAL",
      )
    })

    it("names a bid whose offerer has lowered their allowance below it", async () => {
      const { seaport, testErc20, testErc721, publicClient } = fixture
      const amount = parseEther("10")
      await testErc721.write.mint([fulfiller, nftId])
      await testErc20.write.mint([offerer, amount])

      const order = await (
        await seaport.createOrder({
          startTime: 0n,
          offer: [{ token: testErc20.address, amount }],
          consideration: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
            },
          ],
        })
      ).executeAllActions()

      // One short: the offerer still holds the full amount.
      await publicClient.waitForTransactionReceipt({
        hash: await testErc20.write.approve(
          [seaport.seaportAddress, amount - 1n],
          { account: offerer },
        ),
      })

      await rejectsWithCode(
        seaport.fulfillOrder({ order, account: fulfiller }),
        "OFFERER_INSUFFICIENT_APPROVAL",
      )
    })

    it("names it on the standard path as well, for a partial fill", async () => {
      const { seaport, testErc1155, publicClient } = fixture
      await testErc1155.write.mint([offerer, nftId, 10n])

      const order = await (
        await seaport.createOrder({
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
          consideration: [{ amount: parseEther("10"), recipient: offerer }],
        })
      ).executeAllActions()

      await publicClient.waitForTransactionReceipt({
        hash: await testErc1155.write.setApprovalForAll(
          [seaport.seaportAddress, false],
          { account: offerer },
        ),
      })

      await rejectsWithCode(
        seaport.fulfillOrder({ order, unitsToFill: 2n, account: fulfiller }),
        "OFFERER_INSUFFICIENT_APPROVAL",
      )
    })

    it("fills the listing through the basic path once the offerer approves again", async () => {
      const { seaport, testErc721, publicClient } = fixture
      const order = await listErc721()
      await setOffererApprovalForAll(false)
      await setOffererApprovalForAll(true)

      const { actions } = await seaport.fulfillOrder({
        order,
        account: fulfiller,
      })
      const exchange = actions[actions.length - 1]
      const { functionName } = decodeFunctionData({
        abi: seaportAbi,
        data: exchange.transactionMethods.buildTransaction().data,
      })
      expect(functionName).to.eq("fulfillBasicOrder")

      await publicClient.waitForTransactionReceipt({
        hash: await exchange.transactionMethods.transact(),
      })
      expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
    })
  },
)
