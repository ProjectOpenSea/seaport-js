import { expect } from "chai"
import {
  type Address,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  parseEther,
} from "viem"
import { ItemType } from "../src/constants"
import type { OrderWithCounter, TransactionMethods } from "../src/types"
import { describeWithFixture } from "./utils/setup"

// The README promises that a Seaport revert is thrown as viem's
// ContractFunctionExecutionError whose ContractFunctionRevertedError cause
// names the Seaport error. The node reports a revert from eth_call as a
// CallExecutionError and from eth_estimateGas as an EstimateGasExecutionError,
// so simulate and estimateGas each convert it. transact is already covered by
// the specs that send a reverting fill.
describeWithFixture("Seaport reverts from transaction methods", fixture => {
  let offerer: Address
  let stranger: Address
  let order: OrderWithCounter

  beforeEach(async () => {
    const { accounts, seaport, testErc721 } = fixture
    ;[offerer, , stranger] = accounts

    await testErc721.write.mint([offerer, 1n])

    order = await (
      await seaport.createOrder({
        startTime: 0n,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: 1n,
          },
        ],
        consideration: [{ amount: parseEther("1"), recipient: offerer }],
      })
    ).executeAllActions()
  })

  // Only the offerer or the order's zone may cancel an order, so Seaport
  // reverts with CannotCancelOrder when anyone else tries.
  const cancelByStranger = (): TransactionMethods<unknown> =>
    fixture.seaport.cancelOrders([order.parameters], { account: stranger })

  const expectDecodedRevert = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => expect.fail("expected the call to revert"),
      (e: unknown) => e,
    )

    expect(error).to.be.instanceOf(ContractFunctionExecutionError)
    const execution = error as ContractFunctionExecutionError
    expect(execution.functionName).to.eq("cancel")
    expect(execution.cause).to.be.instanceOf(ContractFunctionRevertedError)
    expect(
      (execution.cause as ContractFunctionRevertedError).data?.errorName,
    ).to.eq("CannotCancelOrder")
  }

  it("names the Seaport error a reverting simulate hits", async () => {
    await expectDecodedRevert(cancelByStranger().simulate())
  })

  it("names the Seaport error a reverting estimateGas hits", async () => {
    await expectDecodedRevert(cancelByStranger().estimateGas())
  })

  it("lets the offerer simulate, estimate and send the same cancel", async () => {
    const { seaport, publicClient } = fixture
    const methods = seaport.cancelOrders([order.parameters], {
      account: offerer,
    })

    expect(await methods.simulate()).to.eq(true)
    expect(await methods.estimateGas()).to.be.gt(0n)
    const receipt = await publicClient.waitForTransactionReceipt({
      hash: await methods.transact(),
    })
    expect(receipt.status).to.eq("success")
  })
})
