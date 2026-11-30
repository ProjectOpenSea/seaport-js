import { expect } from "chai"
import {
  type Address,
  decodeFunctionData,
  getContract,
  isAddressEqual,
  parseEther,
  parseUnits,
} from "viem"
import { seaportAbi } from "../src/abi"
import { ItemType, MAX_INT, OrderType } from "../src/constants"
import type {
  CreateOrderInput,
  CurrencyItem,
  TransactionAction,
} from "../src/types"
import { TestERC1155 } from "./utils/artifacts"
import {
  getBalancesForFulfillOrder,
  verifyBalancesAfterFulfill,
} from "./utils/balance"
import { OPENSEA_DOMAIN, OPENSEA_DOMAIN_TAG } from "./utils/constants"
import { describeWithFixture, type Fixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to buy now or accept an offer partially",
  fixture => {
    let offerer: Address
    let zone: Address
    let fulfiller: Address

    let standardCreateOrderInput: CreateOrderInput
    let secondTestErc1155: Fixture["testErc1155"]

    const nftId = 1n

    /** Sends the action, checks the OpenSea domain tag on its calldata, and waits for it. */
    const transactWithDomainTag = async (action: TransactionAction) => {
      const { publicClient } = fixture
      const hash = await action.transactionMethods.transact()
      const { input } = await publicClient.getTransaction({ hash })
      expect(input.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)
      return publicClient.waitForTransactionReceipt({ hash })
    }

    beforeEach(async () => {
      const { accounts, deploy, publicClient, walletClient } = fixture
      ;[offerer, zone, fulfiller] = accounts

      secondTestErc1155 = getContract({
        address: await deploy(TestERC1155),
        abi: TestERC1155.abi,
        client: { public: publicClient, wallet: walletClient },
      })
    })

    describe("An ERC1155 is partially transferred", () => {
      describe("[Buy now] I want to partially buy an ERC1155", () => {
        beforeEach(async () => {
          const { testErc1155 } = fixture

          // Mint 10 ERC1155s to offerer
          await testErc1155.write.mint([offerer, nftId, 10n])

          standardCreateOrderInput = {
            startTime: 0n,
            allowPartialFills: true,

            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                amount: 10n,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("10"),
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC1155 <=> ETH", async () => {
          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(8n)
          expect(fulfillerErc1155Balance).eq(2n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 2n,
            orderStatus,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })
        })

        it("rejects a zero unitsToFill written as a number or bigint instead of filling the whole order", async () => {
          const { seaport } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )
          const order = await executeAllActions()
          const account = fulfiller

          // unitsToFill is typed bigint; the number case stands in for an
          // untyped JavaScript caller.
          for (const unitsToFill of [0, 0n] as const) {
            await expect(
              // @ts-expect-error number is not a valid unitsToFill
              seaport.fulfillOrder({ order, unitsToFill, account }),
            ).to.be.rejectedWith("Units to fill must be greater than 0")

            await expect(
              seaport.fulfillOrders({
                // @ts-expect-error number is not a valid unitsToFill
                fulfillOrderDetails: [{ order, unitsToFill }],
                account,
              }),
            ).to.be.rejectedWith("Units to fill must be greater than 0")
          }
        })

        it("rejects a zero unitsToFill written as a string, as before", async () => {
          const { seaport } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )
          const order = await executeAllActions()
          const account = fulfiller

          // unitsToFill is typed bigint; the string stands in for an untyped
          // JavaScript caller.
          await expect(
            // @ts-expect-error string is not a valid unitsToFill
            seaport.fulfillOrder({ order, unitsToFill: "0", account }),
          ).to.be.rejectedWith("Units to fill must be greater than 0")

          await expect(
            seaport.fulfillOrders({
              // @ts-expect-error string is not a valid unitsToFill
              fulfillOrderDetails: [{ order, unitsToFill: "0" }],
              account,
            }),
          ).to.be.rejectedWith("Units to fill must be greater than 0")
        })

        it("ERC1155 <=> ETH adjust tips correctly", async () => {
          // Note: For simplicity in this test, tips are returned to the fulfiller.
          const tips = [
            {
              amount: parseEther("1"),
              recipient: fulfiller,
            },
          ]
          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
            tips,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const { value } = await action.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 2 ETH for tokens and 0.2 ETH for tips, totaling 2.2 ETH.
          expect(value).to.eq(parseEther("2.2"))

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(8n)
          expect(fulfillerErc1155Balance).eq(2n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 2n,
            orderStatus,
            fulfillerAddress: fulfiller,
            fulfillReceipt: receipt,
            publicClient,
          })
        })

        it("ERC1155 <=> ETH without tips using fulfillOrders without explicit unitsToFill qty", async () => {
          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              {
                order,
              },
            ],
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const { value } = await action.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 10 ETH for tokens.
          expect(value).to.eq(parseEther("10"))

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(0n)
          expect(fulfillerErc1155Balance).eq(10n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            orderStatus,
            fulfillerAddress: fulfiller,
            fulfillReceipt: receipt,
            publicClient,
          })
        })

        it("ERC1155 <=> ETH adjust tips correctly using fulfillOrders", async () => {
          const tips = [
            {
              amount: parseEther("1"),
              recipient: fulfiller,
            },
          ]
          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              {
                order,
                unitsToFill: 2n,
                tips,
              },
            ],
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const { value } = await action.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 2 ETH for tokens and 0.2 ETH for tips, totaling 2.2 ETH.
          expect(value).to.eq(parseEther("2.2"))

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(8n)
          expect(fulfillerErc1155Balance).eq(2n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 2n,
            orderStatus,
            fulfillerAddress: fulfiller,
            fulfillReceipt: receipt,
            publicClient,
          })
        })

        it("ERC1155 <=> ETH with tips using fulfillOrders without explicit unitsToFill qty", async () => {
          const tips = [
            {
              amount: parseEther("1"),
              recipient: fulfiller,
            },
          ]
          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              {
                order,
                tips,
              },
            ],
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const { value } = await action.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 10 ETH for tokens and 1 ETH for tips, totaling 11 ETH.
          expect(value).to.eq(parseEther("11"))

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(0n)
          expect(fulfillerErc1155Balance).eq(10n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            orderStatus,
            fulfillerAddress: fulfiller,
            fulfillReceipt: receipt,
            publicClient,
          })
        })

        it("ERC1155 <=> ETH adjust tips correctly with low denomination", async () => {
          // Note: For simplicity in this test, tips are returned to the fulfiller.
          const totalTips = 2n // 2 wei
          const totalPrice = 10n // 10 wei
          const offerAmount = 2n // 2 tokens (ERC1155)

          const tips = [
            {
              amount: totalTips,
              recipient: fulfiller,
            },
          ]

          const { seaport, testErc1155, publicClient } = fixture

          standardCreateOrderInput.offer = [
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              amount: offerAmount,
              identifier: nftId,
            },
          ]

          standardCreateOrderInput.consideration = [
            {
              amount: totalPrice,
              recipient: offerer,
            },
          ]

          // since denominations are very low, we need to remove the fees in this test
          delete standardCreateOrderInput.fees

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 1n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
            tips,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const { value } = await action.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction when denominations are very low.
          // The expected total is 5 wei for tokens and 1 wei for tips, totaling 6 wei.
          expect(value).to.eq(6n)

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(9n)
          expect(fulfillerErc1155Balance).eq(1n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 1n,
            orderStatus,
            fulfillerAddress: fulfiller,
            fulfillReceipt: receipt,
            publicClient,
          })
        })

        it("ERC1155 <=> ETH doesn't fail due to rounding error", async () => {
          const { seaport, testErc1155, publicClient } = fixture

          // broke out key params to make testing different values easier:
          const unitsForSale = 3n
          // a unit sale price with a precision up to 12 decimals seems to work in combination with *any* fee (for tokens with 18 decimals).
          // if *no* fees are involved, 18 decimals may work fine. in-between your mileage may vary, depending on the value of `basisPoints`.
          const pricePerUnit = "3.1415926535897"
          const basisPoints = 247

          // maker creates partially fillable listing with amount of 3
          standardCreateOrderInput.offer = [
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              amount: unitsForSale,
              identifier: nftId,
            },
          ]

          // calculate total price (price per unit * units for sale) and fees
          standardCreateOrderInput.consideration = [
            {
              amount: parseEther(pricePerUnit) * unitsForSale,
              recipient: offerer,
            },
          ]
          standardCreateOrderInput.fees = [{ recipient: zone, basisPoints }]

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          // taker tries to buy 2 of the items
          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const hash = await action.transactionMethods.transact()
          await publicClient.waitForTransactionReceipt({ hash })

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(8n)
          expect(fulfillerErc1155Balance).eq(2n)
        })

        it("ERC1155 <=> ERC20", async () => {
          const { seaport, testErc20, testErc1155, publicClient } = fixture

          // Use ERC20 instead of eth
          const token = testErc20.address
          standardCreateOrderInput = {
            ...standardCreateOrderInput,
            consideration: standardCreateOrderInput.consideration.map(item => ({
              ...item,
              token,
            })),
          }

          await testErc20.write.mint([
            fulfiller,
            (standardCreateOrderInput.consideration[0] as CurrencyItem).amount,
          ])

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(2)

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await publicClient.waitForTransactionReceipt({
            hash: await approvalAction.transactionMethods.transact(),
          })

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[1]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const receipt = await transactWithDomainTag(fulfillAction)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(8n)
          expect(fulfillerErc1155Balance).eq(2n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 2n,
            orderStatus,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })
        })

        it("ERC1155 <=> ERC20 include tips correctly", async () => {
          const { seaport, testErc20, testErc1155, publicClient } = fixture

          // Note: For simplicity in this test, tips are returned to the fulfiller.
          const tips = [
            {
              amount: parseEther("1"),
              recipient: fulfiller,
              token: testErc20.address,
            },
          ]

          // Use ERC20 instead of eth
          const token = testErc20.address
          standardCreateOrderInput = {
            ...standardCreateOrderInput,
            consideration: standardCreateOrderInput.consideration.map(item => ({
              ...item,
              token,
            })),
          }

          await testErc20.write.mint([
            fulfiller,
            (standardCreateOrderInput.consideration[0] as CurrencyItem).amount,
          ])

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
            tips,
          })

          expect(actions.length).to.eq(2)

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await publicClient.waitForTransactionReceipt({
            hash: await approvalAction.transactionMethods.transact(),
          })

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[1]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const { data } =
            await fulfillAction.transactionMethods.buildTransaction()

          const decoded = decodeFunctionData({ abi: seaportAbi, data })
          if (decoded.functionName !== "fulfillAdvancedOrder") {
            expect.fail(
              `expected fulfillAdvancedOrder, got ${decoded.functionName}`,
            )
          }
          const considerations = decoded.args[0].parameters.consideration
          expect(considerations.length).to.eq(3)

          const tipConsideration = considerations.find(
            consideration =>
              isAddressEqual(consideration.recipient, tips[0].recipient) &&
              isAddressEqual(consideration.token, tips[0].token) &&
              consideration.startAmount === tips[0].amount,
          )
          // This test verifies that the tip consideration exists.
          // Tip considerations will be adjusted correctly by the seaport protocol.
          expect(tipConsideration).to.exist

          const receipt = await transactWithDomainTag(fulfillAction)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(8n)
          expect(fulfillerErc1155Balance).eq(2n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 2n,
            orderStatus,
            fulfillerAddress: fulfiller,
            fulfillReceipt: receipt,
            publicClient,
          })
        })

        it("ERC1155 <=> ERC20 (6 decimals) doesn't fail due to rounding error", async () => {
          const { seaport, testErc20USDC, testErc1155, publicClient } = fixture

          // broke out key params to make testing different values easier:
          const unitsForSale = 3n
          // for tokens with 6 decimals, the unit sale price needs to be restricted to a precision of up to two decimals only (!),
          // to ensure broader compatibility with fees.
          const pricePerUnit = "5.17"
          const basisPoints = 243

          // maker creates partially fillable listing with amount of 3
          standardCreateOrderInput.offer = [
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              amount: unitsForSale,
              identifier: nftId,
            },
          ]

          // calculate total price (price per unit * units for sale) and fees
          standardCreateOrderInput.consideration = [
            {
              // USDC (ERC20 w/ 6 decimals)
              amount: parseUnits(pricePerUnit, 6) * unitsForSale,
              recipient: offerer,
              token: testErc20USDC.address,
            },
          ]
          standardCreateOrderInput.fees = [{ recipient: zone, basisPoints }]

          await testErc20USDC.write.mint([
            fulfiller,
            (standardCreateOrderInput.consideration[0] as CurrencyItem).amount *
              2n,
          ])

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(2)

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc20USDC.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await publicClient.waitForTransactionReceipt({
            hash: await approvalAction.transactionMethods.transact(),
          })

          expect(
            await testErc20USDC.read.allowance([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[1]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const receipt = await transactWithDomainTag(fulfillAction)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(8n)
          expect(fulfillerErc1155Balance).eq(2n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 2n,
            orderStatus,
            fulfillerAddress: fulfiller,
            fulfillReceipt: receipt,
            publicClient,
          })
        })
      })

      describe("[Buy now] I want to partially buy an ERC1155 twice", () => {
        beforeEach(async () => {
          const { testErc1155 } = fixture

          // Mint 100 ERC1155s to offerer
          await testErc1155.write.mint([offerer, nftId, 100n])

          standardCreateOrderInput = {
            startTime: 0n,
            allowPartialFills: true,

            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                amount: 100n,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("100"),
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC1155 <=> ETH", async () => {
          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 50n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const { value } = await action.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 50 ETH for tokens.
          expect(value).to.eq(parseEther("50"))

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(50n)
          expect(fulfillerErc1155Balance).eq(50n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 50n,
            orderStatus,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })

          // Fulfill the order again for another 7 units
          const { actions: actions2 } = await seaport.fulfillOrder({
            order,
            unitsToFill: 7n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions2.length).to.eq(1)

          const action2 = actions2[0]

          expect(action2).to.deep.equal({
            type: "exchange",
            transactionMethods: action2.transactionMethods,
          })

          const { value: value2 } =
            await action2.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 7 ETH for tokens.
          expect(value2).to.eq(parseEther("7"))

          await transactWithDomainTag(action2)

          const offererErc1155Balance2 = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance2 = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance2).eq(43n)
          expect(fulfillerErc1155Balance2).eq(57n)
        })

        it("ERC1155 <=> ETH without tips using fulfillOrders without explicit unitsToFill qty", async () => {
          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              {
                order,
                unitsToFill: 50n,
              },
            ],
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const { value } = await action.transactionMethods.buildTransaction()
          expect(value).to.eq(parseEther("50"))

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(50n)
          expect(fulfillerErc1155Balance).eq(50n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 50n,
            orderStatus,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })

          // Fulfill the order again without explicit `unitsToFill` qty
          // Remaining order should be filled - 50 units are remaining and should all be filled for this test
          const { actions: actions2 } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              {
                order,
              },
            ],
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions2.length).to.eq(1)

          const action2 = actions2[0]

          expect(action2).to.deep.equal({
            type: "exchange",
            transactionMethods: action2.transactionMethods,
          })

          const { value: value2 } =
            await action.transactionMethods.buildTransaction()
          expect(value2).to.eq(parseEther("50"))

          await transactWithDomainTag(action2)

          const offererErc1155Balance2 = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance2 = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance2).eq(0n)
          expect(fulfillerErc1155Balance2).eq(100n)
        })

        it("ERC1155 <=> ETH with tips using fulfillOrders", async () => {
          const tips = [
            {
              amount: parseEther("1"),
              recipient: fulfiller,
            },
          ]

          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              {
                order,
                unitsToFill: 50n,
                tips,
              },
            ],
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const { value } = await action.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 50 ETH for tokens and 0.5 ETH for tips, totaling 50.5 ETH.
          expect(value).to.eq(parseEther("50.5"))

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(50n)
          expect(fulfillerErc1155Balance).eq(50n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 50n,
            orderStatus,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })

          // Fulfill the order again for another 7 units
          const { actions: actions2 } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              {
                order,
                unitsToFill: 7n,
                tips,
              },
            ],
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions2.length).to.eq(1)

          const action2 = actions2[0]

          expect(action2).to.deep.equal({
            type: "exchange",
            transactionMethods: action2.transactionMethods,
          })

          const { value: value2 } =
            await action2.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 7 ETH for tokens and 0.07 ETH for tips, totaling 7.07 ETH.
          expect(value2).to.eq(parseEther("7.07"))

          await transactWithDomainTag(action2)

          const offererErc1155Balance2 = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance2 = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance2).eq(43n)
          expect(fulfillerErc1155Balance2).eq(57n)
        })

        it("ERC1155 <=> ETH with tips using fulfillOrders without explicit unitsToFill qty", async () => {
          const tips = [
            {
              amount: parseEther("1"),
              recipient: fulfiller,
            },
          ]

          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              {
                order,
                unitsToFill: 50n,
                tips,
              },
            ],
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const { value } = await action.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 50 ETH for tokens and 0.5 ETH for tips, totaling 50.5 ETH.
          expect(value).to.eq(parseEther("50.5"))

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(50n)
          expect(fulfillerErc1155Balance).eq(50n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 50n,
            orderStatus,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })

          // Fulfill the order again without explicit `unitsToFill` qty
          // Remaining order should be filled - 50 units are remaining and should all be filled for this test
          const { actions: actions2 } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              {
                order,
                tips,
              },
            ],
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions2.length).to.eq(1)

          const action2 = actions2[0]

          expect(action2).to.deep.equal({
            type: "exchange",
            transactionMethods: action2.transactionMethods,
          })

          const { value: value2 } =
            await action2.transactionMethods.buildTransaction()

          // This test verifies that the tips are adjusted correctly in the transaction.
          // The expected total is 50 ETH for tokens and 0.5 ETH for tips, totaling 50.5 ETH.
          expect(value2).to.eq(parseEther("50.5"))

          await transactWithDomainTag(action2)

          const offererErc1155Balance2 = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance2 = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance2).eq(0n)
          expect(fulfillerErc1155Balance2).eq(100n)
        })
      })

      describe("[Buy now] I want to tip on a partial buy of an ERC1155", () => {
        // Seaport scales every tip by the fill fraction and reverts with
        // InexactFraction when it does not divide evenly. 3 units for 9 ETH
        // fill in thirds, so a 0.01 ETH tip cannot be scaled to any partial
        // fill of this order while a 0.03 ETH tip can.
        const inexactTips = () => [
          {
            amount: parseEther("0.01"),
            recipient: zone,
          },
        ]

        beforeEach(async () => {
          const { testErc1155 } = fixture

          await testErc1155.write.mint([offerer, nftId, 3n])

          standardCreateOrderInput = {
            startTime: 0n,
            allowPartialFills: true,
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                amount: 3n,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("9"),
                recipient: offerer,
              },
            ],
          }
        })

        it("rejects a tip a unitsToFill fill cannot scale exactly instead of building a fill that reverts", async () => {
          const { seaport } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )
          const order = await executeAllActions()
          const account = fulfiller
          const tips = inexactTips()

          await expect(
            seaport.fulfillOrder({
              order,
              unitsToFill: 1n,
              tips,
              account,
            }),
          ).to.be.rejectedWith("Use a tip amount that is a multiple of 3")

          await expect(
            seaport.fulfillOrders({
              fulfillOrderDetails: [{ order, unitsToFill: 1n, tips }],
              account,
            }),
          ).to.be.rejectedWith("Use a tip amount that is a multiple of 3")
        })

        it("rejects a tip the rest of a partially filled order cannot scale exactly", async () => {
          const { seaport, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )
          const order = await executeAllActions()

          // Another buyer takes one of the three units first.
          const firstFill = await seaport.fulfillOrder({
            order,
            unitsToFill: 1n,
            account: zone,
          })
          await publicClient.waitForTransactionReceipt({
            hash: await firstFill.executeAllActions(),
          })

          const account = fulfiller
          const tips = inexactTips()

          await expect(
            seaport.fulfillOrder({ order, tips, account }),
          ).to.be.rejectedWith("Use a tip amount that is a multiple of 3")

          await expect(
            seaport.fulfillOrders({
              fulfillOrderDetails: [{ order, tips }],
              account,
            }),
          ).to.be.rejectedWith("Use a tip amount that is a multiple of 3")
        })

        it("still fills with a tip that scales exactly", async () => {
          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )
          const order = await executeAllActions()
          const tipRecipient = zone
          const tipRecipientBalanceBefore = await publicClient.getBalance({
            address: tipRecipient,
          })

          const { executeAllActions: fulfill } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            tips: [
              {
                amount: parseEther("0.03"),
                recipient: tipRecipient,
              },
            ],
            account: fulfiller,
          })
          await publicClient.waitForTransactionReceipt({
            hash: await fulfill(),
          })

          expect(await testErc1155.read.balanceOf([fulfiller, nftId])).eq(2n)
          expect(
            (await publicClient.getBalance({ address: tipRecipient })) -
              tipRecipientBalanceBefore,
          ).eq(parseEther("0.02"))
        })
      })

      describe("[Accept offer] I want to accept a partial offer for my ERC1155", () => {
        beforeEach(async () => {
          const { testErc20, testErc1155 } = fixture

          // Mint 10 ERC1155s to fulfiller
          await testErc1155.write.mint([fulfiller, nftId, 10n])

          await testErc20.write.mint([offerer, parseEther("10")])

          standardCreateOrderInput = {
            startTime: 0n,
            allowPartialFills: true,

            offer: [
              {
                amount: parseEther("10"),
                token: testErc20.address,
              },
            ],
            consideration: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId,
                amount: 10n,
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC20 <=> ERC1155", async () => {
          const { seaport, testErc1155, testErc20, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
            { account: offerer },
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc1155.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC1155,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await publicClient.waitForTransactionReceipt({
            hash: await approvalAction.transactionMethods.transact(),
          })

          expect(
            await testErc1155.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          // We also need to approve ERC-20 as we send that out as fees..
          const second = actions[1]

          expect(second).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: second.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await publicClient.waitForTransactionReceipt({
            hash: await second.transactionMethods.transact(),
          })

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[2]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const receipt = await transactWithDomainTag(fulfillAction)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            orderStatus,
            unitsToFill: 2n,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(offererErc1155Balance).eq(2n)
          expect(fulfillerErc1155Balance).eq(8n)

          // Double check nft balances
        })
      })
    })

    describe("Multiple ERC1155s are partially transferred", () => {
      describe("[Buy now] I want to partially buy two separate ERC1155s", () => {
        beforeEach(async () => {
          const { testErc1155 } = fixture

          // Mint 10 and 5 ERC1155s to offerer
          await testErc1155.write.mint([offerer, nftId, 10n])
          await secondTestErc1155.write.mint([offerer, nftId, 5n])

          standardCreateOrderInput = {
            startTime: 0n,
            allowPartialFills: true,

            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                amount: 10n,
                identifier: nftId,
              },
              {
                itemType: ItemType.ERC1155,
                token: secondTestErc1155.address,
                amount: 5n,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("10"),
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC1155 + ERC1155 <=> ETH", async () => {
          const { seaport, testErc1155, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const receipt = await transactWithDomainTag(action)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const offererSecondErc1155Balance =
            await secondTestErc1155.read.balanceOf([offerer, nftId])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          const fulfillerSecondErc1155Balance =
            await secondTestErc1155.read.balanceOf([fulfiller, nftId])

          expect(offererErc1155Balance).eq(6n)
          expect(offererSecondErc1155Balance).eq(3n)
          expect(fulfillerErc1155Balance).eq(4n)
          expect(fulfillerSecondErc1155Balance).eq(2n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 2n,
            orderStatus,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })
        })

        it("ERC1155 + ERC1155 <=> ERC20", async () => {
          const { seaport, testErc20, testErc1155, publicClient } = fixture

          // Use ERC20 instead of eth
          const token = testErc20.address
          standardCreateOrderInput = {
            ...standardCreateOrderInput,
            consideration: standardCreateOrderInput.consideration.map(item => ({
              ...item,
              token,
            })),
          }

          await testErc20.write.mint([
            fulfiller,
            (standardCreateOrderInput.consideration[0] as CurrencyItem).amount,
          ])

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          expect(actions.length).to.eq(2)

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await publicClient.waitForTransactionReceipt({
            hash: await approvalAction.transactionMethods.transact(),
          })

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[1]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const receipt = await transactWithDomainTag(fulfillAction)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const offererSecondErc1155Balance =
            await secondTestErc1155.read.balanceOf([offerer, nftId])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          const fulfillerSecondErc1155Balance =
            await secondTestErc1155.read.balanceOf([fulfiller, nftId])

          expect(offererErc1155Balance).eq(6n)
          expect(offererSecondErc1155Balance).eq(3n)
          expect(fulfillerErc1155Balance).eq(4n)
          expect(fulfillerSecondErc1155Balance).eq(2n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            unitsToFill: 2n,
            orderStatus,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })
        })
      })

      describe("[Accept offer] I want to accept a partial offer for my ERC1155", () => {
        beforeEach(async () => {
          const { testErc20, testErc1155 } = fixture

          // Mint 10 ERC1155s to fulfiller
          await testErc1155.write.mint([fulfiller, nftId, 10n])
          await secondTestErc1155.write.mint([fulfiller, nftId, 5n])

          await testErc20.write.mint([offerer, parseEther("10")])

          standardCreateOrderInput = {
            startTime: 0n,
            allowPartialFills: true,

            offer: [
              {
                amount: parseEther("10"),
                token: testErc20.address,
              },
            ],
            consideration: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId,
                amount: 10n,
                recipient: offerer,
              },
              {
                itemType: ItemType.ERC1155,
                token: secondTestErc1155.address,
                identifier: nftId,
                amount: 5n,
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC20 <=> ERC1155 + ERC1155", async () => {
          const { seaport, testErc1155, testErc20, publicClient } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
            { account: offerer },
          )

          const order = await executeAllActions()

          expect(order.parameters.orderType).eq(OrderType.PARTIAL_OPEN)

          const orderStatus = await seaport.getOrderStatus(
            seaport.getOrderHash(order.parameters),
          )

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(publicClient, order, fulfiller)

          const { actions } = await seaport.fulfillOrder({
            order,
            unitsToFill: 2n,
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc1155.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC1155,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await publicClient.waitForTransactionReceipt({
            hash: await approvalAction.transactionMethods.transact(),
          })

          expect(
            await testErc1155.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          const secondApprovalAction = actions[1]

          expect(secondApprovalAction).to.deep.equal({
            type: "approval",
            token: secondTestErc1155.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC1155,
            transactionMethods: secondApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await publicClient.waitForTransactionReceipt({
            hash: await secondApprovalAction.transactionMethods.transact(),
          })

          expect(
            await secondTestErc1155.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          // We also need to approve ERC-20 as we send that out as fees..
          const second = actions[2]

          expect(second).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: second.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await publicClient.waitForTransactionReceipt({
            hash: await second.transactionMethods.transact(),
          })

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[3]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const receipt = await transactWithDomainTag(fulfillAction)

          const offererErc1155Balance = await testErc1155.read.balanceOf([
            offerer,
            nftId,
          ])

          const offererSecondErc1155Balance =
            await secondTestErc1155.read.balanceOf([offerer, nftId])

          const fulfillerErc1155Balance = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          const fulfillerSecondErc1155Balance =
            await secondTestErc1155.read.balanceOf([fulfiller, nftId])

          expect(offererErc1155Balance).eq(4n)
          expect(offererSecondErc1155Balance).eq(2n)
          expect(fulfillerErc1155Balance).eq(6n)
          expect(fulfillerSecondErc1155Balance).eq(3n)

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            orderStatus,
            unitsToFill: 2n,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient,
          })

          // Double check nft balances
        })
      })
    })
  },
)
