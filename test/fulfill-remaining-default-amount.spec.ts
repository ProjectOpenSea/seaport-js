import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { CreateOrderInput } from "../src/types"
import { describeWithFixture } from "./utils/setup"

// mapOrderAmountsFromFilledStatus is what runs on the default "fill whatever
// is left" path (no unitsToFill passed in). Its sibling mapOrderAmountsFromUnitsToFill
// scales amounts with a single exact division; this one used to go through a
// basis points detour instead, which loses precision whenever totalSize does
// not divide evenly into basis points. 9 ETH over 3 units, with 1 unit
// already taken, leaves a remaining fraction of 2/3, which basis points
// cannot represent exactly (6666 bp, not 6666.67), so the old code sent
// 5.9994 ETH instead of the 6 ETH the contract actually requires and reverted
// with InsufficientNativeTokensSupplied.
describeWithFixture(
  "As a user I want the default fill-remaining path to send the exact amount owed",
  fixture => {
    let offerer: Address
    let firstFulfiller: Address
    let secondFulfiller: Address

    const totalUnits = 3n
    // 9, not 10: gcd(3, 9 ETH in wei) is 3, so the order is genuinely
    // divisible into thirds instead of collapsing to a single fillable unit.
    const price = parseEther("9")

    const listing = (nftId: bigint): CreateOrderInput => ({
      startTime: 0n,
      allowPartialFills: true,
      offer: [
        {
          itemType: ItemType.ERC1155,
          token: fixture.testErc1155.address,
          identifier: nftId,
          amount: totalUnits,
        },
      ],
      consideration: [{ amount: price, recipient: offerer }],
    })

    beforeEach(async () => {
      const { accounts } = fixture
      ;[offerer, , firstFulfiller, secondFulfiller] = accounts
    })

    it("builds a transaction whose value is the exact remaining native amount, not a basis points approximation", async () => {
      const { seaport, publicClient, testErc1155 } = fixture
      const nftId = 1n

      await testErc1155.write.mint([offerer, nftId, totalUnits])
      const order = await (
        await seaport.createOrder(listing(nftId))
      ).executeAllActions()

      // First fulfiller explicitly takes 1 of 3 units, leaving 2/3 remaining.
      const first = await seaport.fulfillOrder({
        order,
        unitsToFill: 1n,
        account: firstFulfiller,
      })
      for (const action of first.actions) {
        await publicClient.waitForTransactionReceipt({
          hash: await action.transactionMethods.transact(),
        })
      }

      const orderHash = seaport.getOrderHash(order.parameters)
      const status = await seaport.getOrderStatus(orderHash)

      // Exact remaining fraction: 2/3 of 9 ETH = 6 ETH.
      const exactRemaining =
        (price * (status.totalSize - status.totalFilled)) / status.totalSize
      expect(exactRemaining).to.eq(parseEther("6"))

      const { actions } = await seaport.fulfillOrder({
        order,
        account: secondFulfiller,
      })
      const fulfillAction = actions[actions.length - 1]
      const transaction =
        await fulfillAction.transactionMethods.buildTransaction()

      expect(transaction.value).to.eq(exactRemaining)

      await publicClient.waitForTransactionReceipt({
        hash: await fulfillAction.transactionMethods.transact(),
      })

      expect(await testErc1155.read.balanceOf([secondFulfiller, nftId])).to.eq(
        2n,
      )
    })

    // The actual ERC20 transfer amount is decided on chain by Seaport's own
    // numerator/denominator math, not by the SDK's local estimate, so it is
    // correct either way and cannot show this bug. exactApproval routes the
    // SDK's estimate into a real approve() call instead, which is where an
    // under counted amount is actually observable: the approval this issues
    // would come up short of what the contract goes on to pull.
    it("with exactApproval approves the exact remaining amount, not a basis points approximation", async () => {
      const { seaport, publicClient, testErc1155, testErc20 } = fixture
      const nftId = 2n
      const operator = seaport.seaportAddress

      await testErc1155.write.mint([offerer, nftId, totalUnits])
      await testErc20.write.mint([firstFulfiller, price])
      await testErc20.write.mint([secondFulfiller, price])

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
        consideration: [
          {
            amount: price,
            token: testErc20.address,
            recipient: offerer,
          },
        ],
      }

      const order = await (await seaport.createOrder(input)).executeAllActions()

      const first = await seaport.fulfillOrder({
        order,
        unitsToFill: 1n,
        account: firstFulfiller,
      })
      for (const action of first.actions) {
        await publicClient.waitForTransactionReceipt({
          hash: await action.transactionMethods.transact(),
        })
      }

      const orderHash = seaport.getOrderHash(order.parameters)
      const status = await seaport.getOrderStatus(orderHash)
      const exactRemaining =
        (price * (status.totalSize - status.totalFilled)) / status.totalSize
      expect(exactRemaining).to.eq(parseEther("6"))

      const { actions } = await seaport.fulfillOrder({
        order,
        account: secondFulfiller,
        exactApproval: true,
      })

      const approvalAction = actions.find(action => action.type === "approval")
      expect(approvalAction, "expected an approval action").to.not.be.undefined
      await publicClient.waitForTransactionReceipt({
        hash: await approvalAction!.transactionMethods.transact(),
      })

      const approvedAmount = await testErc20.read.allowance([
        secondFulfiller,
        operator,
      ])
      expect(approvedAmount).to.eq(exactRemaining)
    })
  },
)
