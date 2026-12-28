import { expect } from "chai"
import { type Address, decodeFunctionData, parseEther } from "viem"
import { seaportAbi } from "../src/abi"
import { ItemType, MAX_INT } from "../src/constants"
import type { CreateOrderInput, CurrencyItem } from "../src/types"
import {
  getBalancesForFulfillOrder,
  verifyBalancesAfterFulfill,
} from "./utils/balance"
import { OPENSEA_DOMAIN, OVERRIDE_GAS_LIMIT } from "./utils/constants"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to buy now or accept an offer",
  fixture => {
    let offerer: Address
    let zone: Address
    let fulfiller: Address
    let standardCreateOrderInput: CreateOrderInput
    const nftId = 1n
    const erc1155Amount = 3n

    beforeEach(async () => {
      ;[offerer, zone, fulfiller] = fixture.accounts
    })

    describe("A single ERC721 is to be transferred", () => {
      describe("[Buy now] I want to buy a single ERC721", () => {
        beforeEach(async () => {
          const { testErc721 } = fixture

          await testErc721.write.mint([offerer, nftId])

          standardCreateOrderInput = {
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
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        describe("with ETH", () => {
          it("ERC721 <=> ETH", async () => {
            const { seaport } = fixture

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

            await expect(
              seaport.fulfillOrder({
                // @ts-expect-error a JS caller can still pass an empty signature
                order: { ...order, signature: "" },
              }),
            ).to.be.rejectedWith("Order is missing signature")

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action.type).eq("exchange")

            const transaction = await action.transactionMethods.transact()
            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })

          it("ERC721 <=> ETH (already validated order)", async () => {
            const { seaport } = fixture
            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            // Remove signature
            order.signature = "0x"

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            const action = actions[0]

            // Should revert because signature is empty
            await expect(
              action.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidSignature")

            await seaport.validate([order], { account: offerer }).transact()

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const transaction = await action.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })
        })

        describe("with ERC20", () => {
          beforeEach(async () => {
            const { testErc20 } = fixture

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
            testErc20.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])
          })

          it("ERC721 <=> ERC20", async () => {
            const { seaport, testErc20 } = fixture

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
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
              overrides: { gas: BigInt(OVERRIDE_GAS_LIMIT) },
            })

            const approvalAction = actions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await approvalAction.transactionMethods.transact()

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

            const transaction =
              await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })

            expect(
              (await fixture.publicClient.getTransaction({ hash: transaction }))
                .gas,
            ).equal(BigInt(OVERRIDE_GAS_LIMIT))
          })

          it("ERC721 <=> ERC20 (already validated order)", async () => {
            const { seaport, testErc20 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            // Remove signature
            order.signature = "0x"

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const revertedUseCase = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            const actions = revertedUseCase.actions

            const approvalAction = actions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await approvalAction.transactionMethods.transact()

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

            await expect(
              fulfillAction.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidSignature")

            await seaport.validate([order], { account: offerer }).transact()

            const transaction =
              await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })
        })
      })

      describe("[Accept offer] I want to accept an offer for my single ERC721", () => {
        beforeEach(async () => {
          const { testErc721, testErc20 } = fixture

          await testErc721.write.mint([fulfiller, nftId])
          await testErc20.write.mint([offerer, parseEther("10")])

          standardCreateOrderInput = {
            startTime: 0n,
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
                identifier: nftId,
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("fulfills an ERC20 bid with its rebate before the NFT", async () => {
          const { seaport, publicClient, testErc20, testErc721 } = fixture
          const rebate = parseEther("1")
          const order = await (
            await seaport.createOrder(
              {
                ...standardCreateOrderInput,
                fees: [],
                consideration: [
                  {
                    token: testErc20.address,
                    amount: rebate,
                    recipient: offerer,
                  },
                  ...standardCreateOrderInput.consideration,
                ],
              },
              { account: offerer },
            )
          ).executeAllActions()

          const { actions, executeAllActions } = await seaport.fulfillOrder({
            order,
            account: fulfiller,
          })

          const action = actions[actions.length - 1]
          expect(action.type).to.eq("exchange")
          const transaction = await action.transactionMethods.buildTransaction()
          expect(
            decodeFunctionData({ abi: seaportAbi, data: transaction.data })
              .functionName,
          ).to.eq("fulfillOrder")

          const receipt = await publicClient.waitForTransactionReceipt({
            hash: await executeAllActions(),
          })
          expect(receipt.status).to.eq("success")
          expect(await testErc721.read.ownerOf([nftId])).to.eq(offerer)
          expect(await testErc20.read.balanceOf([offerer])).to.eq(rebate)
          expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
            parseEther("10") - rebate,
          )
        })

        it("ERC20 <=> ERC721", async () => {
          const { seaport, testErc721 } = fixture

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
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc721.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC721,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await approvalAction.transactionMethods.transact()

          expect(
            await testErc721.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          const fulfillAction = actions[1]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const transaction = await fulfillAction.transactionMethods.transact()

          const receipt = await fixture.publicClient.waitForTransactionReceipt({
            hash: transaction,
          })

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient: fixture.publicClient,
          })
        })
      })
    })

    describe("A single ERC1155 is to be transferred", () => {
      describe("[Buy now] I want to buy a single ERC1155", () => {
        beforeEach(async () => {
          const { testErc1155 } = fixture

          await testErc1155.write.mint([offerer, nftId, erc1155Amount])

          standardCreateOrderInput = {
            startTime: 0n,
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId,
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

        describe("with ETH", () => {
          it("ERC1155 <=> ETH", async () => {
            const { seaport } = fixture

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
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            const fulfillAction = actions[0]

            expect(fulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: fulfillAction.transactionMethods,
            })

            const transaction =
              await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })

          it("ERC1155 <=> ETH (already validated order)", async () => {
            const { seaport } = fixture
            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            // Remove signature
            order.signature = "0x"

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            const fulfillAction = actions[0]

            // Should revert because signature is empty
            await expect(
              fulfillAction.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidSignature")

            await seaport.validate([order], { account: offerer }).transact()

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            expect(fulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: fulfillAction.transactionMethods,
            })

            const transaction =
              await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })
        })

        describe("with ERC20", () => {
          beforeEach(async () => {
            const { testErc20 } = fixture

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
            testErc20.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])
          })

          it("ERC1155 <=> ERC20", async () => {
            const { seaport, testErc20 } = fixture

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
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            const approvalAction = actions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await approvalAction.transactionMethods.transact()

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

            const transaction =
              await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })

          it("ERC1155 <=> ERC20 (already validated order)", async () => {
            const { seaport, testErc20 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            // Remove signature
            order.signature = "0x"

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            const approvalAction = actions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc20.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await approvalAction.transactionMethods.transact()

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const fulfillAction = actions[1]

            await expect(
              fulfillAction.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidSignature")

            await seaport.validate([order], { account: offerer }).transact()

            expect(fulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: fulfillAction.transactionMethods,
            })

            const transaction =
              await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })
        })
      })

      describe("[Accept offer] I want to accept an offer for my single ERC1155", () => {
        beforeEach(async () => {
          const { testErc1155, seaportContract, testErc20 } = fixture

          await testErc1155.write.mint([fulfiller, nftId, erc1155Amount])
          await testErc20.write.mint([offerer, parseEther("10")])

          // Approving offerer amount for convenience
          await testErc20.write.approve([seaportContract.address, MAX_INT], {
            account: offerer,
          })

          standardCreateOrderInput = {
            startTime: 0n,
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
                recipient: offerer,
                amount: erc1155Amount,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC20 <=> ERC1155", async () => {
          const { seaport, testErc1155 } = fixture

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

          await approvalAction.transactionMethods.transact()

          expect(
            await testErc1155.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          const fulfillAction = actions[1]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const transaction = await fulfillAction.transactionMethods.transact()

          const receipt = await fixture.publicClient.waitForTransactionReceipt({
            hash: transaction,
          })

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient: fixture.publicClient,
          })
        })
      })
    })

    describe("ERC20 is to be transferred", () => {
      describe("[Buy now] I want to buy ERC20", () => {
        beforeEach(async () => {
          const { testErc20 } = fixture

          await testErc20.write.mint([offerer, 10000n])

          standardCreateOrderInput = {
            startTime: 0n,
            offer: [
              {
                token: testErc20.address,
                amount: 10000n,
              },
            ],
            consideration: [
              {
                amount: parseEther("10"),
                recipient: offerer,
              },
            ],
          }
        })

        describe("with ETH", () => {
          it("ERC20 <=> ETH", async () => {
            const { seaport } = fixture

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
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            expect(actions.length).to.eq(1)

            const fulfillAction = actions[0]

            expect(fulfillAction.type).eq("exchange")

            const transaction =
              await fulfillAction.transactionMethods.transact()
            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })

          it("ERC20 <=> ETH (already validated order)", async () => {
            const { seaport } = fixture
            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            // Remove signature
            order.signature = "0x"

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            const action = actions[0]

            // Should revert because signature is empty
            await expect(
              action.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidSignature")

            await seaport.validate([order], { account: offerer }).transact()

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const transaction = await action.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })
        })

        describe("with ERC20", () => {
          beforeEach(async () => {
            const { testErc20USDC } = fixture

            // Use ERC20 instead of eth
            const token = testErc20USDC.address
            standardCreateOrderInput = {
              ...standardCreateOrderInput,
              consideration: standardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }
            testErc20USDC.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])
            standardCreateOrderInput
          })

          it("ERC20 <=> ERC20", async () => {
            const { seaport, testErc20USDC } = fixture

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
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            const approvalAction = actions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc20USDC.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await approvalAction.transactionMethods.transact()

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

            const transaction =
              await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })

          it("ERC20 <=> ERC20 (already validated order)", async () => {
            const { seaport, testErc20USDC } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            // Remove signature
            order.signature = "0x"

            const ownerToTokenToIdentifierBalances =
              await getBalancesForFulfillOrder(
                fixture.publicClient,
                order,
                fulfiller,
              )

            const revertedUseCase = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            const actions = revertedUseCase.actions

            const approvalAction = actions[0]

            expect(approvalAction).to.deep.equal({
              type: "approval",
              token: testErc20USDC.address,
              identifierOrCriteria: 0n,
              itemType: ItemType.ERC20,
              transactionMethods: approvalAction.transactionMethods,
              operator: seaport.seaportAddress,
            })

            await approvalAction.transactionMethods.transact()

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

            await expect(
              fulfillAction.transactionMethods.transact(),
            ).to.be.revertedWithCustomError("InvalidSignature")

            await seaport.validate([order], { account: offerer }).transact()

            const transaction =
              await fulfillAction.transactionMethods.transact()

            const receipt =
              await fixture.publicClient.waitForTransactionReceipt({
                hash: transaction,
              })

            await verifyBalancesAfterFulfill({
              ownerToTokenToIdentifierBalances,
              order,
              fulfillerAddress: fulfiller,
              fulfillReceipt: receipt,
              publicClient: fixture.publicClient,
            })
          })
        })
      })

      describe("[Accept offer] I want to accept an offer for my ERC20", () => {
        beforeEach(async () => {
          const { testErc20USDC, testErc20 } = fixture

          await testErc20USDC.write.mint([fulfiller, parseEther("50")])
          await testErc20.write.mint([offerer, parseEther("10")])

          standardCreateOrderInput = {
            startTime: 0n,
            offer: [
              {
                amount: parseEther("10"),
                token: testErc20.address,
              },
            ],
            consideration: [
              {
                token: testErc20USDC.address,
                amount: parseEther("50"),
              },
            ],
          }
        })

        it("ERC20 <=> ERC20", async () => {
          const { seaport, testErc20USDC } = fixture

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
            account: fulfiller,
            domain: OPENSEA_DOMAIN,
          })

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc20USDC.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: approvalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await approvalAction.transactionMethods.transact()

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

          const transaction = await fulfillAction.transactionMethods.transact()

          const receipt = await fixture.publicClient.waitForTransactionReceipt({
            hash: transaction,
          })

          await verifyBalancesAfterFulfill({
            ownerToTokenToIdentifierBalances,
            order,
            fulfillerAddress: fulfiller,

            fulfillReceipt: receipt,
            publicClient: fixture.publicClient,
          })
        })
      })
    })
  },
)
