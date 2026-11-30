import { expect } from "chai"
import { type Address, type Hash, parseEther } from "viem"
import { ItemType, MAX_INT, OrderType } from "../src/constants"
import type { CreateOrderInput, CurrencyItem } from "../src/types"
import { generateRandomSalt } from "../src/utils/order"
import { getTagFromDomain } from "../src/utils/usecase"
import {
  getBalancesForFulfillOrder,
  verifyBalancesAfterFulfill,
} from "./utils/balance"
import { describeWithFixture } from "./utils/setup"

const SECONDS_IN_WEEK = 604800n

describeWithFixture("As a user I want to create a dutch auction", fixture => {
  let offerer: Address
  let zone: Address
  let fulfiller: Address

  let standardCreateOrderInput: CreateOrderInput
  let startTime: bigint
  let endTime: bigint

  const nftId = 1n
  const erc1155Amount = 5n

  const GEM_DOMAIN = "gem.xyz"

  // The fill transaction itself, to read the domain tag off its calldata.
  const getTransactionInput = async (hash: Hash) =>
    (await fixture.publicClient.getTransaction({ hash })).input

  beforeEach(async () => {
    ;[offerer, zone, fulfiller] = fixture.accounts
  })

  describe("A single ERC721 is to be transferred", () => {
    describe("Ascending dutch auction", () => {
      beforeEach(async () => {
        const { testErc721 } = fixture

        // Mint ERC721 to offerer
        await testErc721.write.mint([offerer, nftId])

        startTime = (
          await fixture.publicClient.getBlock({ blockTag: "latest" })
        ).timestamp

        // Ends one week from the start date
        endTime = startTime + SECONDS_IN_WEEK

        standardCreateOrderInput = {
          startTime,
          endTime,
          salt: generateRandomSalt(),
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
              endAmount: parseEther("20"),
              recipient: offerer,
            },
          ],
          // 2.5% fee
          fees: [{ recipient: zone, basisPoints: 250 }],
        }
      })

      it("ERC721 <=> ETH", async () => {
        const { seaport } = fixture

        const { executeAllActions } = await seaport.createOrder(
          standardCreateOrderInput,
        )

        const order = await executeAllActions()

        expect(order.parameters.orderType).eq(OrderType.FULL_OPEN)

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const nextBlockTimestamp = (startTime + endTime) / 2n

        // Set the next block to be the halfway point between startTime and endTime
        await fixture.testClient.setNextBlockTimestamp({
          timestamp: nextBlockTimestamp,
        })
        await fixture.testClient.mine({ blocks: 1 })

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          domain: GEM_DOMAIN,
        })

        expect(actions.length).to.eq(1)

        const action = actions[0]

        expect(action).to.deep.equal({
          type: "exchange",
          transactionMethods: action.transactionMethods,
        })

        const hash = await action.transactionMethods.transact()

        expect((await getTransactionInput(hash)).slice(-8)).to.eq(
          getTagFromDomain(GEM_DOMAIN).slice(2),
        )

        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        const currentBlockTimestamp = (
          await fixture.publicClient.getBlock({
            blockNumber: receipt.blockNumber,
          })
        ).timestamp

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          timeBasedItemParams: {
            startTime,
            endTime,
            currentBlockTimestamp,
            ascendingAmountTimestampBuffer: 0,
          },
          publicClient: fixture.publicClient,
        })
      })

      it("ERC721 <=> ERC20", async () => {
        const { seaport, testErc20 } = fixture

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
          (standardCreateOrderInput.consideration[0] as CurrencyItem)
            .endAmount as bigint,
        ])

        const { executeAllActions } = await seaport.createOrder(
          standardCreateOrderInput,
        )

        const order = await executeAllActions()

        expect(order.parameters.orderType).eq(OrderType.FULL_OPEN)

        const nextBlockTimestamp = (startTime + endTime) / 2n

        // Set the next block to be the halfway point between startTime and endTime
        await fixture.testClient.setNextBlockTimestamp({
          timestamp: nextBlockTimestamp,
        })
        await fixture.testClient.mine({ blocks: 1 })

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          domain: GEM_DOMAIN,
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
          await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
        ).to.eq(MAX_INT)

        const fulfillAction = actions[1]

        expect(fulfillAction).to.be.deep.equal({
          type: "exchange",
          transactionMethods: fulfillAction.transactionMethods,
        })

        const hash = await fulfillAction.transactionMethods.transact()

        expect((await getTransactionInput(hash)).slice(-8)).to.eq(
          getTagFromDomain(GEM_DOMAIN).slice(2),
        )

        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        const currentBlockTimestamp = (
          await fixture.publicClient.getBlock({
            blockNumber: receipt.blockNumber,
          })
        ).timestamp

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          timeBasedItemParams: {
            startTime,
            endTime,
            currentBlockTimestamp,
            ascendingAmountTimestampBuffer: 0,
          },
          publicClient: fixture.publicClient,
        })
      })
    })

    describe("Descending dutch auction", () => {
      beforeEach(async () => {
        const { testErc721 } = fixture

        // Mint 10 ERC1155s to offerer
        await testErc721.write.mint([offerer, nftId])

        startTime = (
          await fixture.publicClient.getBlock({ blockTag: "latest" })
        ).timestamp

        // Ends one week from the start date
        endTime = startTime + SECONDS_IN_WEEK

        standardCreateOrderInput = {
          startTime,
          endTime,
          salt: generateRandomSalt(),
          offer: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
            },
          ],
          consideration: [
            {
              amount: parseEther("20"),
              endAmount: parseEther("10"),
              recipient: offerer,
            },
          ],
          // 2.5% fee
          fees: [{ recipient: zone, basisPoints: 250 }],
        }
      })

      it("ERC721 <=> ETH", async () => {
        const { seaport } = fixture

        const { executeAllActions } = await seaport.createOrder(
          standardCreateOrderInput,
        )

        const order = await executeAllActions()

        expect(order.parameters.orderType).eq(OrderType.FULL_OPEN)

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const nextBlockTimestamp = (startTime + endTime) / 2n

        // Set the next block to be the halfway point between startTime and endTime
        await fixture.testClient.setNextBlockTimestamp({
          timestamp: nextBlockTimestamp,
        })
        await fixture.testClient.mine({ blocks: 1 })

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          domain: GEM_DOMAIN,
        })

        expect(actions.length).to.eq(1)

        const action = actions[0]

        expect(action).to.deep.equal({
          type: "exchange",
          transactionMethods: action.transactionMethods,
        })

        const hash = await action.transactionMethods.transact()

        expect((await getTransactionInput(hash)).slice(-8)).to.eq(
          getTagFromDomain(GEM_DOMAIN).slice(2),
        )

        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        const currentBlockTimestamp = (
          await fixture.publicClient.getBlock({
            blockNumber: receipt.blockNumber,
          })
        ).timestamp

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          timeBasedItemParams: {
            startTime,
            endTime,
            currentBlockTimestamp,
            ascendingAmountTimestampBuffer: 0,
          },
          publicClient: fixture.publicClient,
        })
      })

      it("ERC721 <=> ERC20", async () => {
        const { seaport, testErc20 } = fixture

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

        expect(order.parameters.orderType).eq(OrderType.FULL_OPEN)

        const nextBlockTimestamp = (startTime + endTime) / 2n

        // Set the next block to be the halfway point between startTime and endTime
        await fixture.testClient.setNextBlockTimestamp({
          timestamp: nextBlockTimestamp,
        })
        await fixture.testClient.mine({ blocks: 1 })

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          domain: GEM_DOMAIN,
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
          await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
        ).to.eq(MAX_INT)

        const fulfillAction = actions[1]

        expect(fulfillAction).to.be.deep.equal({
          type: "exchange",
          transactionMethods: fulfillAction.transactionMethods,
        })

        const hash = await fulfillAction.transactionMethods.transact()

        expect((await getTransactionInput(hash)).slice(-8)).to.eq(
          getTagFromDomain(GEM_DOMAIN).slice(2),
        )

        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        const currentBlockTimestamp = (
          await fixture.publicClient.getBlock({
            blockNumber: receipt.blockNumber,
          })
        ).timestamp

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          timeBasedItemParams: {
            startTime,
            endTime,
            currentBlockTimestamp,
            ascendingAmountTimestampBuffer: 0,
          },
          publicClient: fixture.publicClient,
        })
      })
    })
  })

  describe("Multiple ERC1155s are to be transferred", () => {
    describe("Ascending dutch auction", () => {
      beforeEach(async () => {
        const { testErc1155 } = fixture

        // Mint 5 ERC1155s to offerer
        await testErc1155.write.mint([offerer, nftId, erc1155Amount])

        startTime = (
          await fixture.publicClient.getBlock({ blockTag: "latest" })
        ).timestamp

        // Ends one week from the start date
        endTime = startTime + SECONDS_IN_WEEK

        standardCreateOrderInput = {
          startTime,
          endTime,
          salt: generateRandomSalt(),
          offer: [
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              amount: 1n,
              endAmount: 5n,
              identifier: nftId,
            },
          ],
          consideration: [
            {
              amount: parseEther("10"),
              endAmount: parseEther("20"),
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

        expect(order.parameters.orderType).eq(OrderType.FULL_OPEN)

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const nextBlockTimestamp = (startTime + endTime) / 2n

        // Set the next block to be the halfway point between startTime and endTime
        await fixture.testClient.setNextBlockTimestamp({
          timestamp: nextBlockTimestamp,
        })
        await fixture.testClient.mine({ blocks: 1 })

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          domain: GEM_DOMAIN,
        })

        expect(actions.length).to.eq(1)

        const action = actions[0]

        expect(action).to.deep.equal({
          type: "exchange",
          transactionMethods: action.transactionMethods,
        })

        const hash = await action.transactionMethods.transact()

        expect((await getTransactionInput(hash)).slice(-8)).to.eq(
          getTagFromDomain(GEM_DOMAIN).slice(2),
        )

        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        const currentBlockTimestamp = (
          await fixture.publicClient.getBlock({
            blockNumber: receipt.blockNumber,
          })
        ).timestamp

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          timeBasedItemParams: {
            startTime,
            endTime,
            currentBlockTimestamp,
            ascendingAmountTimestampBuffer: 0,
          },
          publicClient: fixture.publicClient,
        })

        // Double check nft balances
        const [offererErc1155Balance, fulfillerErc1155Balance] =
          await Promise.all([
            testErc1155.read.balanceOf([offerer, nftId]),
            testErc1155.read.balanceOf([fulfiller, nftId]),
          ])

        expect(offererErc1155Balance).eq(2n)
        expect(fulfillerErc1155Balance).eq(3n)
      })

      it("ERC1155 <=> ERC20", async () => {
        const { seaport, testErc20, testErc1155 } = fixture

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
          (standardCreateOrderInput.consideration[0] as CurrencyItem)
            .endAmount as bigint,
        ])

        const { executeAllActions } = await seaport.createOrder(
          standardCreateOrderInput,
        )

        const order = await executeAllActions()

        expect(order.parameters.orderType).eq(OrderType.FULL_OPEN)

        const nextBlockTimestamp = (startTime + endTime) / 2n

        // Set the next block to be the halfway point between startTime and endTime
        await fixture.testClient.setNextBlockTimestamp({
          timestamp: nextBlockTimestamp,
        })
        await fixture.testClient.mine({ blocks: 1 })

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          domain: GEM_DOMAIN,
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
          await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
        ).to.eq(MAX_INT)

        const fulfillAction = actions[1]

        expect(fulfillAction).to.be.deep.equal({
          type: "exchange",
          transactionMethods: fulfillAction.transactionMethods,
        })

        const hash = await fulfillAction.transactionMethods.transact()

        expect((await getTransactionInput(hash)).slice(-8)).to.eq(
          getTagFromDomain(GEM_DOMAIN).slice(2),
        )

        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        const currentBlockTimestamp = (
          await fixture.publicClient.getBlock({
            blockNumber: receipt.blockNumber,
          })
        ).timestamp

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          timeBasedItemParams: {
            startTime,
            endTime,
            currentBlockTimestamp,
            ascendingAmountTimestampBuffer: 0,
          },
          publicClient: fixture.publicClient,
        })

        // Double check nft balances
        const [offererErc1155Balance, fulfillerErc1155Balance] =
          await Promise.all([
            testErc1155.read.balanceOf([offerer, nftId]),
            testErc1155.read.balanceOf([fulfiller, nftId]),
          ])

        expect(offererErc1155Balance).eq(2n)
        expect(fulfillerErc1155Balance).eq(3n)
      })
    })

    describe("Descending dutch auction", () => {
      beforeEach(async () => {
        const { testErc1155 } = fixture

        // Mint 5 ERC1155s to offerer
        await testErc1155.write.mint([offerer, nftId, erc1155Amount])

        startTime = (
          await fixture.publicClient.getBlock({ blockTag: "latest" })
        ).timestamp

        // Ends one week from the start date
        endTime = startTime + SECONDS_IN_WEEK

        standardCreateOrderInput = {
          startTime,
          endTime,
          salt: generateRandomSalt(),
          offer: [
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              amount: 5n,
              endAmount: 1n,
              identifier: nftId,
            },
          ],
          consideration: [
            {
              amount: parseEther("20"),
              endAmount: parseEther("10"),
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

        expect(order.parameters.orderType).eq(OrderType.FULL_OPEN)

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const nextBlockTimestamp = (startTime + endTime) / 2n

        // Set the next block to be the halfway point between startTime and endTime
        await fixture.testClient.setNextBlockTimestamp({
          timestamp: nextBlockTimestamp,
        })
        await fixture.testClient.mine({ blocks: 1 })

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          domain: GEM_DOMAIN,
        })

        expect(actions.length).to.eq(1)

        const action = actions[0]

        expect(action).to.deep.equal({
          type: "exchange",
          transactionMethods: action.transactionMethods,
        })

        // Mine the fill one second past the halfway point. Hardhat always
        // advanced the clock per block; anvil can reuse a timestamp, which
        // would fill at exactly halfway and round the descending amount up.
        await fixture.testClient.setNextBlockTimestamp({
          timestamp: nextBlockTimestamp + 1n,
        })
        const hash = await action.transactionMethods.transact()

        expect((await getTransactionInput(hash)).slice(-8)).to.eq(
          getTagFromDomain(GEM_DOMAIN).slice(2),
        )

        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        const currentBlockTimestamp = (
          await fixture.publicClient.getBlock({
            blockNumber: receipt.blockNumber,
          })
        ).timestamp

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          timeBasedItemParams: {
            startTime,
            endTime,
            currentBlockTimestamp,
            ascendingAmountTimestampBuffer: 0,
          },
          publicClient: fixture.publicClient,
        })

        // Double check nft balances
        const [offererErc1155Balance, fulfillerErc1155Balance] =
          await Promise.all([
            testErc1155.read.balanceOf([offerer, nftId]),
            testErc1155.read.balanceOf([fulfiller, nftId]),
          ])

        expect(offererErc1155Balance).eq(3n)
        expect(fulfillerErc1155Balance).eq(2n)
      })

      it("ERC1155 <=> ERC20", async () => {
        const { seaport, testErc20, testErc1155 } = fixture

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

        expect(order.parameters.orderType).eq(OrderType.FULL_OPEN)

        const nextBlockTimestamp = (startTime + endTime) / 2n

        // Set the next block to be the halfway point between startTime and endTime
        await fixture.testClient.setNextBlockTimestamp({
          timestamp: nextBlockTimestamp,
        })
        await fixture.testClient.mine({ blocks: 1 })

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          domain: GEM_DOMAIN,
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
          await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
        ).to.eq(MAX_INT)

        const fulfillAction = actions[1]

        expect(fulfillAction).to.be.deep.equal({
          type: "exchange",
          transactionMethods: fulfillAction.transactionMethods,
        })

        // Mine the fill after the halfway point, as in the ETH case above. The
        // approval may already have used halfway + 1.
        const latest = await fixture.publicClient.getBlock({
          blockTag: "latest",
        })
        await fixture.testClient.setNextBlockTimestamp({
          timestamp:
            (nextBlockTimestamp > latest.timestamp
              ? nextBlockTimestamp
              : latest.timestamp) + 1n,
        })

        const hash = await fulfillAction.transactionMethods.transact()

        expect((await getTransactionInput(hash)).slice(-8)).to.eq(
          getTagFromDomain(GEM_DOMAIN).slice(2),
        )

        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        const currentBlockTimestamp = (
          await fixture.publicClient.getBlock({
            blockNumber: receipt.blockNumber,
          })
        ).timestamp

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          timeBasedItemParams: {
            startTime,
            endTime,
            currentBlockTimestamp,
            ascendingAmountTimestampBuffer: 0,
          },
          publicClient: fixture.publicClient,
        })

        // Double check nft balances
        const [offererErc1155Balance, fulfillerErc1155Balance] =
          await Promise.all([
            testErc1155.read.balanceOf([offerer, nftId]),
            testErc1155.read.balanceOf([fulfiller, nftId]),
          ])

        expect(offererErc1155Balance).eq(3n)
        expect(fulfillerErc1155Balance).eq(2n)
      })
    })
  })
})
