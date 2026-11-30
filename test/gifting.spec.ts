import { expect } from "chai"
import { type Address, decodeFunctionData, type Hex, parseEther } from "viem"
import { seaportAbi } from "../src/abi"
import { ItemType, MAX_INT } from "../src/constants"
import type { CreateOrderInput, CurrencyItem } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to buy now and gift it to another address",
  fixture => {
    let offerer: Address
    let zone: Address
    let fulfiller: Address
    let recipient: Address
    let standardCreateOrderInput: CreateOrderInput
    const nftId = 1n
    const erc1155Amount = 3n

    beforeEach(async () => {
      ;[offerer, zone, fulfiller, recipient] = fixture.accounts
    })

    describe("A single ERC721 is to be transferred", () => {
      describe("[Buy now] I want to buy a single ERC721 for someone else", () => {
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
            const { seaport, testErc721 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              recipientAddress: recipient,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]

            expect(action.type).eq("exchange")

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await action.transactionMethods.transact(),
            })

            const owner = await testErc721.read.ownerOf([nftId])

            expect(owner).to.equal(recipient)
          })

          it("selects fulfillBasicOrder when naming yourself as the recipient on a basic order", async () => {
            const { seaport, publicClient, testErc721 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              recipientAddress: fulfiller,
            })

            expect(actions.length).to.eq(1)

            const action = actions[0]
            expect(action.type).to.eq("exchange")

            const tx = await action.transactionMethods.buildTransaction()
            const parsed = decodeFunctionData({
              abi: seaportAbi,
              data: tx.data,
            })
            expect(parsed.functionName).to.equal("fulfillBasicOrder")

            await publicClient.waitForTransactionReceipt({
              hash: await action.transactionMethods.transact(),
            })

            const owner = await testErc721.read.ownerOf([nftId])
            expect(owner).to.equal(fulfiller)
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
            await testErc20.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])
          })

          it("ERC721 <=> ERC20", async () => {
            const { seaport, testErc20, testErc721 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              recipientAddress: recipient,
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

            const owner = await testErc721.read.ownerOf([nftId])

            expect(owner).to.equal(recipient)
          })
        })
      })
    })

    describe("A single ERC1155 is to be transferred", () => {
      describe("[Buy now] I want to buy a single ERC1155 for someone else", () => {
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
            const { seaport, testErc1155 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
              { account: offerer },
            )

            const order = await executeAllActions()

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              recipientAddress: recipient,
            })

            const fulfillAction = actions[0]

            expect(fulfillAction).to.be.deep.equal({
              type: "exchange",
              transactionMethods: fulfillAction.transactionMethods,
            })

            await fixture.publicClient.waitForTransactionReceipt({
              hash: await fulfillAction.transactionMethods.transact(),
            })

            const balance = await testErc1155.read.balanceOf([recipient, nftId])

            expect(balance).to.equal(erc1155Amount)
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
            await testErc20.write.mint([
              fulfiller,
              (standardCreateOrderInput.consideration[0] as CurrencyItem)
                .amount,
            ])
          })

          it("ERC1155 <=> ERC20", async () => {
            const { seaport, testErc20, testErc1155 } = fixture

            const { executeAllActions } = await seaport.createOrder(
              standardCreateOrderInput,
            )

            const order = await executeAllActions()

            const { actions } = await seaport.fulfillOrder({
              order,
              account: fulfiller,
              recipientAddress: recipient,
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

            const balance = await testErc1155.read.balanceOf([recipient, nftId])

            expect(balance).to.equal(erc1155Amount)
          })
        })
      })
    })

    // Accepting a bid pays the fulfiller in the bid currency, and the fee on
    // that bid is a consideration item the fulfiller settles. Those two net out
    // while the fulfiller keeps the proceeds. Forward them to someone else and
    // the fee has to come from the fulfiller's own balance instead.
    describe("[Accept offer] I want to send the proceeds to another address", () => {
      const bidNftId = 77n
      const bidAmount = parseEther("10")
      let bid: Awaited<ReturnType<typeof buildBid>>

      const buildBid = async () => {
        const { seaport, testErc20, testErc721 } = fixture

        const input: CreateOrderInput = {
          startTime: 0n,
          offer: [
            {
              token: testErc20.address,
              amount: bidAmount,
            },
          ],
          consideration: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: bidNftId,
              recipient: offerer,
            },
          ],
          fees: [{ recipient: zone, basisPoints: 250 }],
        }

        return (
          await seaport.createOrder(input, { account: offerer })
        ).executeAllActions()
      }

      beforeEach(async () => {
        const { testErc20, testErc721 } = fixture

        // The fulfiller owns the NFT but holds none of the bid currency.
        await testErc721.write.mint([fulfiller, bidNftId])
        await testErc20.write.mint([offerer, bidAmount])

        bid = await buildBid()
      })

      it("reports the shortfall when the proceeds go elsewhere", async () => {
        const { seaport } = fixture

        await expect(
          seaport.fulfillOrder({
            order: bid,
            account: fulfiller,
            recipientAddress: recipient,
          }),
        ).to.be.rejectedWith("The fulfiller does not have the balances needed")
      })

      it("still lets the fee come out of the proceeds when they are kept", async () => {
        const { seaport, publicClient, testErc20 } = fixture

        const { actions } = await seaport.fulfillOrder({
          order: bid,
          account: fulfiller,
        })

        for (const action of actions) {
          await publicClient.waitForTransactionReceipt({
            hash: await action.transactionMethods.transact(),
          })
        }

        // 10 received, 0.25 paid out as the fee.
        expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
          parseEther("9.75"),
        )
      })

      it("treats naming yourself as the recipient the same as keeping them", async () => {
        const { seaport, publicClient, testErc20 } = fixture

        const { actions } = await seaport.fulfillOrder({
          order: bid,
          account: fulfiller,
          recipientAddress: fulfiller,
        })

        const exchangeAction = actions.find(a => a.type === "exchange")!
        const tx = await exchangeAction.transactionMethods.buildTransaction()
        const parsed = decodeFunctionData({ abi: seaportAbi, data: tx.data })
        // Naming yourself as the recipient correctly preserves fulfillBasicOrder,
        // exactly matching the default zero-address behavior.
        expect(parsed.functionName).to.equal("fulfillBasicOrder")

        for (const action of actions) {
          await publicClient.waitForTransactionReceipt({
            hash: await action.transactionMethods.transact(),
          })
        }

        expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
          parseEther("9.75"),
        )
      })

      it("routes to fulfillOrder instead of fulfillAdvancedOrder when naming yourself as the recipient on a standard order", async () => {
        const { seaport, publicClient, testErc721, accounts } = fixture
        const [offerer, fulfiller] = accounts

        const nftId1 = 9988n
        const nftId2 = 9989n
        await testErc721.write.mint([offerer, nftId1])
        await testErc721.write.mint([offerer, nftId2])

        // Multiple offer items (2 NFTs) makes the order ineligible for fulfillBasicOrder
        const multiItemInput = {
          offer: [
            {
              itemType: ItemType.ERC721 as const,
              token: testErc721.address,
              identifier: nftId1,
              amount: 1n,
            },
            {
              itemType: ItemType.ERC721 as const,
              token: testErc721.address,
              identifier: nftId2,
              amount: 1n,
            },
          ],
          consideration: [
            {
              amount: parseEther("1"),
              recipient: offerer,
            },
          ],
        }

        const { executeAllActions } = await seaport.createOrder(multiItemInput)
        const order = await executeAllActions()

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          recipientAddress: fulfiller,
        })

        const exchangeAction = actions.find(a => a.type === "exchange")!
        const tx = await exchangeAction.transactionMethods.buildTransaction()
        const parsed = decodeFunctionData({ abi: seaportAbi, data: tx.data })
        // With isGift=false, non-basic orders route to fulfillOrder rather than fulfillAdvancedOrder
        expect(parsed.functionName).to.equal("fulfillOrder")

        for (const action of actions) {
          await publicClient.waitForTransactionReceipt({
            hash: await action.transactionMethods.transact(),
          })
        }

        expect(await testErc721.read.ownerOf([nftId1])).to.equal(fulfiller)
        expect(await testErc721.read.ownerOf([nftId2])).to.equal(fulfiller)
      })
    })
  },
)
