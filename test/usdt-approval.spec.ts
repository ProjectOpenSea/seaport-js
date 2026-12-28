import { expect } from "chai"
import { type Address, decodeFunctionData, getContract } from "viem"
import { erc20Abi } from "../src/abi"
import { ItemType, MAX_INT } from "../src/constants"
import type {
  ApprovalAction,
  CreateBulkOrdersAction,
  CreateOrderAction,
  CreateOrderInput,
  ExchangeAction,
} from "../src/types"
import { TestERC20USDT } from "./utils/artifacts"
import { describeWithFixture } from "./utils/setup"

const USDT_ADDRESS = "0xdAC17F958D2ee523a2206206994597C13D831ec7"

// USDT's approve reverts when it would change a non-zero allowance to another
// non-zero one, so an allowance that is too low has to go through zero.
describeWithFixture("Approving USDT over an existing allowance", fixture => {
  const price = 100n
  const leftover = 40n
  const nftId = 1n

  let buyer: Address
  let seller: Address
  let operator: Address

  const usdt = () =>
    getContract({
      address: USDT_ADDRESS,
      abi: TestERC20USDT.abi,
      client: { public: fixture.publicClient, wallet: fixture.walletClient },
    })

  const usdtAllowance = () => usdt().read.allowance([buyer, operator])

  /** The amount each ERC20 approval action approves, in order. */
  const approvedAmounts = (
    actions: readonly (
      | ApprovalAction
      | CreateOrderAction
      | CreateBulkOrdersAction
      | ExchangeAction
    )[],
  ) =>
    actions
      .filter(action => action.type === "approval")
      .map(({ transactionMethods }) => {
        const { args } = decodeFunctionData({
          abi: erc20Abi,
          data: transactionMethods.buildTransaction().data,
        })
        return args[1]
      })

  const offerFor = (identifier: bigint, token: Address): CreateOrderInput => ({
    startTime: 0n,
    offer: [{ token, amount: price }],
    consideration: [
      {
        itemType: ItemType.ERC721,
        token: fixture.testErc721.address,
        identifier,
      },
    ],
  })

  beforeEach(async () => {
    const { accounts, deploy, publicClient, testClient, testErc721 } = fixture
    ;[buyer, seller] = accounts
    operator = fixture.seaportContract.address

    await testClient.setCode({
      address: USDT_ADDRESS,
      bytecode: (await publicClient.getCode({
        address: await deploy(TestERC20USDT),
      })) as `0x${string}`,
    })
    await usdt().write.mint([buyer, price * 2n])
    await testErc721.write.mint([seller, nftId])
  })

  for (const exactApproval of [true, false]) {
    describe(`exactApproval: ${exactApproval}`, () => {
      const approvedFor = (amount: bigint) => (exactApproval ? amount : MAX_INT)

      it("creates an offer that can be filled", async () => {
        const { seaport, testErc721 } = fixture
        await usdt().write.approve([operator, leftover])

        const { actions, executeAllActions } = await seaport.createOrder(
          offerFor(nftId, USDT_ADDRESS),
          { exactApproval },
        )
        const order = await executeAllActions()

        expect(await usdtAllowance()).to.eq(approvedFor(price))
        expect(approvedAmounts(actions)).to.deep.eq([0n, approvedFor(price)])

        await (
          await seaport.fulfillOrder({ order, account: seller })
        ).executeAllActions()
        expect(await testErc721.read.ownerOf([nftId])).to.eq(buyer)
        expect(await usdt().read.balanceOf([seller])).to.eq(price)
      })

      it("creates bulk offers with the batch total approved", async () => {
        // Enough for either offer, but not for both.
        await usdt().write.approve([operator, price])

        const { actions, executeAllActions } =
          await fixture.seaport.createBulkOrders(
            [offerFor(nftId, USDT_ADDRESS), offerFor(2n, USDT_ADDRESS)],
            { exactApproval },
          )
        await executeAllActions()

        expect(await usdtAllowance()).to.eq(approvedFor(price * 2n))
        expect(approvedAmounts(actions)).to.deep.eq([
          0n,
          approvedFor(price * 2n),
        ])
      })

      for (const method of ["fulfillOrder", "fulfillOrders"] as const) {
        it(`buys a listing priced in USDT with ${method}`, async () => {
          const { seaport, testErc721 } = fixture
          const order = await (
            await seaport.createOrder(
              {
                startTime: 0n,
                offer: [
                  {
                    itemType: ItemType.ERC721,
                    token: testErc721.address,
                    identifier: nftId,
                  },
                ],
                consideration: [{ token: USDT_ADDRESS, amount: price }],
              },
              { account: seller },
            )
          ).executeAllActions()
          await usdt().write.approve([operator, leftover])

          const { actions, executeAllActions } =
            method === "fulfillOrder"
              ? await seaport.fulfillOrder({ order, exactApproval })
              : await seaport.fulfillOrders({
                  fulfillOrderDetails: [{ order }],
                  exactApproval,
                })
          await executeAllActions()

          expect(approvedAmounts(actions)).to.deep.eq([0n, approvedFor(price)])
          expect(await testErc721.read.ownerOf([nftId])).to.eq(buyer)
          expect(await usdt().read.balanceOf([seller])).to.eq(price)
        })
      }
    })
  }

  it("sends one approval when there is no allowance to reset", async () => {
    const { actions, executeAllActions } = await fixture.seaport.createOrder(
      offerFor(nftId, USDT_ADDRESS),
      { exactApproval: true },
    )
    await executeAllActions()

    expect(approvedAmounts(actions)).to.deep.eq([price])
    expect(await usdtAllowance()).to.eq(price)
  })

  it("sends no approval when the allowance is enough", async () => {
    await usdt().write.approve([operator, price])

    const { actions } = await fixture.seaport.createOrder(
      offerFor(nftId, USDT_ADDRESS),
    )

    expect(approvedAmounts(actions)).to.deep.eq([])
  })

  it("sends one approval over an existing allowance of another ERC20", async () => {
    const { seaport, testErc20 } = fixture
    await testErc20.write.mint([buyer, price])
    await testErc20.write.approve([operator, leftover])

    const { actions, executeAllActions } = await seaport.createOrder(
      offerFor(nftId, testErc20.address),
      { exactApproval: true },
    )
    await executeAllActions()

    expect(approvedAmounts(actions)).to.deep.eq([price])
    expect(await testErc20.read.allowance([buyer, operator])).to.eq(price)
  })
})
