import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { OrderWithCounter } from "../src/types"
import { getTagFromDomain } from "../src/utils/usecase"
import { OPENSEA_DOMAIN } from "./utils/constants"
import { describeWithFixture } from "./utils/setup"

describeWithFixture("estimateGas on a domain tagged call", fixture => {
  let offerer: Address
  let order: OrderWithCounter

  beforeEach(async () => {
    const { accounts, seaport, testErc721 } = fixture
    ;[offerer] = accounts

    await testErc721.write.mint([offerer, 1n])

    const { executeAllActions } = await seaport.createOrder({
      startTime: 0n,
      offer: [
        {
          itemType: ItemType.ERC721,
          token: testErc721.address,
          identifier: 1n,
        },
      ],
      consideration: [
        {
          amount: parseEther("1"),
          recipient: offerer,
        },
      ],
    })

    order = await executeAllActions()
  })

  it("covers the gas the appended domain tag costs", async () => {
    const { seaport, publicClient } = fixture

    const methods = seaport.validate([order], {
      account: offerer,
      domain: OPENSEA_DOMAIN,
    })

    // The tag rides along on the calldata transact sends, so the estimate has
    // to account for it or it cannot be used as a gas limit.
    const transaction = await methods.buildTransaction()
    expect(transaction.data).to.match(
      new RegExp(`${getTagFromDomain(OPENSEA_DOMAIN).slice(2)}$`),
    )

    const estimate = await methods.estimateGas()
    const receipt = await publicClient.waitForTransactionReceipt({
      hash: await methods.transact(),
    })

    expect(estimate).to.be.gte(receipt.gasUsed)
  })

  it("leaves an untagged call estimating the same as before", async () => {
    const { seaport, publicClient } = fixture

    const methods = seaport.validate([order], { account: offerer })

    const estimate = await methods.estimateGas()
    const receipt = await publicClient.waitForTransactionReceipt({
      hash: await methods.transact(),
    })

    expect(estimate).to.be.gte(receipt.gasUsed)
  })
})
