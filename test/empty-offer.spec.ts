import { expect } from "chai"
import { decodeFunctionData, parseEther } from "viem"
import { seaportAbi } from "../src/abi"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to fulfill an order with no offer items",
  fixture => {
    it("pays the consideration through the standard fulfill path", async () => {
      const { seaport, publicClient, accounts } = fixture
      const [offerer, , fulfiller] = accounts
      const payment = parseEther("1")

      const order = await (
        await seaport.createOrder({
          startTime: 0n,
          offer: [],
          consideration: [{ amount: payment, recipient: offerer }],
        })
      ).executeAllActions()

      const { actions } = await seaport.fulfillOrder({
        order,
        account: fulfiller,
      })

      expect(actions).to.have.length(1)
      const action = actions[0]
      expect(action.type).to.eq("exchange")

      const transaction = await action.transactionMethods.buildTransaction()
      const { functionName } = decodeFunctionData({
        abi: seaportAbi,
        data: transaction.data,
      })
      expect(functionName).to.eq("fulfillOrder")

      const offererBalanceBefore = await publicClient.getBalance({
        address: offerer,
      })

      await publicClient.waitForTransactionReceipt({
        hash: await action.transactionMethods.transact(),
      })

      const offererBalanceAfter = await publicClient.getBalance({
        address: offerer,
      })
      expect(offererBalanceAfter - offererBalanceBefore).to.eq(payment)
    })
  },
)
