import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType, MAX_INT } from "../src/constants"
import type { CreateOrderInput, CurrencyItem } from "../src/types"
import { getTransactionMethods } from "../src/utils/usecase"
import {
  getBalancesForFulfillOrder,
  verifyBalancesAfterFulfill,
} from "./utils/balance"
import {
  constructPrivateListingCounterOrder,
  getPrivateListingFulfillments,
} from "./utils/examples/privateListings"
import { describeWithFixture } from "./utils/setup"

describeWithFixture("As a user I want to match an order", fixture => {
  let offerer: Address
  let zone: Address
  let privateListingRecipient: Address
  let privateListingCreateOrderInput: CreateOrderInput
  const nftId = 1n
  const erc1155Amount = 3n
  const erc1155ListingQuantity = 1n

  beforeEach(async () => {
    ;[offerer, zone, privateListingRecipient] = fixture.accounts
  })

  describe("A single ERC721 is to be transferred", () => {
    describe("[Buy now] I want to buy a single ERC721 private listing", () => {
      beforeEach(async () => {
        const { testErc721 } = fixture

        await testErc721.write.mint([offerer, nftId])

        privateListingCreateOrderInput = {
          startTime: 0n,
          offer: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
            },
          ],
          consideration: [
            {
              amount: parseEther("10"),
              recipient: offerer,
            },
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
              recipient: privateListingRecipient,
            },
          ],
          // 2.5% fee
          fees: [{ recipient: zone, basisPoints: 250 }],
        }
      })

      describe("with ETH", () => {
        it("ERC721 <=> ETH", async () => {
          const { seaport } = fixture

          const { executeAllActions } = await seaport.createOrder(
            privateListingCreateOrderInput,
            { account: offerer },
          )

          const order = await executeAllActions()

          const counterOrder = constructPrivateListingCounterOrder(
            order,
            privateListingRecipient,
          )
          const fulfillments = getPrivateListingFulfillments(order)

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(
              fixture.publicClient,
              order,
              privateListingRecipient,
            )

          const hash = await seaport
            .matchOrders({
              orders: [order, counterOrder],
              fulfillments,
              overrides: {
                value: counterOrder.parameters.offer[0].startAmount,
              },
              account: privateListingRecipient,
            })
            .transact()

          const receipt = await fixture.publicClient.waitForTransactionReceipt({
            hash,
          })

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            fulfillerAddress: privateListingRecipient,

            fulfillReceipt: receipt,
            publicClient: fixture.publicClient,
          })
        })

        it("throws when no value override is provided for ETH orders", async () => {
          const { seaport } = fixture

          const { executeAllActions } = await seaport.createOrder(
            privateListingCreateOrderInput,
            { account: offerer },
          )

          const order = await executeAllActions()

          const recipientAddress = privateListingRecipient
          const counterOrder = constructPrivateListingCounterOrder(
            order,
            recipientAddress,
          )
          const fulfillments = getPrivateListingFulfillments(order)

          expect(() =>
            seaport.matchOrders({
              orders: [order, counterOrder],
              fulfillments,
              account: recipientAddress,
            }),
          ).to.throw(
            "Orders contain native ETH items but no `value` was provided",
          )
        })

        it("does not throw when value is explicitly 0n for ETH orders", async () => {
          const { seaport } = fixture

          const { executeAllActions } = await seaport.createOrder(
            privateListingCreateOrderInput,
            { account: offerer },
          )

          const order = await executeAllActions()

          const recipientAddress = privateListingRecipient
          const counterOrder = constructPrivateListingCounterOrder(
            order,
            recipientAddress,
          )
          const fulfillments = getPrivateListingFulfillments(order)

          // Regression: !overrides?.value treats 0n as falsy and incorrectly
          // throws. overrides?.value == null must be used instead.
          expect(() =>
            seaport.matchOrders({
              orders: [order, counterOrder],
              fulfillments,
              overrides: { value: 0n },
              account: recipientAddress,
            }),
          ).not.to.throw()
        })

        it("does not throw when value is explicitly 0n for ETH orders (matchAdvancedOrders)", async () => {
          const { seaport } = fixture

          const { executeAllActions } = await seaport.createOrder(
            privateListingCreateOrderInput,
            { account: offerer },
          )

          const order = await executeAllActions()

          const recipientAddress = privateListingRecipient
          const counterOrder = constructPrivateListingCounterOrder(
            order,
            recipientAddress,
          )
          const fulfillments = getPrivateListingFulfillments(order)

          // Regression: same falsy-0n bug exists in matchAdvancedOrders via
          // the shared _validateMatchOrdersNativeValue helper.
          expect(() =>
            seaport.matchAdvancedOrders({
              orders: [
                { ...order, numerator: 1n, denominator: 1n, extraData: "0x" },
                {
                  ...counterOrder,
                  numerator: 1n,
                  denominator: 1n,
                  extraData: "0x",
                },
              ],
              criteriaResolvers: [],
              fulfillments,
              recipient: recipientAddress,
              overrides: { value: 0n },
              account: recipientAddress,
            }),
          ).not.to.throw()
        })
      })

      describe("with ERC20", () => {
        beforeEach(async () => {
          const { testErc20 } = fixture

          // Use ERC20 instead of eth
          privateListingCreateOrderInput = {
            ...privateListingCreateOrderInput,
            consideration: [
              {
                ...privateListingCreateOrderInput.consideration[0],
                token: testErc20.address,
              },
              ...privateListingCreateOrderInput.consideration.slice(1),
            ],
          }
          await testErc20.write.mint([
            privateListingRecipient,
            (privateListingCreateOrderInput.consideration[0] as CurrencyItem)
              .amount,
          ])
        })

        it("ERC721 <=> ERC20", async () => {
          const { seaport, testErc20 } = fixture

          const { executeAllActions } = await seaport.createOrder(
            privateListingCreateOrderInput,
            { account: offerer },
          )

          const order = await executeAllActions()

          const counterOrder = constructPrivateListingCounterOrder(
            order,
            privateListingRecipient,
          )
          const fulfillments = getPrivateListingFulfillments(order)

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(
              fixture.publicClient,
              order,
              privateListingRecipient,
            )

          await getTransactionMethods({
            clients: {
              publicClient: fixture.publicClient,
              walletClient: fixture.walletClient,
            },
            account: privateListingRecipient,
            address: testErc20.address,
            abi: testErc20.abi,
            functionName: "approve",
            args: [seaport.seaportAddress, MAX_INT],
          }).transact()
          expect(
            await testErc20.read.allowance([
              privateListingRecipient,
              seaport.seaportAddress,
            ]),
          ).to.eq(MAX_INT)

          const hash = await seaport
            .matchOrders({
              orders: [order, counterOrder],
              fulfillments,
              account: privateListingRecipient,
            })
            .transact()

          const receipt = await fixture.publicClient.waitForTransactionReceipt({
            hash,
          })

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            fulfillerAddress: privateListingRecipient,

            fulfillReceipt: receipt,
            publicClient: fixture.publicClient,
          })
        })
      })
    })
  })

  describe("A single ERC1155 is to be transferred", () => {
    describe("[Buy now] I want to buy a single ERC1155 private listing", () => {
      beforeEach(async () => {
        const { testErc1155 } = fixture

        await testErc1155.write.mint([offerer, nftId, erc1155Amount])

        privateListingCreateOrderInput = {
          startTime: 0n,
          offer: [
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              identifier: nftId,
              amount: erc1155ListingQuantity,
            },
          ],
          consideration: [
            {
              amount: parseEther("10"),
              recipient: offerer,
            },
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              identifier: nftId,
              recipient: privateListingRecipient,
              amount: erc1155ListingQuantity,
            },
          ],
          // 2.5% fee
          fees: [{ recipient: zone, basisPoints: 250 }],
        }
      })

      describe("with ETH", () => {
        it("ERC1155 <=> ETH", async () => {
          const { seaport } = fixture

          const { executeAllActions } = await seaport.createOrder(
            privateListingCreateOrderInput,
            { account: offerer },
          )

          const order = await executeAllActions()

          const counterOrder = constructPrivateListingCounterOrder(
            order,
            privateListingRecipient,
          )
          const fulfillments = getPrivateListingFulfillments(order)

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(
              fixture.publicClient,
              order,
              privateListingRecipient,
            )

          const hash = await seaport
            .matchOrders({
              orders: [order, counterOrder],
              fulfillments,
              overrides: {
                value: counterOrder.parameters.offer[0].startAmount,
              },
              account: privateListingRecipient,
            })
            .transact()

          const receipt = await fixture.publicClient.waitForTransactionReceipt({
            hash,
          })

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            fulfillerAddress: privateListingRecipient,

            fulfillReceipt: receipt,
            publicClient: fixture.publicClient,
          })
        })
      })

      describe("with ERC20", () => {
        beforeEach(async () => {
          const { testErc20 } = fixture

          // Use ERC20 instead of eth
          privateListingCreateOrderInput = {
            ...privateListingCreateOrderInput,
            consideration: [
              {
                ...privateListingCreateOrderInput.consideration[0],
                token: testErc20.address,
              },
              ...privateListingCreateOrderInput.consideration.slice(1),
            ],
          }
          await testErc20.write.mint([
            privateListingRecipient,
            (privateListingCreateOrderInput.consideration[0] as CurrencyItem)
              .amount,
          ])
        })

        it("ERC1155 <=> ERC20", async () => {
          const { seaport, testErc20 } = fixture

          const { executeAllActions } = await seaport.createOrder(
            privateListingCreateOrderInput,
            { account: offerer },
          )

          const order = await executeAllActions()

          const counterOrder = constructPrivateListingCounterOrder(
            order,
            privateListingRecipient,
          )
          const fulfillments = getPrivateListingFulfillments(order)

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(
              fixture.publicClient,
              order,
              privateListingRecipient,
            )

          await getTransactionMethods({
            clients: {
              publicClient: fixture.publicClient,
              walletClient: fixture.walletClient,
            },
            account: privateListingRecipient,
            address: testErc20.address,
            abi: testErc20.abi,
            functionName: "approve",
            args: [seaport.seaportAddress, MAX_INT],
          }).transact()
          expect(
            await testErc20.read.allowance([
              privateListingRecipient,
              seaport.seaportAddress,
            ]),
          ).to.eq(MAX_INT)

          const hash = await seaport
            .matchOrders({
              orders: [order, counterOrder],
              fulfillments,
              account: privateListingRecipient,
            })
            .transact()

          const receipt = await fixture.publicClient.waitForTransactionReceipt({
            hash,
          })

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            fulfillerAddress: privateListingRecipient,

            fulfillReceipt: receipt,
            publicClient: fixture.publicClient,
          })
        })
      })
    })
  })
})
