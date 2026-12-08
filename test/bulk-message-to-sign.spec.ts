import { expect } from "chai"
import { parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { CreateBulkOrdersAction } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture("Bulk order message to sign", fixture => {
  it("serializes the bulk order as EIP-712 typed data with its domain types", async () => {
    const { seaport, testErc721, accounts } = fixture
    const [offerer] = accounts
    await testErc721.write.mint([offerer, 1n])

    const { actions } = await seaport.createBulkOrders([
      {
        startTime: 0n,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: 1n,
          },
        ],
        consideration: [{ amount: parseEther("1"), recipient: offerer }],
      },
    ])
    const action = actions[actions.length - 1] as CreateBulkOrdersAction
    const message = JSON.parse(await action.getMessageToSign())

    expect(message.primaryType).to.eq("BulkOrder")
    expect(message.types).to.have.property("EIP712Domain")
    expect(message.domain.verifyingContract.toLowerCase()).to.eq(
      fixture.seaportContract.address.toLowerCase(),
    )
    const domainFields = message.types.EIP712Domain.map(
      (field: { name: string }) => field.name,
    )
    expect(domainFields).to.include.members([
      "name",
      "version",
      "chainId",
      "verifyingContract",
    ])
  })
})
