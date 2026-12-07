import { expect } from "chai"
import { type Address, getContract, type Hex, parseEther } from "viem"
import { conduitControllerAbi } from "../src/abi"
import { ItemType, MAX_INT } from "../src/constants"
import { Seaport } from "../src/seaport"
import type {
  ApprovalAction,
  CreateOrderInput,
  CurrencyItem,
} from "../src/types"
import { getTagFromDomain } from "../src/utils/usecase"
import { TestERC721, TestERC1155 } from "./utils/artifacts"
import { OPENSEA_DOMAIN, OPENSEA_DOMAIN_TAG } from "./utils/constants"
import { describeWithFixture, type Fixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to buy multiple listings or accept multiple offers",
  fixture => {
    let offerer: Address
    let secondOfferer: Address
    let zone: Address
    let fulfiller: Address
    let firstStandardCreateOrderInput: CreateOrderInput
    let secondStandardCreateOrderInput: CreateOrderInput
    let thirdStandardCreateOrderInput: CreateOrderInput
    let secondTestErc721: Fixture["testErc721"]
    let secondTestErc1155: Fixture["testErc1155"]

    const nftId = 1n
    const nftId2 = 2n
    const erc1155Amount = 3n
    const erc1155Amount2 = 7n

    beforeEach(async () => {
      const { accounts, deploy, publicClient, walletClient } = fixture

      ;[offerer, secondOfferer, zone, fulfiller] = accounts

      const client = { public: publicClient, wallet: walletClient }
      secondTestErc721 = getContract({
        address: await deploy(TestERC721),
        abi: TestERC721.abi,
        client,
      })
      secondTestErc1155 = getContract({
        address: await deploy(TestERC1155),
        abi: TestERC1155.abi,
        client,
      })
    })

    describe("Multiple ERC721s are to be transferred from separate orders", () => {
      describe("[Buy now] I want to buy three ERC721 listings", () => {
        beforeEach(async () => {
          const { testErc721 } = fixture

          // These will be used in 3 separate orders
          await testErc721.write.mint([offerer, nftId])
          await testErc721.write.mint([offerer, nftId2])
          await secondTestErc721.write.mint([secondOfferer, nftId])

          firstStandardCreateOrderInput = {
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

          secondStandardCreateOrderInput = {
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId2,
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

          thirdStandardCreateOrderInput = {
            offer: [
              {
                itemType: ItemType.ERC721,
                token: secondTestErc721.address,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("10"),
                recipient: secondOfferer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        describe("with ETH", () => {
          it("3 ERC721 <=> ETH", async () => {
            const { publicClient, seaport, testErc721 } = fixture

            const firstOrderUseCase = await seaport.createOrder(
              firstStandardCreateOrderInput,
            )

            const firstOrder = await firstOrderUseCase.executeAllActions()

            const secondOrderUseCase = await seaport.createOrder(
              secondStandardCreateOrderInput,
            )

            const secondOrder = await secondOrderUseCase.executeAllActions()

            const thirdOrderUseCase = await seaport.createOrder(
              thirdStandardCreateOrderInput,
              { account: secondOfferer },
            )

            const thirdOrder = await thirdOrderUseCase.executeAllActions()

            const gasLimit = 10_000_000n
            const { actions } = await seaport.fulfillOrders({
              fulfillOrderDetails: [
                { order: firstOrder },
                { order: secondOrder },
                { order: thirdOrder },
              ],
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
              overrides: { gas: gasLimit },
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]
            expect(action.type).eq("exchange")
            const transactionRequest =
              await action.transactionMethods.buildTransaction()
            expect(transactionRequest.data?.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)

            const transaction = await publicClient.getTransaction({
              hash: await action.transactionMethods.transact(),
            })
            // buildTransaction no longer carries gas, so read it off the sent transaction.
            expect(transaction.gas).to.eq(gasLimit)
            expect(transaction.input.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)

            const owners = await Promise.all([
              testErc721.read.ownerOf([nftId]),
              testErc721.read.ownerOf([nftId2]),
              secondTestErc721.read.ownerOf([nftId]),
            ])

            expect(owners.every(owner => owner === fulfiller)).to.be.true
          })
        })

        describe("with ERC20", () => {
          beforeEach(async () => {
            const { testErc20 } = fixture

            // Use ERC20 instead of eth
            const token = testErc20.address
            firstStandardCreateOrderInput = {
              ...firstStandardCreateOrderInput,
              consideration: firstStandardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }
            secondStandardCreateOrderInput = {
              ...secondStandardCreateOrderInput,
              consideration: secondStandardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }
            thirdStandardCreateOrderInput = {
              ...thirdStandardCreateOrderInput,
              consideration: thirdStandardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }

            // Awaited in order: the fulfiller must hold all three amounts before
            // the batch balance check runs.
            for (const createOrderInput of [
              firstStandardCreateOrderInput,
              secondStandardCreateOrderInput,
              thirdStandardCreateOrderInput,
            ]) {
              await testErc20.write.mint([
                fulfiller,
                (createOrderInput.consideration[0] as CurrencyItem).amount,
              ])
            }
          })

          it("3 ERC721 <=> ERC20", async () => {
            const { publicClient, seaport, testErc20, testErc721 } = fixture

            const firstOrderUseCase = await seaport.createOrder(
              firstStandardCreateOrderInput,
            )

            const firstOrder = await firstOrderUseCase.executeAllActions()

            const secondOrderUseCase = await seaport.createOrder(
              secondStandardCreateOrderInput,
            )

            const secondOrder = await secondOrderUseCase.executeAllActions()

            const thirdOrderUseCase = await seaport.createOrder(
              thirdStandardCreateOrderInput,
              { account: secondOfferer },
            )

            const thirdOrder = await thirdOrderUseCase.executeAllActions()

            await expect(
              seaport.fulfillOrders({
                fulfillOrderDetails: [
                  { order: { ...firstOrder, signature: "" as Hex } },
                ],
              }),
            ).to.be.rejectedWith("All orders must include signatures")

            const { actions } = await seaport.fulfillOrders({
              fulfillOrderDetails: [
                { order: firstOrder },
                { order: secondOrder },
                { order: thirdOrder },
              ],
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

            await approvalAction.transactionMethods.transact()

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const fulfillAction = actions[1]

            expect(
              (
                await fulfillAction.transactionMethods.buildTransaction()
              ).data?.slice(-8),
            ).to.eq(OPENSEA_DOMAIN_TAG)

            const transaction = await publicClient.getTransaction({
              hash: await fulfillAction.transactionMethods.transact(),
            })
            expect(transaction.input.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)

            const owners = await Promise.all([
              testErc721.read.ownerOf([nftId]),
              testErc721.read.ownerOf([nftId2]),
              secondTestErc721.read.ownerOf([nftId]),
            ])

            expect(owners.every(owner => owner === fulfiller)).to.be.true
          })
        })
      })

      describe("[Accept offer] I want to accept three ERC721 offers", () => {
        beforeEach(async () => {
          const { testErc721, testErc20 } = fixture

          await testErc721.write.mint([fulfiller, nftId])
          await testErc721.write.mint([fulfiller, nftId2])
          await secondTestErc721.write.mint([fulfiller, nftId])

          await testErc20.write.mint([offerer, parseEther("20")])
          await testErc20.write.mint([secondOfferer, parseEther("10")])

          firstStandardCreateOrderInput = {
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

          secondStandardCreateOrderInput = {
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
                identifier: nftId2,
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }

          thirdStandardCreateOrderInput = {
            offer: [
              {
                amount: parseEther("10"),
                token: testErc20.address,
              },
            ],
            consideration: [
              {
                itemType: ItemType.ERC721,
                token: secondTestErc721.address,
                identifier: nftId,
                recipient: secondOfferer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC20 <=> ERC721", async () => {
          const { publicClient, seaport, testErc721, testErc20 } = fixture

          const firstOrderUseCase = await seaport.createOrder(
            firstStandardCreateOrderInput,
          )

          const firstOrder = await firstOrderUseCase.executeAllActions()

          const secondOrderUseCase = await seaport.createOrder(
            secondStandardCreateOrderInput,
          )

          const secondOrder = await secondOrderUseCase.executeAllActions()

          const thirdOrderUseCase = await seaport.createOrder(
            thirdStandardCreateOrderInput,
            { account: secondOfferer },
          )

          const thirdOrder = await thirdOrderUseCase.executeAllActions()

          const { actions } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              { order: firstOrder },
              { order: secondOrder },
              { order: thirdOrder },
            ],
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

          const secondApprovalAction = actions[1]

          expect(secondApprovalAction).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: secondApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await secondApprovalAction.transactionMethods.transact()

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const thirdApprovalAction = actions[2]

          expect(thirdApprovalAction).to.deep.equal({
            type: "approval",
            token: secondTestErc721.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC721,
            transactionMethods: thirdApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await thirdApprovalAction.transactionMethods.transact()

          expect(
            await secondTestErc721.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          const fulfillAction = actions[3]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          expect(
            (
              await fulfillAction.transactionMethods.buildTransaction()
            ).data?.slice(-8),
          ).to.eq(OPENSEA_DOMAIN_TAG)

          const transaction = await publicClient.getTransaction({
            hash: await fulfillAction.transactionMethods.transact(),
          })
          expect(transaction.input.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)

          const owners = await Promise.all([
            testErc721.read.ownerOf([nftId]),
            testErc721.read.ownerOf([nftId2]),
            secondTestErc721.read.ownerOf([nftId]),
          ])

          expect(owners).deep.equal([offerer, offerer, secondOfferer])
        })
      })
    })

    describe("Multiple ERC1155s are to be transferred from separate orders", () => {
      describe("[Buy now] I want to buy three ERC1155 listings", () => {
        beforeEach(async () => {
          const { testErc1155 } = fixture

          // These will be used in 3 separate orders
          await testErc1155.write.mint([offerer, nftId, erc1155Amount])
          await testErc1155.write.mint([offerer, nftId, erc1155Amount2])
          await secondTestErc1155.write.mint([
            secondOfferer,
            nftId,
            erc1155Amount,
          ])

          firstStandardCreateOrderInput = {
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                amount: erc1155Amount,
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

          secondStandardCreateOrderInput = {
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                amount: erc1155Amount2,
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

          thirdStandardCreateOrderInput = {
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: secondTestErc1155.address,
                amount: erc1155Amount,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("10"),
                recipient: secondOfferer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        describe("with ETH", () => {
          it("3 ERC1155 <=> ETH", async () => {
            const { publicClient, seaport, testErc1155 } = fixture

            const firstOrderUseCase = await seaport.createOrder(
              firstStandardCreateOrderInput,
            )

            const firstOrder = await firstOrderUseCase.executeAllActions()

            const secondOrderUseCase = await seaport.createOrder(
              secondStandardCreateOrderInput,
            )

            const secondOrder = await secondOrderUseCase.executeAllActions()

            const thirdOrderUseCase = await seaport.createOrder(
              thirdStandardCreateOrderInput,
              { account: secondOfferer },
            )

            const thirdOrder = await thirdOrderUseCase.executeAllActions()

            const { actions } = await seaport.fulfillOrders({
              fulfillOrderDetails: [
                { order: firstOrder },
                { order: secondOrder },
                { order: thirdOrder },
              ],
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action.type).eq("exchange")

            expect(
              (await action.transactionMethods.buildTransaction()).data?.slice(
                -8,
              ),
            ).to.eq(OPENSEA_DOMAIN_TAG)

            const transaction = await publicClient.getTransaction({
              hash: await action.transactionMethods.transact(),
            })
            expect(transaction.input.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)

            const balances = await Promise.all([
              testErc1155.read.balanceOf([fulfiller, nftId]),
              secondTestErc1155.read.balanceOf([fulfiller, nftId]),
            ])

            expect(balances[0]).to.equal(10n)
            expect(balances[1]).to.equal(BigInt(erc1155Amount))
          })
        })

        describe("with ERC20", () => {
          beforeEach(async () => {
            const { testErc20 } = fixture

            // Use ERC20 instead of eth
            const token = testErc20.address
            firstStandardCreateOrderInput = {
              ...firstStandardCreateOrderInput,
              consideration: firstStandardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }
            secondStandardCreateOrderInput = {
              ...secondStandardCreateOrderInput,
              consideration: secondStandardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }
            thirdStandardCreateOrderInput = {
              ...thirdStandardCreateOrderInput,
              consideration: thirdStandardCreateOrderInput.consideration.map(
                item => ({
                  ...item,
                  token,
                }),
              ),
            }

            // Awaited in order: the fulfiller must hold all three amounts before
            // the batch balance check runs.
            for (const createOrderInput of [
              firstStandardCreateOrderInput,
              secondStandardCreateOrderInput,
              thirdStandardCreateOrderInput,
            ]) {
              await testErc20.write.mint([
                fulfiller,
                (createOrderInput.consideration[0] as CurrencyItem).amount,
              ])
            }
          })

          it("3 ERC1155 <=> ERC20", async () => {
            const { publicClient, seaport, testErc20, testErc1155 } = fixture

            const firstOrderUseCase = await seaport.createOrder(
              firstStandardCreateOrderInput,
            )

            const firstOrder = await firstOrderUseCase.executeAllActions()

            const secondOrderUseCase = await seaport.createOrder(
              secondStandardCreateOrderInput,
            )

            const secondOrder = await secondOrderUseCase.executeAllActions()

            const thirdOrderUseCase = await seaport.createOrder(
              thirdStandardCreateOrderInput,
              { account: secondOfferer },
            )

            const thirdOrder = await thirdOrderUseCase.executeAllActions()

            const { actions } = await seaport.fulfillOrders({
              fulfillOrderDetails: [
                { order: firstOrder },
                { order: secondOrder },
                { order: thirdOrder },
              ],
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

            await approvalAction.transactionMethods.transact()

            expect(
              await testErc20.read.allowance([
                fulfiller,
                seaport.seaportAddress,
              ]),
            ).to.eq(MAX_INT)

            const fulfillAction = actions[1]

            expect(
              (
                await fulfillAction.transactionMethods.buildTransaction()
              ).data?.slice(-8),
            ).to.eq(OPENSEA_DOMAIN_TAG)

            const transaction = await publicClient.getTransaction({
              hash: await fulfillAction.transactionMethods.transact(),
            })
            expect(transaction.input.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)

            const balances = await Promise.all([
              testErc1155.read.balanceOf([fulfiller, nftId]),
              secondTestErc1155.read.balanceOf([fulfiller, nftId]),
            ])

            expect(balances[0]).to.equal(10n)
            expect(balances[1]).to.equal(BigInt(erc1155Amount))
          })
        })
      })

      describe("[Buy now] I want to buy three ERC1155 listings twice", () => {
        beforeEach(async () => {
          const { testErc1155 } = fixture

          // These will be used in 3 separate orders
          await testErc1155.write.mint([offerer, nftId, 100n])
          await testErc1155.write.mint([offerer, nftId, 100n])
          await secondTestErc1155.write.mint([secondOfferer, nftId, 100n])

          firstStandardCreateOrderInput = {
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
                amount: parseEther("10"),
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }

          secondStandardCreateOrderInput = {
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
                amount: parseEther("10"),
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }

          thirdStandardCreateOrderInput = {
            allowPartialFills: true,
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: secondTestErc1155.address,
                amount: 100n,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("10"),
                recipient: secondOfferer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        describe("with ETH", () => {
          it("3 ERC1155 <=> ETH", async () => {
            const { publicClient, seaport, testErc1155 } = fixture

            const firstOrderUseCase = await seaport.createOrder(
              firstStandardCreateOrderInput,
            )

            const firstOrder = await firstOrderUseCase.executeAllActions()

            const secondOrderUseCase = await seaport.createOrder(
              secondStandardCreateOrderInput,
            )

            const secondOrder = await secondOrderUseCase.executeAllActions()

            const thirdOrderUseCase = await seaport.createOrder(
              thirdStandardCreateOrderInput,
              { account: secondOfferer },
            )

            const thirdOrder = await thirdOrderUseCase.executeAllActions()

            const { actions } = await seaport.fulfillOrders({
              fulfillOrderDetails: [
                { order: firstOrder, unitsToFill: 50n },
                { order: secondOrder, unitsToFill: 50n },
                { order: thirdOrder, unitsToFill: 50n },
              ],
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action.type).eq("exchange")

            expect(
              (await action.transactionMethods.buildTransaction()).data?.slice(
                -8,
              ),
            ).to.eq(OPENSEA_DOMAIN_TAG)

            const transaction = await publicClient.getTransaction({
              hash: await action.transactionMethods.transact(),
            })
            expect(transaction.input.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)

            const balances = await Promise.all([
              testErc1155.read.balanceOf([fulfiller, nftId]),
              secondTestErc1155.read.balanceOf([fulfiller, nftId]),
            ])

            expect(balances[0]).to.equal(100n)
            expect(balances[1]).to.equal(50n)

            // Fulfill the order again for another 7 units
            const { actions: actions2 } = await seaport.fulfillOrders({
              fulfillOrderDetails: [
                { order: firstOrder, unitsToFill: 7n },
                { order: secondOrder, unitsToFill: 7n },
                { order: thirdOrder, unitsToFill: 7n },
              ],
              account: fulfiller,
              domain: OPENSEA_DOMAIN,
            })

            expect(actions2.length).to.eq(1)

            const action2 = actions2[0]

            expect(action2.type).eq("exchange")

            expect(
              (await action2.transactionMethods.buildTransaction()).data?.slice(
                -8,
              ),
            ).to.eq(OPENSEA_DOMAIN_TAG)

            const transaction2 = await publicClient.getTransaction({
              hash: await action2.transactionMethods.transact(),
            })
            expect(transaction2.input.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)

            const balances2 = await Promise.all([
              testErc1155.read.balanceOf([fulfiller, nftId]),
              secondTestErc1155.read.balanceOf([fulfiller, nftId]),
            ])

            expect(balances2[0]).to.equal(114n)
            expect(balances2[1]).to.equal(BigInt(57n))
          })
        })
      })

      describe("[Accept offer] I want to accept three ERC1155 offers", () => {
        beforeEach(async () => {
          const { testErc1155, testErc20 } = fixture

          await testErc1155.write.mint([fulfiller, nftId, erc1155Amount])
          await testErc1155.write.mint([fulfiller, nftId, erc1155Amount2])
          await secondTestErc1155.write.mint([fulfiller, nftId, erc1155Amount])

          await testErc20.write.mint([offerer, parseEther("20")])
          await testErc20.write.mint([secondOfferer, parseEther("10")])

          firstStandardCreateOrderInput = {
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
                amount: erc1155Amount,
                identifier: nftId,
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }

          secondStandardCreateOrderInput = {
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
                amount: erc1155Amount2,
                identifier: nftId,
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }

          thirdStandardCreateOrderInput = {
            offer: [
              {
                amount: parseEther("10"),
                token: testErc20.address,
              },
            ],
            consideration: [
              {
                itemType: ItemType.ERC1155,
                token: secondTestErc1155.address,
                amount: erc1155Amount,
                identifier: nftId,
                recipient: secondOfferer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC20 <=> ERC1155", async () => {
          const { publicClient, seaport, testErc1155, testErc20 } = fixture

          const firstOrderUseCase = await seaport.createOrder(
            firstStandardCreateOrderInput,
          )

          const firstOrder = await firstOrderUseCase.executeAllActions()

          const secondOrderUseCase = await seaport.createOrder(
            secondStandardCreateOrderInput,
          )

          const secondOrder = await secondOrderUseCase.executeAllActions()

          const thirdOrderUseCase = await seaport.createOrder(
            thirdStandardCreateOrderInput,
            { account: secondOfferer },
          )

          const thirdOrder = await thirdOrderUseCase.executeAllActions()

          const { actions } = await seaport.fulfillOrders({
            fulfillOrderDetails: [
              { order: firstOrder },
              { order: secondOrder },
              { order: thirdOrder },
            ],
            account: fulfiller,
            // When domain is empty or undefined, it should not append any tag to the calldata.
            domain: undefined,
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

          const secondApprovalAction = actions[1]

          expect(secondApprovalAction).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: secondApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await secondApprovalAction.transactionMethods.transact()

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const thirdApprovalAction = actions[2]

          expect(thirdApprovalAction).to.deep.equal({
            type: "approval",
            token: secondTestErc1155.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC1155,
            transactionMethods: thirdApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await thirdApprovalAction.transactionMethods.transact()

          expect(
            await secondTestErc1155.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          const fulfillAction = actions[3]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          // When domain is empty or undefined, it should not append any tag to the calldata.
          const emptyDomainTag = getTagFromDomain("").slice(2)
          const dataForBuildTransaction = (
            await fulfillAction.transactionMethods.buildTransaction()
          ).data?.slice(-8)
          expect(dataForBuildTransaction).to.not.eq(emptyDomainTag)
          expect(dataForBuildTransaction).to.not.eq(OPENSEA_DOMAIN_TAG)

          const transaction = await publicClient.getTransaction({
            hash: await fulfillAction.transactionMethods.transact(),
          })

          expect(transaction.input.slice(-8)).to.not.eq(emptyDomainTag)
          expect(transaction.input.slice(-8)).to.not.eq(OPENSEA_DOMAIN_TAG)

          const balances = await Promise.all([
            testErc1155.read.balanceOf([offerer, nftId]),
            secondTestErc1155.read.balanceOf([secondOfferer, nftId]),
          ])

          expect(balances[0]).to.equal(10n)
          expect(balances[1]).to.equal(BigInt(erc1155Amount))
        })
      })
    })

    describe("exactApproval: true", () => {
      it("generates a separate approve action for each ERC721 token ID when filling multiple buy orders from the same collection", async () => {
        const { seaport, testErc721, testErc20 } = fixture

        await testErc721.write.mint([fulfiller, nftId])
        await testErc721.write.mint([fulfiller, nftId2])
        await testErc20.write.mint([offerer, parseEther("20")])
        await testErc20.write.mint([secondOfferer, parseEther("10")])

        const firstOrder = await (
          await seaport.createOrder({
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
          })
        ).executeAllActions()

        const secondOrder = await (
          await seaport.createOrder(
            {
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
                  identifier: nftId2,
                  recipient: secondOfferer,
                },
              ],
            },
            { account: secondOfferer },
          )
        ).executeAllActions()

        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: firstOrder }, { order: secondOrder }],
          account: fulfiller,
          exactApproval: true,
        })

        // With exactApproval=true, each token ID needs its own approve() call.
        // Before the fix, addApprovalIfNeeded deduped by token only, so
        // the approval for nftId2 was silently dropped.
        const erc721Address = testErc721.address
        const nftApprovals = actions.filter(
          (action): action is ApprovalAction =>
            action.type === "approval" && action.token === erc721Address,
        )
        expect(nftApprovals.length).to.equal(2)
        expect(nftApprovals.map(a => a.identifierOrCriteria)).to.have.members([
          nftId,
          nftId2,
        ])

        for (const action of actions.filter(a => a.type === "approval")) {
          await action.transactionMethods.transact()
        }

        await actions[actions.length - 1].transactionMethods.transact()

        expect(await testErc721.read.ownerOf([nftId])).to.equal(offerer)
        expect(await testErc721.read.ownerOf([nftId2])).to.equal(secondOfferer)
      })

      it("approves the batch total for one ERC20, not the first order's share", async () => {
        const { seaport, testErc721, testErc20 } = fixture

        // Two listings priced in the same ERC20, 10 and 20, so the batch needs 30.
        await testErc721.write.mint([offerer, nftId])
        await testErc721.write.mint([secondOfferer, nftId2])
        await testErc20.write.mint([fulfiller, parseEther("30")])

        const listing = async (
          seller: Address,
          identifier: bigint,
          price: string,
        ) =>
          (
            await seaport.createOrder(
              {
                offer: [
                  {
                    itemType: ItemType.ERC721,
                    token: testErc721.address,
                    identifier,
                  },
                ],
                consideration: [
                  {
                    amount: parseEther(price),
                    token: testErc20.address,
                    recipient: seller,
                  },
                ],
              },
              { account: seller },
            )
          ).executeAllActions()

        const firstOrder = await listing(offerer, nftId, "10")
        const secondOrder = await listing(secondOfferer, nftId2, "20")

        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: firstOrder }, { order: secondOrder }],
          account: fulfiller,
          exactApproval: true,
        })

        const erc20Address = testErc20.address
        const erc20Approvals = actions.filter(
          (action): action is ApprovalAction =>
            action.type === "approval" && action.token === erc20Address,
        )
        // One allowance is shared by the whole batch, so one action is correct.
        expect(erc20Approvals.length).to.equal(1)

        for (const action of actions.filter(a => a.type === "approval")) {
          await action.transactionMethods.transact()
        }

        // The allowance has to cover 10 + 20, not just the first order's 10.
        // Read the spender off the action rather than recomputing the conduit.
        expect(
          await testErc20.read.allowance([
            fulfiller,
            erc20Approvals[0].operator,
          ]),
        ).to.equal(parseEther("30"))

        await actions[actions.length - 1].transactionMethods.transact()

        expect(await testErc721.read.ownerOf([nftId])).to.equal(fulfiller)
        expect(await testErc721.read.ownerOf([nftId2])).to.equal(fulfiller)
      })

      it("adds an ERC20 approval when the existing allowance covers each order but not the batch", async () => {
        const {
          publicClient,
          seaport,
          seaportContract,
          testErc721,
          testErc20,
        } = fixture

        await testErc721.write.mint([offerer, nftId])
        await testErc721.write.mint([secondOfferer, nftId2])
        await testErc20.write.mint([fulfiller, parseEther("30")])
        // Covers the 10 and the 20 listing on its own, not both together.
        await publicClient.waitForTransactionReceipt({
          hash: await testErc20.write.approve(
            [seaportContract.address, parseEther("25")],
            { account: fulfiller },
          ),
        })

        const listing = async (
          seller: Address,
          identifier: bigint,
          price: string,
        ) =>
          (
            await seaport.createOrder(
              {
                offer: [
                  {
                    itemType: ItemType.ERC721,
                    token: testErc721.address,
                    identifier,
                  },
                ],
                consideration: [
                  {
                    amount: parseEther(price),
                    token: testErc20.address,
                    recipient: seller,
                  },
                ],
              },
              { account: seller },
            )
          ).executeAllActions()

        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [
            { order: await listing(offerer, nftId, "10") },
            { order: await listing(secondOfferer, nftId2, "20") },
          ],
          account: fulfiller,
          exactApproval: true,
        })

        const erc20Approvals = actions.filter(
          (action): action is ApprovalAction =>
            action.type === "approval" && action.token === testErc20.address,
        )
        expect(erc20Approvals.length).to.equal(1)

        for (const action of erc20Approvals) {
          await publicClient.waitForTransactionReceipt({
            hash: await action.transactionMethods.transact(),
          })
        }
        expect(
          await testErc20.read.allowance([fulfiller, seaportContract.address]),
        ).to.equal(parseEther("30"))

        await actions[actions.length - 1].transactionMethods.transact()

        expect(await testErc721.read.ownerOf([nftId2])).to.equal(fulfiller)
      })
    })
    describe("cumulative fulfiller balance", () => {
      it("rejects a batch the fulfiller cannot cover, even when each order alone is affordable", async () => {
        const { seaport, testErc721, testErc20 } = fixture

        await testErc721.write.mint([offerer, nftId])
        await testErc721.write.mint([secondOfferer, nftId2])
        // Enough for either listing on its own, not for both together.
        await testErc20.write.mint([fulfiller, parseEther("25")])

        const listing = async (
          seller: Address,
          identifier: bigint,
          price: string,
        ) =>
          (
            await seaport.createOrder(
              {
                offer: [
                  {
                    itemType: ItemType.ERC721,
                    token: testErc721.address,
                    identifier,
                  },
                ],
                consideration: [
                  {
                    amount: parseEther(price),
                    token: testErc20.address,
                    recipient: seller,
                  },
                ],
              },
              { account: seller },
            )
          ).executeAllActions()

        const firstOrder = await listing(offerer, nftId, "10")
        const secondOrder = await listing(secondOfferer, nftId2, "20")

        await expect(
          seaport.fulfillOrders({
            fulfillOrderDetails: [
              { order: firstOrder },
              { order: secondOrder },
            ],
            account: fulfiller,
          }),
        ).to.be.rejectedWith(
          "The fulfiller does not have the balances needed to fulfill.",
        )
      })

      it("allows a batch the fulfiller can cover in total", async () => {
        const { seaport, testErc721, testErc20 } = fixture

        await testErc721.write.mint([offerer, nftId])
        await testErc721.write.mint([secondOfferer, nftId2])
        // Exactly enough for both listings together.
        await testErc20.write.mint([fulfiller, parseEther("30")])

        const listing = async (
          seller: Address,
          identifier: bigint,
          price: string,
        ) =>
          (
            await seaport.createOrder(
              {
                offer: [
                  {
                    itemType: ItemType.ERC721,
                    token: testErc721.address,
                    identifier,
                  },
                ],
                consideration: [
                  {
                    amount: parseEther(price),
                    token: testErc20.address,
                    recipient: seller,
                  },
                ],
              },
              { account: seller },
            )
          ).executeAllActions()

        const firstOrder = await listing(offerer, nftId, "10")
        const secondOrder = await listing(secondOfferer, nftId2, "20")

        // The cumulative check must not reject a batch that balances exactly.
        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: firstOrder }, { order: secondOrder }],
          account: fulfiller,
        })

        for (const action of actions.filter(a => a.type === "approval")) {
          await action.transactionMethods.transact()
        }
        await actions[actions.length - 1].transactionMethods.transact()

        expect(await testErc721.read.ownerOf([nftId])).to.equal(fulfiller)
        expect(await testErc721.read.ownerOf([nftId2])).to.equal(fulfiller)
      })

      // A bid of 10 from each of two bidders for `amount` of one NFT the
      // fulfiller holds `held` of: the fulfiller sells to both at once.
      const sellToTwoBids = async (
        itemType: ItemType.ERC721 | ItemType.ERC1155,
        amount: bigint,
        held: bigint,
      ) => {
        const { seaport, testErc721, testErc1155, testErc20 } = fixture

        const token =
          itemType === ItemType.ERC721
            ? testErc721.address
            : testErc1155.address
        if (itemType === ItemType.ERC721) {
          await testErc721.write.mint([fulfiller, nftId])
        } else {
          await testErc1155.write.mint([fulfiller, nftId, held])
        }

        const bid = async (bidder: Address) => {
          await testErc20.write.mint([bidder, parseEther("10")])
          return (
            await seaport.createOrder(
              {
                offer: [{ amount: parseEther("10"), token: testErc20.address }],
                consideration: [
                  {
                    itemType,
                    token,
                    identifier: nftId,
                    amount,
                    recipient: bidder,
                  },
                ],
              },
              { account: bidder },
            )
          ).executeAllActions()
        }

        return [await bid(offerer), await bid(secondOfferer)]
      }

      it("rejects selling more ERC1155 units to a batch of bids than the fulfiller holds", async () => {
        const { seaport } = fixture

        // Enough for either bid on its own, not for both together.
        const [firstBid, secondBid] = await sellToTwoBids(
          ItemType.ERC1155,
          5n,
          5n,
        )

        await expect(
          seaport.fulfillOrders({
            fulfillOrderDetails: [{ order: firstBid }, { order: secondBid }],
            account: fulfiller,
          }),
        ).to.be.rejectedWith(
          "The fulfiller does not have the balances needed to fulfill.",
        )
      })

      it("rejects selling one ERC721 to two bids in a batch", async () => {
        const { seaport } = fixture

        const [firstBid, secondBid] = await sellToTwoBids(
          ItemType.ERC721,
          1n,
          1n,
        )

        await expect(
          seaport.fulfillOrders({
            fulfillOrderDetails: [{ order: firstBid }, { order: secondBid }],
            account: fulfiller,
          }),
        ).to.be.rejectedWith(
          "The fulfiller does not have the balances needed to fulfill.",
        )
      })

      it("allows selling ERC1155 units to a batch of bids the fulfiller covers in total", async () => {
        const { publicClient, seaport, testErc1155, testErc20 } = fixture

        // Exactly enough for both bids together.
        const [firstBid, secondBid] = await sellToTwoBids(
          ItemType.ERC1155,
          5n,
          10n,
        )

        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: firstBid }, { order: secondBid }],
          account: fulfiller,
        })
        for (const action of actions.slice(0, -1)) {
          await publicClient.waitForTransactionReceipt({
            hash: await action.transactionMethods.transact(),
          })
        }
        await publicClient.waitForTransactionReceipt({
          hash: await actions[actions.length - 1].transactionMethods.transact(),
        })

        expect(await testErc1155.read.balanceOf([fulfiller, nftId])).to.eq(0n)
        expect(await testErc1155.read.balanceOf([offerer, nftId])).to.eq(5n)
        expect(await testErc1155.read.balanceOf([secondOfferer, nftId])).to.eq(
          5n,
        )
        expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
          parseEther("20"),
        )
      })

      // One listing priced at 10, passed twice. Seaport fills it once and
      // skips the repeat, so the fulfiller pays for it once.
      const listOnce = async (currency?: Address) => {
        const { seaport, testErc721 } = fixture

        await testErc721.write.mint([offerer, nftId])

        return (
          await seaport.createOrder({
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
                ...(currency ? { token: currency } : {}),
                recipient: offerer,
              },
            ],
          })
        ).executeAllActions()
      }

      it("charges a listing passed twice once, as Seaport skips the repeat", async () => {
        const { publicClient, seaport, testErc721, testErc20 } = fixture

        const listing = await listOnce(testErc20.address)
        // The price of one fill, not two.
        await testErc20.write.mint([fulfiller, parseEther("10")])

        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: listing }, { order: listing }],
          account: fulfiller,
        })
        for (const action of actions.slice(0, -1)) {
          await publicClient.waitForTransactionReceipt({
            hash: await action.transactionMethods.transact(),
          })
        }
        await publicClient.waitForTransactionReceipt({
          hash: await actions[actions.length - 1].transactionMethods.transact(),
        })

        expect(await testErc721.read.ownerOf([nftId])).to.equal(fulfiller)
        expect(await testErc20.read.balanceOf([fulfiller])).to.eq(0n)
        expect(await testErc20.read.balanceOf([offerer])).to.eq(
          parseEther("10"),
        )
      })

      it("sends the native value of one fill for a listing passed twice", async () => {
        const { publicClient, seaport, testErc721 } = fixture

        const listing = await listOnce()

        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: listing }, { order: listing }],
          account: fulfiller,
        })
        const fulfillAction = actions[actions.length - 1]

        expect(fulfillAction.transactionMethods.buildTransaction().value).to.eq(
          parseEther("10"),
        )

        // Seaport settles the batch on the value of one fill.
        await publicClient.waitForTransactionReceipt({
          hash: await fulfillAction.transactionMethods.transact(),
        })
        expect(await testErc721.read.ownerOf([nftId])).to.equal(fulfiller)
      })

      it("sells the NFT once to a bid passed twice, as Seaport skips the repeat", async () => {
        const { publicClient, seaport, testErc721, testErc20 } = fixture

        await testErc721.write.mint([fulfiller, nftId])
        await testErc20.write.mint([offerer, parseEther("10")])
        const bid = await (
          await seaport.createOrder({
            offer: [{ amount: parseEther("10"), token: testErc20.address }],
            consideration: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId,
                recipient: offerer,
              },
            ],
          })
        ).executeAllActions()

        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: bid }, { order: bid }],
          account: fulfiller,
        })
        for (const action of actions.slice(0, -1)) {
          await publicClient.waitForTransactionReceipt({
            hash: await action.transactionMethods.transact(),
          })
        }
        await publicClient.waitForTransactionReceipt({
          hash: await actions[actions.length - 1].transactionMethods.transact(),
        })

        expect(await testErc721.read.ownerOf([nftId])).to.equal(offerer)
        expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
          parseEther("10"),
        )
      })

      it("does not credit a bid passed twice toward the rest of the batch", async () => {
        const { seaport, testErc721, testErc20 } = fixture
        const bidNftId = 3n

        await testErc721.write.mint([offerer, nftId])
        await testErc721.write.mint([offerer, nftId2])
        await testErc721.write.mint([fulfiller, bidNftId])
        await testErc20.write.mint([secondOfferer, parseEther("5")])
        // Each listing alone is affordable. Together they need 20, and the bid
        // pays 5 once, so 15 is all the fulfiller has.
        await testErc20.write.mint([fulfiller, parseEther("10")])

        const listing = async (identifier: bigint) =>
          (
            await seaport.createOrder(
              {
                offer: [
                  {
                    itemType: ItemType.ERC721,
                    token: testErc721.address,
                    identifier,
                  },
                ],
                consideration: [
                  {
                    amount: parseEther("10"),
                    token: testErc20.address,
                    recipient: offerer,
                  },
                ],
              },
              { account: offerer },
            )
          ).executeAllActions()

        const bid = await (
          await seaport.createOrder(
            {
              offer: [{ amount: parseEther("5"), token: testErc20.address }],
              consideration: [
                {
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  identifier: bidNftId,
                  recipient: secondOfferer,
                },
              ],
            },
            { account: secondOfferer },
          )
        ).executeAllActions()

        await expect(
          seaport.fulfillOrders({
            fulfillOrderDetails: [
              { order: bid },
              { order: bid },
              { order: await listing(nftId) },
              { order: await listing(nftId2) },
            ],
            account: fulfiller,
          }),
        ).to.be.rejectedWith(
          "The fulfiller does not have the balances needed to fulfill.",
        )
      })
    })

    describe("cumulative offerer balance", () => {
      // Two bids from one offerer, each for 10, accepted by a fulfiller who
      // holds both NFTs.
      const acceptTwoBidsFromOneOfferer = async (offererBalance: string) => {
        const { seaport, testErc721, testErc20 } = fixture

        await testErc721.write.mint([fulfiller, nftId])
        await testErc721.write.mint([fulfiller, nftId2])
        await testErc20.write.mint([offerer, parseEther(offererBalance)])

        const bid = async (identifier: bigint) =>
          (
            await seaport.createOrder({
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
                  identifier,
                  recipient: offerer,
                },
              ],
            })
          ).executeAllActions()

        return [await bid(nftId), await bid(nftId2)]
      }

      it("rejects a batch whose offerer cannot cover all of their orders, even when each order alone is covered", async () => {
        const { seaport } = fixture

        // Enough for either bid on its own, not for both together.
        const [firstBid, secondBid] = await acceptTwoBidsFromOneOfferer("15")

        await expect(
          seaport.fulfillOrders({
            fulfillOrderDetails: [{ order: firstBid }, { order: secondBid }],
            account: fulfiller,
          }),
        ).to.be.rejectedWith(
          "The offerer does not have the amount needed to create or fulfill.",
        )
      })

      it("rejects a batch whose offerer approved each order but not all of them together", async () => {
        const { seaport, testErc20 } = fixture

        const [firstBid, secondBid] = await acceptTwoBidsFromOneOfferer("30")
        // An exact approval for one bid, as a second `approve` overwrites the
        // first instead of adding to it.
        await testErc20.write.approve(
          [seaport.seaportAddress, parseEther("10")],
          { account: offerer },
        )

        await expect(
          seaport.fulfillOrders({
            fulfillOrderDetails: [{ order: firstBid }, { order: secondBid }],
            account: fulfiller,
          }),
        ).to.be.rejectedWith(
          "The offerer does not have the sufficient approvals.",
        )
      })

      // A seller who relists an NFT at a new price without cancelling the old
      // listing has two valid listings for one token.
      const listNftTwice = async () => {
        const { seaport, testErc721 } = fixture

        await testErc721.write.mint([offerer, nftId])

        const listing = async (price: string) =>
          (
            await seaport.createOrder({
              offer: [
                {
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  identifier: nftId,
                },
              ],
              consideration: [
                {
                  amount: parseEther(price),
                  recipient: offerer,
                },
              ],
            })
          ).executeAllActions()

        return [await listing("2"), await listing("1")]
      }

      it("rejects a batch with two listings of the same NFT from one offerer", async () => {
        const { seaport } = fixture

        const [oldListing, newListing] = await listNftTwice()

        await expect(
          seaport.fulfillOrders({
            fulfillOrderDetails: [{ order: oldListing }, { order: newListing }],
            account: fulfiller,
          }),
        ).to.be.rejectedWith(
          "The offerer does not have the amount needed to create or fulfill.",
        )
      })

      it("counts an order passed twice once, as Seaport skips the repeat", async () => {
        const { seaport, testErc721 } = fixture

        const [listing] = await listNftTwice()

        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: listing }, { order: listing }],
          account: fulfiller,
        })
        await actions[actions.length - 1].transactionMethods.transact()

        expect(await testErc721.read.ownerOf([nftId])).to.equal(fulfiller)
      })

      // `totalUnits` of an ERC1155 listed together and bought a few units at a
      // time, with the offerer holding `offererUnits` of them at fulfillment.
      const listUnits = async (totalUnits: number, offererUnits: number) => {
        const { seaport, testErc1155 } = fixture

        await testErc1155.write.mint([offerer, nftId, BigInt(totalUnits)])

        const listing = await (
          await seaport.createOrder({
            startTime: 0n,
            allowPartialFills: true,
            offer: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId,
                amount: BigInt(totalUnits),
              },
            ],
            consideration: [
              {
                amount: parseEther(String(totalUnits)),
                recipient: offerer,
              },
            ],
          })
        ).executeAllActions()

        if (offererUnits < totalUnits) {
          await testErc1155.write.safeTransferFrom(
            [offerer, zone, nftId, BigInt(totalUnits - offererUnits), "0x"],
            { account: offerer },
          )
        }

        return listing
      }

      it("counts every unit of a partially fillable order passed once per unit", async () => {
        const { seaport } = fixture

        const listing = await listUnits(2, 1)

        await expect(
          seaport.fulfillOrders({
            fulfillOrderDetails: [
              { order: listing, unitsToFill: 1n },
              { order: listing, unitsToFill: 1n },
            ],
            account: fulfiller,
          }),
        ).to.be.rejectedWith(
          "The offerer does not have the amount needed to create or fulfill.",
        )
      })

      it("leaves out an entry Seaport skips because an earlier entry left too little of its order", async () => {
        const { publicClient, seaport, testErc1155 } = fixture

        const listing = await listUnits(3, 2)

        // 2 of 3 units, twice. Seaport skips the second entry rather than
        // shrinking it to the 1 unit left, so only 2 units leave the offerer.
        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [
            { order: listing, unitsToFill: 2n },
            { order: listing, unitsToFill: 2n },
          ],
          account: fulfiller,
        })
        await publicClient.waitForTransactionReceipt({
          hash: await actions[actions.length - 1].transactionMethods.transact(),
        })

        expect(await testErc1155.read.balanceOf([fulfiller, nftId])).to.eq(2n)
        expect(await testErc1155.read.balanceOf([offerer, nftId])).to.eq(0n)
      })

      it("allows a batch the offerer can cover in total", async () => {
        const { seaport, testErc721, testErc20 } = fixture

        // Exactly enough for both bids together.
        const [firstBid, secondBid] = await acceptTwoBidsFromOneOfferer("20")

        const { actions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: firstBid }, { order: secondBid }],
          account: fulfiller,
        })

        for (const action of actions.filter(a => a.type === "approval")) {
          await action.transactionMethods.transact()
        }
        await actions[actions.length - 1].transactionMethods.transact()

        expect(await testErc721.read.ownerOf([nftId])).to.equal(offerer)
        expect(await testErc721.read.ownerOf([nftId2])).to.equal(offerer)
        expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
          parseEther("20"),
        )
      })

      // One offerer with orders through Seaport itself and through a conduit:
      // two operators, so two approvals, but one balance behind both.
      describe("across conduits", () => {
        let conduitKey: Hex
        let conduit: Address
        let seaportWithConduit: Seaport

        beforeEach(async () => {
          const { publicClient, walletClient, seaportContract } = fixture

          // The conduit key has to start with its creator's twenty bytes.
          conduitKey = `0x${offerer.slice(2).toLowerCase()}${"00".repeat(11)}01`

          const [, , controllerAddress] =
            await seaportContract.read.information()
          const controller = getContract({
            address: controllerAddress,
            abi: conduitControllerAbi,
            client: { public: publicClient, wallet: walletClient },
          })
          await publicClient.waitForTransactionReceipt({
            hash: await controller.write.createConduit([conduitKey, offerer], {
              account: offerer,
            }),
          })
          ;[conduit] = await controller.read.getConduit([conduitKey])
          await publicClient.waitForTransactionReceipt({
            hash: await controller.write.updateChannel(
              [conduit, seaportContract.address, true],
              { account: offerer },
            ),
          })

          seaportWithConduit = new Seaport({
            publicClient,
            walletClient,
            seaportAddress: seaportContract.address,
            conduitKeyToConduit: { [conduitKey]: conduit },
          })
        })

        // A bid of 10 for each NFT, the first through Seaport and the second
        // through the conduit.
        const bidThroughEachOperator = async (offererBalance: string) => {
          const { testErc721, testErc20 } = fixture

          await testErc721.write.mint([fulfiller, nftId])
          await testErc721.write.mint([fulfiller, nftId2])
          await testErc20.write.mint([offerer, parseEther(offererBalance)])

          const bid = async (identifier: bigint, key?: Hex) =>
            (
              await seaportWithConduit.createOrder(
                {
                  ...(key ? { conduitKey: key } : {}),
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
                      identifier,
                      recipient: offerer,
                    },
                  ],
                },
                { account: offerer },
              )
            ).executeAllActions()

          return [await bid(nftId), await bid(nftId2, conduitKey)]
        }

        it("rejects bids on two operators that the offerer's balance cannot cover together", async () => {
          // Enough for either bid on its own, not for both together.
          const [viaSeaport, viaConduit] = await bidThroughEachOperator("15")

          await expect(
            seaportWithConduit.fulfillOrders({
              fulfillOrderDetails: [
                { order: viaSeaport },
                { order: viaConduit },
              ],
              account: fulfiller,
            }),
          ).to.be.rejectedWith(
            "The offerer does not have the amount needed to create or fulfill.",
          )
        })

        it("rejects a sweep of one NFT listed through Seaport and through a conduit", async () => {
          const { testErc721 } = fixture

          await testErc721.write.mint([offerer, nftId])

          const listing = async (price: string, key?: Hex) =>
            (
              await seaportWithConduit.createOrder(
                {
                  ...(key ? { conduitKey: key } : {}),
                  offer: [
                    {
                      itemType: ItemType.ERC721,
                      token: testErc721.address,
                      identifier: nftId,
                    },
                  ],
                  consideration: [
                    { amount: parseEther(price), recipient: offerer },
                  ],
                },
                { account: offerer },
              )
            ).executeAllActions()

          const viaSeaport = await listing("2")
          const viaConduit = await listing("1", conduitKey)

          await expect(
            seaportWithConduit.fulfillOrders({
              fulfillOrderDetails: [
                { order: viaSeaport },
                { order: viaConduit },
              ],
              account: fulfiller,
            }),
          ).to.be.rejectedWith(
            "The offerer does not have the amount needed to create or fulfill.",
          )
        })

        it("checks each operator's approval against its own orders only", async () => {
          const { publicClient, testErc721, testErc20 } = fixture

          // Exactly enough for both bids, and an exact approval of one bid to
          // each operator: each approval covers the bid that goes through it.
          const [viaSeaport, viaConduit] = await bidThroughEachOperator("20")
          for (const operator of [seaportWithConduit.seaportAddress, conduit]) {
            await publicClient.waitForTransactionReceipt({
              hash: await testErc20.write.approve(
                [operator, parseEther("10")],
                { account: offerer },
              ),
            })
          }

          const { actions } = await seaportWithConduit.fulfillOrders({
            fulfillOrderDetails: [{ order: viaSeaport }, { order: viaConduit }],
            account: fulfiller,
          })
          for (const action of actions.slice(0, -1)) {
            await publicClient.waitForTransactionReceipt({
              hash: await action.transactionMethods.transact(),
            })
          }
          await publicClient.waitForTransactionReceipt({
            hash:
              await actions[actions.length - 1].transactionMethods.transact(),
          })

          expect(await testErc721.read.ownerOf([nftId])).to.equal(offerer)
          expect(await testErc721.read.ownerOf([nftId2])).to.equal(offerer)
          expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
            parseEther("20"),
          )
        })
      })
    })

    // TODO
    describe("Special use cases", () => {
      it("Can fulfill dutch auction orders", () => {})
      it("Can fulfill criteria based orders", () => {})
      it("Can fulfill a single order", () => {})
      it("Can fulfill bundle orders", () => {})
      it("Can fulfill swap orders", () => {})
      it("Can partially fulfill orders", () => {})
    })
  },
)
