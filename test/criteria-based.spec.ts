import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType, MAX_INT } from "../src/constants"
import type {
  CreateOrderInput,
  CurrencyItem,
  OrderWithCounter,
} from "../src/types"
import { MerkleTree } from "../src/utils/merkletree"
import {
  getBalancesForFulfillOrder,
  verifyBalancesAfterFulfill,
} from "./utils/balance"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to buy now or accept an offer for orders with criteria based items",
  fixture => {
    let offerer: Address
    let zone: Address
    let fulfiller: Address

    let standardCreateOrderInput: CreateOrderInput

    const nftId = 1n
    const nftId2 = 2n
    const nftId3 = 3n
    const erc1155Amount = 3n

    beforeEach(async () => {
      const { accounts } = fixture
      ;[offerer, zone, fulfiller] = accounts
    })

    describe("A criteria based ERC721 is to be transferred", () => {
      describe("Collection based trades", () => {
        describe("[Buy now] I want to buy a collection based listing", () => {
          beforeEach(async () => {
            const { testErc721 } = fixture

            await testErc721.write.mint([offerer, nftId])

            standardCreateOrderInput = {
              startTime: 0n,
              offer: [
                {
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  identifiers: [],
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

          it("ERC721 <=> ETH", async () => {
            const { seaport, testErc721 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const { actions } = await seaport.fulfillOrder({
              order,
              offerCriteria: [{ identifier: nftId, proof: [] }],
              account: fulfiller,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action).to.deep.equal({
              type: "exchange",
              transactionMethods: action.transactionMethods,
            })

            const hash = await action.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })

            const ownerOfErc721 = await testErc721.read.ownerOf([nftId])

            expect(ownerOfErc721).to.eq(fulfiller)
          })

          it("ERC721 <=> ERC20", async () => {
            const { seaport, testErc20, testErc721 } = fixture

            // Use ERC20 instead of eth
            const token = testErc20.address
            standardCreateOrderInput = {
              ...standardCreateOrderInput,
              consideration: standardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }

            await testErc20.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const orderStatus = await seaport.getOrderStatus(
              seaport.getOrderHash(order.parameters),
            )

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const { actions } = await seaport.fulfillOrder({
              order,
              offerCriteria: [{ identifier: nftId, proof: [] }],
              account: fulfiller,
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

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const fulfillAction = actions[1]

            expect(fulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: fulfillAction.transactionMethods,
            })

            const hash = await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              orderStatus,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })

            const ownerOfErc721 = await testErc721.read.ownerOf([nftId])

            expect(ownerOfErc721).to.eq(fulfiller)
          })
        })

        describe("[Accept offer] I want to accept a collection based offer", () => {
          beforeEach(async () => {
            const { testErc721, testErc20 } = fixture

            await testErc721.write.mint([fulfiller, nftId])
            await testErc721.write.mint([fulfiller, nftId2])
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
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  identifiers: [],
                  recipient: offerer,
                },
              ],
              // 2.5% fee
              fees: [{ recipient: zone, basisPoints: 250 }],
            }
          })

          it("ERC20 <=> ERC721", async () => {
            const { seaport, testErc721, testErc20 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
              { account: offerer },
            )

            const order = await executeAllActions()

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const { actions } = await seaport.fulfillOrder({
              order,

              considerationCriteria: [{ identifier: nftId, proof: [] }],
              account: fulfiller,
            })

            const approvalAction = actions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc721.address,
              identifierOrCriteria: nftId,
              itemType: ItemType.ERC721_WITH_CRITERIA,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc721.read.isApprovedForAll([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.be.true

            // We also need to approve ERC-20 as we send that out as fees..
            const secondApprovalAction = actions[1]

            expect(secondApprovalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: secondApprovalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await secondApprovalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const fulfillAction = actions[2]

            expect(fulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: fulfillAction.transactionMethods,
            })

            const hash = await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })

            const ownerOfErc721 = await testErc721.read.ownerOf([nftId])

            expect(ownerOfErc721).to.eq(offerer)
          })

          it("ERC20 <=> ERC721 (multiple orders)", async () => {
            const { seaport, testErc721, testErc20 } = fixture

            // Give offerer enough ERC20 to fulfill both orders
            await testErc20.write.mint([offerer, parseEther("10")])

            // Create two collection based offers
            const orders: OrderWithCounter[] = []
            for (let i = 0; i < 2; i++) {
              const { executeAllActions } = await seaport.createOrder(
                standardCreateOrderInput,
                { account: offerer },
              )

              const order = await executeAllActions()
              orders.push(order)
            }

            const [initialFulfillerErc20Balance, initialZoneErc20Balance] =
              await Promise.all([
                testErc20.read.balanceOf([fulfiller]),
                testErc20.read.balanceOf([zone]),
              ])

            const fulfillmentNftIds = [nftId, nftId2]
            const { actions } = await seaport.fulfillOrders({
              fulfillOrderDetails: orders.map((order, i) => ({
                order,
                considerationCriteria: [
                  { identifier: fulfillmentNftIds[i], proof: [] },
                ],
              })),
              account: fulfiller,
            })

            const approvalAction = actions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc721.address,
              identifierOrCriteria: nftId,
              itemType: ItemType.ERC721_WITH_CRITERIA,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc721.read.isApprovedForAll([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.be.true

            // We also need to approve ERC-20 as we send that out as fees..
            const secondApprovalAction = actions[1]

            expect(secondApprovalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: secondApprovalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await secondApprovalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const fulfillAction = actions[2]

            expect(fulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: fulfillAction.transactionMethods,
            })

            const hash = await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash,
              })

            expect(receipt.status).to.eq("success")

            const [finalFulfillerErc20Balance, finalZoneErc20Balance] =
              await Promise.all([
                testErc20.read.balanceOf([fulfiller]),
                testErc20.read.balanceOf([zone]),
              ])
            expect(finalFulfillerErc20Balance).to.eq(
              initialFulfillerErc20Balance +
                parseEther("20") -
                parseEther("0.5"), // 0.5 in fees
            )
            expect(finalZoneErc20Balance).to.eq(
              initialZoneErc20Balance + parseEther("0.5"),
            )

            const [ownerOfNftId1, ownerOfNftId2] = await Promise.all([
              testErc721.read.ownerOf([nftId]),
              testErc721.read.ownerOf([nftId2]),
            ])

            expect(ownerOfNftId1).to.eq(offerer)
            expect(ownerOfNftId2).to.eq(offerer)
          })
        })
      })

      describe("Trait-based trades", () => {
        describe("[Buy now] I want to buy a trait based listing", () => {
          beforeEach(async () => {
            const { testErc721 } = fixture

            await testErc721.write.mint([offerer, nftId])
            await testErc721.write.mint([offerer, nftId2])
            await testErc721.write.mint([offerer, nftId3])

            standardCreateOrderInput = {
              startTime: 0n,
              offer: [
                {
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  // The offerer is willing to sell either token ID 1 or 3, but not 2
                  identifiers: [nftId, nftId3],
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

          it("ERC721 <=> ETH", async () => {
            const { seaport, testErc721 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions: revertedActions } = await seaport.fulfillOrder({
              order,
              offerCriteria: [
                {
                  identifier: nftId2,
                  proof: new MerkleTree([nftId2]).getProof(nftId2),
                },
              ],
              account: fulfiller,
            })

            expect(revertedActions.length).to.eq(1)

            const revertedFulfill = revertedActions[0]

            expect(revertedFulfill).to.deep.equal({
              type: "exchange",
              transactionMethods: revertedFulfill.transactionMethods,
            })

            // Nft with ID 2 was not in the initial set of valid identifiers
            await expect(
              revertedFulfill.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidProof")

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const { actions } = await seaport.fulfillOrder({
              order,

              offerCriteria: [
                {
                  identifier: nftId3,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId3),
                },
              ],
              account: fulfiller,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action).to.deep.equal({
              type: "exchange",
              transactionMethods: action.transactionMethods,
            })

            const hash = await action.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })

            const ownerOfErc721 = await testErc721.read.ownerOf([nftId3])

            expect(ownerOfErc721).to.eq(fulfiller)
          })

          it("ERC721 <=> ETH (custom merkle root)", async () => {
            const { seaport, testErc721 } = fixture

            standardCreateOrderInput.offer = [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                // The offerer is willing to sell either token ID 1 or 3, but not 2
                criteria: new MerkleTree([nftId, nftId3]).getRoot(),
              },
            ]

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions: revertedActions } = await seaport.fulfillOrder({
              order,
              offerCriteria: [
                {
                  identifier: nftId2,
                  proof: new MerkleTree([nftId2]).getProof(nftId2),
                },
              ],
              account: fulfiller,
            })

            expect(revertedActions.length).to.eq(1)

            const revertedFulfill = revertedActions[0]

            expect(revertedFulfill).to.deep.equal({
              type: "exchange",
              transactionMethods: revertedFulfill.transactionMethods,
            })

            // Nft with ID 2 was not in the initial set of valid identifiers
            await expect(
              revertedFulfill.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidProof")

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const { actions } = await seaport.fulfillOrder({
              order,

              offerCriteria: [
                {
                  identifier: nftId3,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId3),
                },
              ],
              account: fulfiller,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action).to.deep.equal({
              type: "exchange",
              transactionMethods: action.transactionMethods,
            })

            const hash = await action.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })

            const ownerOfErc721 = await testErc721.read.ownerOf([nftId3])

            expect(ownerOfErc721).to.eq(fulfiller)
          })

          it("ERC721 <=> ERC20", async () => {
            const { seaport, testErc20, testErc721 } = fixture

            // Use ERC20 instead of eth
            const token = testErc20.address
            standardCreateOrderInput = {
              ...standardCreateOrderInput,
              consideration: standardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }

            await testErc20.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const { actions: revertedActions } = await seaport.fulfillOrder({
              order,

              offerCriteria: [
                {
                  identifier: nftId2,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId2),
                },
              ],
              account: fulfiller,
            })

            expect(revertedActions.length).to.eq(2)

            const approvalAction = revertedActions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const revertedFulfill = revertedActions[1]

            expect(revertedFulfill).to.be.deep.equal({
              type: "exchange",
              transactionMethods: revertedFulfill.transactionMethods,
            })

            await expect(
              revertedFulfill.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidProof")

            const { actions } = await seaport.fulfillOrder({
              order,

              offerCriteria: [
                {
                  identifier: nftId3,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId3),
                },
              ],

              account: fulfiller,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action).to.deep.equal({
              type: "exchange",
              transactionMethods: action.transactionMethods,
            })

            const hash = await action.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })

            const ownerOfErc721 = await testErc721.read.ownerOf([nftId3])

            expect(ownerOfErc721).to.eq(fulfiller)
          })
        })

        describe("[Accept offer] I want to accept a trait based offer", () => {
          beforeEach(async () => {
            const { testErc721, testErc20 } = fixture

            await testErc721.write.mint([fulfiller, nftId])
            await testErc721.write.mint([fulfiller, nftId2])
            await testErc721.write.mint([fulfiller, nftId3])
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
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  identifiers: [nftId, nftId3],
                  recipient: offerer,
                },
              ],
              // 2.5% fee
              fees: [{ recipient: zone, basisPoints: 250 }],
            }
          })

          it("ERC20 <=> ERC721", async () => {
            const { seaport, testErc721, testErc20 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
              { account: offerer },
            )

            const order = await executeAllActions()

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const { actions: revertedActions } = await seaport.fulfillOrder({
              order,
              considerationCriteria: [
                {
                  identifier: nftId2,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId2),
                },
              ],
              account: fulfiller,
            })

            const approvalAction = revertedActions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc721.address,
              identifierOrCriteria: nftId2,
              itemType: ItemType.ERC721_WITH_CRITERIA,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc721.read.isApprovedForAll([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.be.true

            // We also need to approve ERC-20 as we send that out as fees..
            const secondApprovalAction = revertedActions[1]

            expect(secondApprovalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: secondApprovalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await secondApprovalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const revertedFulfillAction = revertedActions[2]

            expect(revertedFulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: revertedFulfillAction.transactionMethods,
            })

            await expect(
              revertedFulfillAction.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidProof")

            const { actions } = await seaport.fulfillOrder({
              order,

              considerationCriteria: [
                {
                  identifier: nftId3,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId3),
                },
              ],

              account: fulfiller,
            })

            const fulfillAction = actions[0]

            const hash = await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })

            const ownerOfErc721 = await testErc721.read.ownerOf([nftId3])

            expect(ownerOfErc721).to.eq(offerer)
          })
        })
      })
    })

    describe("A criteria based ERC1155 is to be transferred", () => {
      describe("Collection based trades", () => {
        describe("[Buy now] I want to buy a collection based listing", () => {
          beforeEach(async () => {
            const { testErc1155 } = fixture

            await testErc1155.write.mint([offerer, nftId, erc1155Amount])

            standardCreateOrderInput = {
              startTime: 0n,
              offer: [
                {
                  itemType: ItemType.ERC1155,
                  token: testErc1155.address,
                  amount: erc1155Amount,
                  identifiers: [],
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
            const { seaport, testErc1155 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions } = await seaport.fulfillOrder({
              order,
              offerCriteria: [{ identifier: nftId, proof: [] }],
              account: fulfiller,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action).to.deep.equal({
              type: "exchange",
              transactionMethods: action.transactionMethods,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await action.transactionMethods.transact(),
            })

            const balanceOfErc1155 = await testErc1155.read.balanceOf([
              fulfiller,
              nftId,
            ])

            expect(balanceOfErc1155).to.eq(erc1155Amount)
          })

          it("ERC1155 <=> ERC20", async () => {
            const { seaport, testErc20, testErc1155 } = fixture

            // Use ERC20 instead of eth
            const token = testErc20.address
            standardCreateOrderInput = {
              ...standardCreateOrderInput,
              consideration: standardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }

            await testErc20.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions } = await seaport.fulfillOrder({
              order,
              offerCriteria: [{ identifier: nftId, proof: [] }],
              account: fulfiller,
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

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const fulfillAction = actions[1]

            expect(fulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: fulfillAction.transactionMethods,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await fulfillAction.transactionMethods.transact(),
            })

            const balanceOfErc1155 = await testErc1155.read.balanceOf([
              fulfiller,
              nftId,
            ])

            expect(balanceOfErc1155).to.eq(erc1155Amount)
          })
        })

        describe("[Accept offer] I want to accept a collection based offer", () => {
          beforeEach(async () => {
            const { testErc1155, testErc20 } = fixture

            await testErc1155.write.mint([fulfiller, nftId, erc1155Amount])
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
                  amount: erc1155Amount,
                  token: testErc1155.address,
                  identifiers: [],
                  recipient: offerer,
                },
              ],
              // 2.5% fee
              fees: [{ recipient: zone, basisPoints: 250 }],
            }
          })

          it("ERC20 <=> ERC721", async () => {
            const { seaport, testErc1155, testErc20 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
              { account: offerer },
            )

            const order = await executeAllActions()

            const { actions } = await seaport.fulfillOrder({
              order,

              considerationCriteria: [{ identifier: nftId, proof: [] }],
              account: fulfiller,
            })

            const approvalAction = actions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc1155.address,
              identifierOrCriteria: nftId,
              itemType: ItemType.ERC1155_WITH_CRITERIA,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc1155.read.isApprovedForAll([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.be.true

            // We also need to approve ERC-20 as we send that out as fees..
            const secondApprovalAction = actions[1]

            expect(secondApprovalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: secondApprovalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await secondApprovalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const fulfillAction = actions[2]

            expect(fulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: fulfillAction.transactionMethods,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await fulfillAction.transactionMethods.transact(),
            })

            const balanceOfErc1155 = await testErc1155.read.balanceOf([
              offerer,
              nftId,
            ])

            expect(balanceOfErc1155).to.eq(erc1155Amount)
          })
        })
      })

      describe("Trait-based trades", () => {
        describe("[Buy now] I want to buy a trait based listing", () => {
          beforeEach(async () => {
            const { testErc1155 } = fixture

            await testErc1155.write.mint([offerer, nftId, erc1155Amount])
            await testErc1155.write.mint([offerer, nftId2, erc1155Amount])
            await testErc1155.write.mint([offerer, nftId3, erc1155Amount])

            standardCreateOrderInput = {
              startTime: 0n,
              offer: [
                {
                  itemType: ItemType.ERC1155,
                  token: testErc1155.address,
                  // The offerer is willing to sell either token ID 1 or 3, but not 2
                  identifiers: [nftId, nftId3],
                  amount: erc1155Amount,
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
            const { seaport, testErc1155 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions: revertedActions } = await seaport.fulfillOrder({
              order,
              offerCriteria: [
                {
                  identifier: nftId2,
                  proof: new MerkleTree([nftId2]).getProof(nftId2),
                },
              ],
              account: fulfiller,
            })

            expect(revertedActions.length).to.eq(1)

            const revertedFulfill = revertedActions[0]

            expect(revertedFulfill).to.deep.equal({
              type: "exchange",
              transactionMethods: revertedFulfill.transactionMethods,
            })

            // Nft with ID 2 was not in the initial set of valid identifiers
            await expect(
              revertedFulfill.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidProof")

            const { actions } = await seaport.fulfillOrder({
              order,

              offerCriteria: [
                {
                  identifier: nftId3,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId3),
                },
              ],
              account: fulfiller,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action).to.deep.equal({
              type: "exchange",
              transactionMethods: action.transactionMethods,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await action.transactionMethods.transact(),
            })

            const balanceOfErc1155 = await testErc1155.read.balanceOf([
              fulfiller,
              nftId3,
            ])

            expect(balanceOfErc1155).to.eq(erc1155Amount)
          })

          it("ERC1155 <=> ERC20", async () => {
            const { seaport, testErc20, testErc1155 } = fixture

            // Use ERC20 instead of eth
            const token = testErc20.address
            standardCreateOrderInput = {
              ...standardCreateOrderInput,
              consideration: standardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }

            await testErc20.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions: revertedActions } = await seaport.fulfillOrder({
              order,

              offerCriteria: [
                {
                  identifier: nftId2,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId2),
                },
              ],
              account: fulfiller,
            })

            expect(revertedActions.length).to.eq(2)

            const approvalAction = revertedActions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const revertedFulfill = revertedActions[1]

            expect(revertedFulfill).to.be.deep.equal({
              type: "exchange",
              transactionMethods: revertedFulfill.transactionMethods,
            })

            await expect(
              revertedFulfill.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidProof")

            const { actions } = await seaport.fulfillOrder({
              order,

              offerCriteria: [
                {
                  identifier: nftId3,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId3),
                },
              ],

              account: fulfiller,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action).to.deep.equal({
              type: "exchange",
              transactionMethods: action.transactionMethods,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await action.transactionMethods.transact(),
            })

            const balanceOfErc1155 = await testErc1155.read.balanceOf([
              fulfiller,
              nftId3,
            ])

            expect(balanceOfErc1155).to.eq(erc1155Amount)
          })

          it("ERC1155 <=> ERC20 (custom merkle root)", async () => {
            const { seaport, testErc20, testErc1155 } = fixture

            // Use ERC20 instead of eth
            const token = testErc20.address
            standardCreateOrderInput = {
              ...standardCreateOrderInput,
              consideration: standardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
              offer: [
                {
                  itemType: ItemType.ERC1155,
                  token: testErc1155.address,
                  // The offerer is willing to sell either token ID 1 or 3, but not 2
                  criteria: new MerkleTree([nftId, nftId3]).getRoot(),
                  amount: erc1155Amount,
                },
              ],
            }

            await testErc20.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions: revertedActions } = await seaport.fulfillOrder({
              order,

              offerCriteria: [
                {
                  identifier: nftId2,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId2),
                },
              ],
              account: fulfiller,
            })

            expect(revertedActions.length).to.eq(2)

            const approvalAction = revertedActions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const revertedFulfill = revertedActions[1]

            expect(revertedFulfill).to.be.deep.equal({
              type: "exchange",
              transactionMethods: revertedFulfill.transactionMethods,
            })

            await expect(
              revertedFulfill.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidProof")

            const { actions } = await seaport.fulfillOrder({
              order,

              offerCriteria: [
                {
                  identifier: nftId3,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId3),
                },
              ],

              account: fulfiller,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action).to.deep.equal({
              type: "exchange",
              transactionMethods: action.transactionMethods,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await action.transactionMethods.transact(),
            })

            const balanceOfErc1155 = await testErc1155.read.balanceOf([
              fulfiller,
              nftId3,
            ])

            expect(balanceOfErc1155).to.eq(erc1155Amount)
          })
        })

        describe("[Accept offer] I want to accept a trait based offer", () => {
          beforeEach(async () => {
            const { testErc1155, testErc20 } = fixture

            await testErc1155.write.mint([fulfiller, nftId, erc1155Amount])
            await testErc1155.write.mint([fulfiller, nftId2, erc1155Amount])
            await testErc1155.write.mint([fulfiller, nftId3, erc1155Amount])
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
                  identifiers: [nftId, nftId3],
                  recipient: offerer,
                  amount: erc1155Amount,
                },
              ],
              // 2.5% fee
              fees: [{ recipient: zone, basisPoints: 250 }],
            }
          })

          it("ERC20 <=> ERC1155", async () => {
            const { seaport, testErc1155, testErc20 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
              { account: offerer },
            )

            const order = await executeAllActions()

            const { actions: revertedActions } = await seaport.fulfillOrder({
              order,
              considerationCriteria: [
                {
                  identifier: nftId2,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId2),
                },
              ],
              account: fulfiller,
            })

            const approvalAction = revertedActions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc1155.address,
              identifierOrCriteria: nftId2,
              itemType: ItemType.ERC1155_WITH_CRITERIA,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await approvalAction.transactionMethods.transact(),
            })

            expect(
              await testErc1155.read.isApprovedForAll([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.be.true

            // We also need to approve ERC-20 as we send that out as fees..
            const secondApprovalAction = revertedActions[1]

            expect(secondApprovalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: secondApprovalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await secondApprovalAction.transactionMethods.transact(),
            })

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const revertedFulfillAction = revertedActions[2]

            expect(revertedFulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: revertedFulfillAction.transactionMethods,
            })

            await expect(
              revertedFulfillAction.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidProof")

            const { actions } = await seaport.fulfillOrder({
              order,

              considerationCriteria: [
                {
                  identifier: nftId3,
                  proof: new MerkleTree([nftId, nftId3]).getProof(nftId3),
                },
              ],

              account: fulfiller,
            })

            const fulfillAction = actions[0]

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await fulfillAction.transactionMethods.transact(),
            })

            const balanceOfErc1155 = await testErc1155.read.balanceOf([
              offerer,
              nftId3,
            ])

            expect(balanceOfErc1155).to.eq(erc1155Amount)
          })
        })
      })
    })

    describe("A criteria based ERC721 to criteria based ERC1155 swap", () => {
      describe("Collection based swaps", () => {
        beforeEach(async () => {
          const { testErc721, testErc1155 } = fixture

          await testErc721.write.mint([offerer, nftId])
          await testErc1155.write.mint([fulfiller, nftId2, erc1155Amount])

          standardCreateOrderInput = {
            startTime: 0n,
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifiers: [],
              },
            ],
            consideration: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                amount: erc1155Amount,
                identifiers: [],
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC721 <=> ERC1155", async () => {
          const { seaport, testErc721, testErc1155 } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          const { actions } = await seaport.fulfillOrder({
            order,
            offerCriteria: [{ identifier: nftId, proof: [] }],
            considerationCriteria: [{ identifier: nftId2, proof: [] }],
            account: fulfiller,
          })

          expect(actions.length).to.eq(2)

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc1155.address,
            identifierOrCriteria: nftId2,
            itemType: ItemType.ERC1155_WITH_CRITERIA,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await fixture.publicClient.waitForTransactionReceipt({
            hash: await approvalAction.transactionMethods.transact(),
          })

          const fulfillAction = actions[1]

          expect(fulfillAction).to.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          await fixture.publicClient.waitForTransactionReceipt({
            hash: await fulfillAction.transactionMethods.transact(),
          })

          const balanceOfErc1155 = await testErc1155.read.balanceOf([
            offerer,
            nftId2,
          ])

          expect(balanceOfErc1155).to.eq(erc1155Amount)

          const ownerOfErc721 = await testErc721.read.ownerOf([nftId])

          expect(ownerOfErc721).to.eq(fulfiller)
        })
      })

      describe("Trait-based swaps", () => {
        beforeEach(async () => {
          const { testErc721, testErc1155 } = fixture

          await testErc721.write.mint([fulfiller, nftId])
          await testErc721.write.mint([fulfiller, nftId2])
          await testErc721.write.mint([fulfiller, nftId3])
          await testErc1155.write.mint([offerer, nftId, erc1155Amount])
          await testErc1155.write.mint([offerer, nftId2, erc1155Amount])
          await testErc1155.write.mint([offerer, nftId3, erc1155Amount])

          standardCreateOrderInput = {
            startTime: 0n,
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifiers: [nftId, nftId3],
                amount: erc1155Amount,
              },
            ],
            consideration: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifiers: [nftId2, nftId3],
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC1155 <=> ERC721", async () => {
          const { seaport, testErc721, testErc1155 } = fixture

          const { executeAllActions } = await seaport.createOrder(
            standardCreateOrderInput,
          )

          const order = await executeAllActions()

          const { actions: revertedActions } = await seaport.fulfillOrder({
            order,
            offerCriteria: [
              {
                identifier: nftId2,
                proof: new MerkleTree([nftId2]).getProof(nftId2),
              },
            ],
            considerationCriteria: [
              {
                identifier: nftId2,
                proof: new MerkleTree([nftId2, nftId3]).getProof(nftId2),
              },
            ],
            account: fulfiller,
          })

          expect(revertedActions.length).to.eq(2)

          const approvalAction = revertedActions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc721.address,
            identifierOrCriteria: nftId2,
            itemType: ItemType.ERC721_WITH_CRITERIA,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await fixture.publicClient.waitForTransactionReceipt({
            hash: await approvalAction.transactionMethods.transact(),
          })

          const revertedFulfill = revertedActions[1]

          expect(revertedFulfill).to.deep.equal({
            type: "exchange",
            transactionMethods: revertedFulfill.transactionMethods,
          })

          // Nft with ID 2 was not in the initial set of valid identifiers in the offer
          await expect(
            revertedFulfill.transactionMethods.transact(),
          ).to.be.revertedWithCustomError("InvalidProof")

          const { actions } = await seaport.fulfillOrder({
            order,
            offerCriteria: [
              {
                identifier: nftId,
                proof: new MerkleTree([nftId, nftId3]).getProof(nftId),
              },
            ],
            considerationCriteria: [
              {
                identifier: nftId2,
                proof: new MerkleTree([nftId2, nftId3]).getProof(nftId2),
              },
            ],
            account: fulfiller,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          await fixture.publicClient.waitForTransactionReceipt({
            hash: await action.transactionMethods.transact(),
          })

          const balanceOfErc1155 = await testErc1155.read.balanceOf([
            fulfiller,
            nftId,
          ])

          expect(balanceOfErc1155).to.eq(erc1155Amount)

          const ownerOfErc721 = await testErc721.read.ownerOf([nftId2])

          expect(ownerOfErc721).to.eq(offerer)
        })
      })
    })
  },
)
