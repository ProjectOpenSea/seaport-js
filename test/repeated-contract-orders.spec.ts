import { expect } from "chai"
import { type Address, parseEther, zeroAddress, zeroHash } from "viem"
import { ItemType, MAX_INT, OrderType } from "../src/constants"
import { SeaportError } from "../src/errors"
import type { OrderWithCounter } from "../src/types"
import { TestContractOfferer } from "./utils/artifacts"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to fill the same contract order more than once in a batch",
  fixture => {
    const price = parseEther("1")
    const amount = 4n
    const identifier = 7n

    let fulfiller: Address
    let contractOfferer: Address

    beforeEach(async () => {
      fulfiller = fixture.accounts[1]
      contractOfferer = await fixture.deploy(TestContractOfferer)
    })

    // Sells `amount` of an ERC1155 the offerer mints during each fill. The
    // price is in the native token when `token` is left out.
    const contractOrder = (token: Address = zeroAddress): OrderWithCounter => ({
      parameters: {
        offerer: contractOfferer,
        zone: zeroAddress,
        zoneHash: zeroHash,
        startTime: 0n,
        endTime: MAX_INT,
        orderType: OrderType.CONTRACT,
        offer: [
          {
            itemType: ItemType.ERC1155,
            token: fixture.testErc1155.address,
            identifierOrCriteria: identifier,
            startAmount: amount,
            endAmount: amount,
          },
        ],
        consideration: [
          {
            itemType: token === zeroAddress ? ItemType.NATIVE : ItemType.ERC20,
            token,
            identifierOrCriteria: 0n,
            startAmount: price,
            endAmount: price,
            recipient: contractOfferer,
          },
        ],
        totalOriginalConsiderationItems: 1n,
        salt: 0n,
        conduitKey: zeroHash,
        counter: 0n,
      },
      signature: "0x",
    })

    const fulfill = (orders: OrderWithCounter[], exactApproval = false) =>
      fixture.seaport.fulfillOrders({
        fulfillOrderDetails: orders.map(order => ({ order })),
        account: fulfiller,
        exactApproval,
      })

    const send = async ({
      executeAllActions,
    }: Awaited<ReturnType<typeof fulfill>>) => {
      const receipt = await fixture.publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })
      expect(receipt.status).to.eq("success")
    }

    const received = () =>
      fixture.testErc1155.read.balanceOf([fulfiller, identifier])

    const nativeBalance = () =>
      fixture.publicClient.getBalance({ address: contractOfferer })

    it("sends the native value of every entry", async () => {
      const order = contractOrder()
      await send(await fulfill([order, order]))

      expect(await received()).to.eq(amount * 2n)
      expect(await nativeBalance()).to.eq(price * 2n)
    })

    it("approves the ERC20 total of every entry with exactApproval", async () => {
      const { testErc20 } = fixture
      await testErc20.write.mint([fulfiller, price * 2n])
      const order = contractOrder(testErc20.address)
      await send(await fulfill([order, order], true))

      expect(await received()).to.eq(amount * 2n)
      expect(await testErc20.read.balanceOf([contractOfferer])).to.eq(
        price * 2n,
      )
    })

    it("refuses a fulfiller who can pay for one entry but not for both", async () => {
      const { testErc20 } = fixture
      await testErc20.write.mint([fulfiller, price * 2n - 1n])
      const order = contractOrder(testErc20.address)
      const error = await fulfill([order, order]).then(
        () => undefined,
        (e: unknown) => e,
      )

      expect(error, "expected fulfillOrders to refuse").to.be.instanceOf(
        SeaportError,
      )
      expect((error as SeaportError).code).to.eq(
        "FULFILLER_INSUFFICIENT_BALANCE",
      )
    })

    it("sends the value of one fill for a single entry", async () => {
      await send(await fulfill([contractOrder()]))

      expect(await received()).to.eq(amount)
      expect(await nativeBalance()).to.eq(price)
    })
  },
)
