import { expect } from "chai"
import { parseEther } from "viem"
import { ItemType, MAX_INT } from "../src/constants"
import { generateRandomSalt } from "../src/utils/order"
import { TestERC721OpenZeppelin } from "./utils/artifacts"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "An OpenZeppelin ERC721 token that does not exist",
  fixture => {
    const missingId = 404n

    it("is a balance the offerer lacks when creating an order", async () => {
      const { seaport, accounts, deploy } = fixture
      const [offerer] = accounts
      const token = await deploy(TestERC721OpenZeppelin)

      await expect(
        seaport.createOrder({
          startTime: 0n,
          endTime: MAX_INT,
          salt: generateRandomSalt(),
          offer: [{ itemType: ItemType.ERC721, token, identifier: missingId }],
          consideration: [{ amount: parseEther("10"), recipient: offerer }],
        }),
      ).to.be.rejectedWith(
        "The offerer does not have the amount needed to create or fulfill.",
      )
    })

    it("is a balance the fulfiller lacks when accepting a bid for it", async () => {
      const { seaport, accounts, deploy, testErc20 } = fixture
      const [offerer, fulfiller] = accounts
      const token = await deploy(TestERC721OpenZeppelin)
      await testErc20.write.mint([offerer, parseEther("10")])

      const order = await (
        await seaport.createOrder({
          startTime: 0n,
          endTime: MAX_INT,
          salt: generateRandomSalt(),
          offer: [{ amount: parseEther("10"), token: testErc20.address }],
          consideration: [
            {
              itemType: ItemType.ERC721,
              token,
              identifier: missingId,
              recipient: offerer,
            },
          ],
        })
      ).executeAllActions()

      await expect(
        seaport.fulfillOrder({ order, account: fulfiller }),
      ).to.be.rejectedWith(
        "The fulfiller does not have the balances needed to fulfill.",
      )
    })
  },
)
