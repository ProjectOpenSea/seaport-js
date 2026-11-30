import { expect } from "chai"
import { type Address, getContract, parseEther } from "viem"
import { ItemType, MAX_INT } from "../src/constants"
import type {
  ApprovalAction,
  CreateOrderAction,
  CreateOrderInput,
} from "../src/types"
import { TestERC721, TestERC1155 } from "./utils/artifacts"
import {
  getBalancesForFulfillOrder,
  verifyBalancesAfterFulfill,
} from "./utils/balance"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to swap any numbers of items",
  fixture => {
    let offerer: Address
    let zone: Address
    let fulfiller: Address

    let secondTestErc721: ReturnType<typeof getErc721>
    let secondTestErc1155: ReturnType<typeof getErc1155>
    let standardCreateOrderInput: CreateOrderInput

    const nftId = 1n
    const nftId2 = 2n
    const erc1155Amount = 3n

    const getErc721 = (address: Address) =>
      getContract({
        address,
        abi: TestERC721.abi,
        client: { public: fixture.publicClient, wallet: fixture.walletClient },
      })
    const getErc1155 = (address: Address) =>
      getContract({
        address,
        abi: TestERC1155.abi,
        client: { public: fixture.publicClient, wallet: fixture.walletClient },
      })

    beforeEach(async () => {
      const { accounts, deploy } = fixture
      ;[offerer, zone, fulfiller] = accounts

      secondTestErc721 = getErc721(await deploy(TestERC721))
      secondTestErc1155 = getErc1155(await deploy(TestERC1155))
    })

    describe("Swapping ERC721s for ERC721s", () => {
      beforeEach(async () => {
        const { testErc721 } = fixture

        // Mint 2 NFTs to offerer
        await testErc721.write.mint([offerer, nftId])
        await testErc721.write.mint([offerer, nftId2])
        // Mint 1 NFT to fulfiller
        await secondTestErc721.write.mint([fulfiller, nftId])

        standardCreateOrderInput = {
          startTime: 0n,
          offer: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
            },
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId2,
            },
          ],
          consideration: [
            {
              itemType: ItemType.ERC721,
              token: secondTestErc721.address,
              identifier: nftId,
            },
          ],
          // 2.5% fee
          fees: [{ recipient: zone, basisPoints: 250 }],
        }
      })

      it("2 ERC721s <=> ERC721", async () => {
        const { seaport, testErc721 } = fixture

        const { actions: createActions } = await seaport.createOrder(
          standardCreateOrderInput,
        )

        expect(createActions.length).to.eq(2)

        const createApprovalAction = createActions[0] as ApprovalAction

        expect(createApprovalAction).to.deep.equal({
          type: "approval",
          token: testErc721.address,
          identifierOrCriteria: nftId2,
          itemType: ItemType.ERC721,
          transactionMethods: createApprovalAction.transactionMethods,
          operator: seaport.seaportAddress,
        })

        await fixture.publicClient.waitForTransactionReceipt({
          hash: await createApprovalAction.transactionMethods.transact(),
        })

        const createOrderAction = createActions[1] as CreateOrderAction

        const order = await createOrderAction.createOrder()

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
        })

        expect(actions.length).to.eq(2)

        const approvalAction = actions[0]

        expect(approvalAction).to.deep.equal({
          type: "approval",
          token: secondTestErc721.address,
          identifierOrCriteria: nftId,
          itemType: ItemType.ERC721,
          transactionMethods: approvalAction.transactionMethods,
          operator: seaport.seaportAddress,
        })

        await fixture.publicClient.waitForTransactionReceipt({
          hash: await approvalAction.transactionMethods.transact(),
        })

        expect(
          await secondTestErc721.read.isApprovedForAll([
            fulfiller,
            seaport.seaportAddress,
          ]),
        ).to.be.true

        const fulfillAction = actions[1]

        expect(fulfillAction).to.deep.equal({
          type: "exchange",
          transactionMethods: fulfillAction.transactionMethods,
        })

        const hash = await fulfillAction.transactionMethods.transact()
        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          publicClient: fixture.publicClient,
        })

        // Double check nft balances
        const [fulfillerOwned, fulfillerOwned2, offererOwned] =
          await Promise.all([
            testErc721.read.ownerOf([nftId]),
            testErc721.read.ownerOf([nftId2]),
            secondTestErc721.read.ownerOf([nftId]),
          ])

        expect(
          [fulfillerOwned, fulfillerOwned2].every(
            async owner => owner === fulfiller,
          ),
        ).to.be.true
        expect(offererOwned).to.eq(offerer)
      })
    })
    describe("Swapping ERC1155s for ERC1155s", () => {
      beforeEach(async () => {
        const { testErc1155 } = fixture

        // Mint 2 NFTs to offerer
        await testErc1155.write.mint([offerer, nftId, erc1155Amount])
        await testErc1155.write.mint([offerer, nftId2, erc1155Amount])
        // Mint 1 NFT to fulfiller
        await secondTestErc1155.write.mint([fulfiller, nftId, erc1155Amount])

        standardCreateOrderInput = {
          startTime: 0n,
          offer: [
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              identifier: nftId,
              amount: erc1155Amount,
            },
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              identifier: nftId2,
              amount: erc1155Amount,
            },
          ],
          consideration: [
            {
              itemType: ItemType.ERC1155,
              token: secondTestErc1155.address,
              identifier: nftId,
              amount: erc1155Amount,
            },
          ],
          // 2.5% fee
          fees: [{ recipient: zone, basisPoints: 250 }],
        }
      })

      it("2 ERC1155s <=> ERC1155", async () => {
        const { seaport, testErc1155 } = fixture

        const { actions: createActions } = await seaport.createOrder(
          standardCreateOrderInput,
        )

        expect(createActions.length).to.eq(2)

        const createApprovalAction = createActions[0] as ApprovalAction

        expect(createApprovalAction).to.deep.equal({
          type: "approval",
          token: testErc1155.address,
          identifierOrCriteria: nftId2,
          itemType: ItemType.ERC1155,
          transactionMethods: createApprovalAction.transactionMethods,
          operator: seaport.seaportAddress,
        })

        await fixture.publicClient.waitForTransactionReceipt({
          hash: await createApprovalAction.transactionMethods.transact(),
        })

        const createOrderAction = createActions[1] as CreateOrderAction

        const order = await createOrderAction.createOrder()

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
        })

        expect(actions.length).to.eq(2)

        const approvalAction = actions[0]

        expect(approvalAction).to.deep.equal({
          type: "approval",
          token: secondTestErc1155.address,
          identifierOrCriteria: nftId,
          itemType: ItemType.ERC1155,
          transactionMethods: approvalAction.transactionMethods,
          operator: seaport.seaportAddress,
        })

        await fixture.publicClient.waitForTransactionReceipt({
          hash: await approvalAction.transactionMethods.transact(),
        })

        expect(
          await secondTestErc1155.read.isApprovedForAll([
            fulfiller,
            seaport.seaportAddress,
          ]),
        ).to.be.true

        const fulfillAction = actions[1]

        expect(fulfillAction).to.deep.equal({
          type: "exchange",
          transactionMethods: fulfillAction.transactionMethods,
        })

        const hash = await fulfillAction.transactionMethods.transact()
        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          publicClient: fixture.publicClient,
        })

        // Double check nft balances
        const [
          fulfillerOwnedAmount,
          fulfillerOwnedAmount2,
          offererOwnedAmount,
        ] = await Promise.all([
          testErc1155.read.balanceOf([fulfiller, nftId]),
          testErc1155.read.balanceOf([fulfiller, nftId2]),
          secondTestErc1155.read.balanceOf([offerer, nftId]),
        ])

        expect(
          [fulfillerOwnedAmount, fulfillerOwnedAmount2].every(
            balance => balance === erc1155Amount,
          ),
        ).to.be.true
        expect(offererOwnedAmount).to.eq(erc1155Amount)
      })
    })
    describe("Swapping ERC721 + WETH for ERC721 + WETH", () => {
      beforeEach(async () => {
        const { testErc721, testErc20 } = fixture

        // Mint 1 NFTs to offerer
        await testErc721.write.mint([offerer, nftId])
        await testErc20.write.mint([offerer, parseEther("10")])

        // Mint 1 NFT to fulfiller
        await testErc721.write.mint([fulfiller, nftId2])
        await testErc20.write.mint([fulfiller, parseEther("5")])

        standardCreateOrderInput = {
          startTime: 0n,
          offer: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
            },
            {
              token: testErc20.address,
              amount: parseEther("10"),
            },
          ],
          consideration: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId2,
            },
            {
              token: testErc20.address,
              amount: parseEther("5"),
            },
          ],
          // 2.5% fee
          fees: [{ recipient: zone, basisPoints: 250 }],
        }
      })

      it("ERC721 + WETH <=> ERC721 + WETH", async () => {
        const { seaport, testErc20, testErc721 } = fixture

        const { actions: createActions } = await seaport.createOrder(
          standardCreateOrderInput,
        )

        expect(createActions.length).to.eq(3)

        const createApprovalAction = createActions[0] as ApprovalAction

        expect(createApprovalAction).to.deep.equal({
          type: "approval",
          token: testErc721.address,
          identifierOrCriteria: nftId,
          itemType: ItemType.ERC721,
          transactionMethods: createApprovalAction.transactionMethods,
          operator: seaport.seaportAddress,
        })

        await fixture.publicClient.waitForTransactionReceipt({
          hash: await createApprovalAction.transactionMethods.transact(),
        })

        const createErc20ApprovalAction = createActions[1] as ApprovalAction

        expect(createErc20ApprovalAction).to.deep.equal({
          type: "approval",
          token: testErc20.address,
          identifierOrCriteria: 0n,
          itemType: ItemType.ERC20,
          transactionMethods: createErc20ApprovalAction.transactionMethods,
          operator: seaport.seaportAddress,
        })

        await fixture.publicClient.waitForTransactionReceipt({
          hash: await createErc20ApprovalAction.transactionMethods.transact(),
        })

        const createOrderAction = createActions[2] as CreateOrderAction

        const order = await createOrderAction.createOrder()

        const ownerToTokenToIdentifierBalances =
          await getBalancesForFulfillOrder(
            fixture.publicClient,
            order,
            fulfiller,
          )

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
        })

        expect(actions.length).to.eq(3)

        const approvalAction = actions[0]

        expect(approvalAction).to.deep.equal({
          type: "approval",
          token: testErc721.address,
          identifierOrCriteria: nftId2,
          itemType: ItemType.ERC721,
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
          await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
        ).to.eq(MAX_INT)

        const fulfillAction = actions[2]

        expect(fulfillAction).to.deep.equal({
          type: "exchange",
          transactionMethods: fulfillAction.transactionMethods,
        })

        const hash = await fulfillAction.transactionMethods.transact()
        const receipt = await fixture.publicClient.waitForTransactionReceipt({
          hash,
        })

        await verifyBalancesAfterFulfill({
          ownerToTokenToIdentifierBalances,
          order,
          fulfillerAddress: fulfiller,

          fulfillReceipt: receipt,
          publicClient: fixture.publicClient,
        })

        // Double check nft balances
        const [
          fulfillerOwned,
          fulfillerOwnedErc20Amount,
          offererOwned,
          offererOwnedErc20Amount,
          zoneOwnedErc20Amount,
        ] = await Promise.all([
          testErc721.read.ownerOf([nftId]),
          testErc20.read.balanceOf([fulfiller]),
          testErc721.read.ownerOf([nftId2]),
          testErc20.read.balanceOf([offerer]),
          testErc20.read.balanceOf([zone]),
        ])

        expect(fulfillerOwned).to.eq(fulfiller)
        // 2.5% fees were subtracted
        expect(fulfillerOwnedErc20Amount).to.eq(parseEther("9.75"))

        expect(offererOwned).to.eq(offerer)

        expect(offererOwnedErc20Amount).to.eq(parseEther("4.875"))

        expect(zoneOwnedErc20Amount).to.eq(parseEther(".375"))
      })
    })
  },
)
