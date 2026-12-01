import { expect } from "chai"
import { type Address, getContract, parseEther } from "viem"
import { ItemType, MAX_INT } from "../src/constants"
import type { CreateOrderInput, CurrencyItem } from "../src/types"
import { getTagFromDomain } from "../src/utils/usecase"
import { TestERC721, TestERC1155 } from "./utils/artifacts"
import {
  getBalancesForFulfillOrder,
  verifyBalancesAfterFulfill,
} from "./utils/balance"
import { describeWithFixture, type Fixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to buy now or accept an offer for a bundle of items",
  fixture => {
    let offerer: Address
    let zone: Address
    let fulfiller: Address

    let secondTestErc721: Fixture["testErc721"]
    let secondTestErc1155: Fixture["testErc1155"]
    let standardCreateOrderInput: CreateOrderInput

    const nftId = 1n
    const nftId2 = 2n
    const erc1155Amount = 3n

    const ENS_VISION_DOMAIN = "ens.vision"

    beforeEach(async () => {
      const { accounts, deploy, publicClient, walletClient } = fixture
      ;[offerer, zone, fulfiller] = accounts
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

    describe("A bundle of ERC721s is to be transferred", () => {
      describe("[Buy now] I want to buy a bundle of ERC721s", () => {
        beforeEach(async () => {
          const { testErc721 } = fixture

          // Mint 3 NFTs to offerer
          await testErc721.write.mint([offerer, nftId])
          await testErc721.write.mint([offerer, nftId2])
          await secondTestErc721.write.mint([offerer, nftId])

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
              {
                itemType: ItemType.ERC721,
                token: secondTestErc721.address,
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
            account: fulfiller,
            domain: ENS_VISION_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action).to.deep.equal({
            type: "exchange",
            transactionMethods: action.transactionMethods,
          })

          const transaction = await action.transactionMethods.transact()

          expect(
            (
              await fixture.publicClient.getTransaction({ hash: transaction })
            ).input.slice(-8),
          ).to.eq(getTagFromDomain(ENS_VISION_DOMAIN).slice(2))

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

          // Double check nft balances
          const owners = await Promise.all([
            testErc721.read.ownerOf([nftId]),
            testErc721.read.ownerOf([nftId2]),
            secondTestErc721.read.ownerOf([nftId]),
          ])

          expect(owners.every(owner => owner === fulfiller)).to.be.true
        })

        it("ERC721 <=> ERC20", async () => {
          const { seaport, testErc20, testErc721 } = fixture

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

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(
              fixture.publicClient,
              order,
              fulfiller,
            )

          const { actions } = await seaport.fulfillOrder({
            order,
            account: fulfiller,
            domain: ENS_VISION_DOMAIN,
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
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[1]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const transaction = await fulfillAction.transactionMethods.transact()

          expect(
            (
              await fixture.publicClient.getTransaction({ hash: transaction })
            ).input.slice(-8),
          ).to.eq(getTagFromDomain(ENS_VISION_DOMAIN).slice(2))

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

          // Double check nft balances
          const owners = await Promise.all([
            testErc721.read.ownerOf([nftId]),
            testErc721.read.ownerOf([nftId2]),
            secondTestErc721.read.ownerOf([nftId]),
          ])

          expect(owners.every(owner => owner === fulfiller)).to.be.true
        })
      })

      describe("[Accept offer] I want to accept an offer for my bundle of ERC721s", () => {
        beforeEach(async () => {
          const { testErc20, testErc721 } = fixture

          // Mint 3 NFTs to fulfiller
          await testErc721.write.mint([fulfiller, nftId])
          await testErc721.write.mint([fulfiller, nftId2])
          await secondTestErc721.write.mint([fulfiller, nftId])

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
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId2,
                recipient: offerer,
              },
              {
                itemType: ItemType.ERC721,
                token: secondTestErc721.address,
                identifier: nftId,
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
            account: fulfiller,
            domain: ENS_VISION_DOMAIN,
          })

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc721.address,
            identifierOrCriteria: nftId2,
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
            token: secondTestErc721.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC721,
            transactionMethods: secondApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await secondApprovalAction.transactionMethods.transact()

          expect(
            await secondTestErc721.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          // We also need to approve ERC-20 as we send that out as fees..
          const thirdApprovalAction = actions[2]

          expect(thirdApprovalAction).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: thirdApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await thirdApprovalAction.transactionMethods.transact()

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[3]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const transaction = await fulfillAction.transactionMethods.transact()

          expect(
            (
              await fixture.publicClient.getTransaction({ hash: transaction })
            ).input.slice(-8),
          ).to.eq(getTagFromDomain(ENS_VISION_DOMAIN).slice(2))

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

          // Double check nft balances
          const owners = await Promise.all([
            testErc721.read.ownerOf([nftId]),
            testErc721.read.ownerOf([nftId2]),
            secondTestErc721.read.ownerOf([nftId]),
          ])

          expect(owners.every(owner => owner === offerer)).to.be.true
        })
      })
    })

    describe("A bundle of ERC721s and ERC1155s is to be transferred", () => {
      describe("[Buy now] I want to buy a bundle of ERC721s and ERC1155s", () => {
        beforeEach(async () => {
          const { testErc721, testErc1155 } = fixture

          // Mint 3 NFTs to offerer
          await testErc721.write.mint([offerer, nftId])
          await secondTestErc721.write.mint([offerer, nftId])
          await testErc1155.write.mint([offerer, nftId, erc1155Amount])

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
                token: secondTestErc721.address,
                identifier: nftId,
              },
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

        it("ERC721 + ERC1155 <=> ETH", async () => {
          const { seaport, testErc721, testErc1155 } = fixture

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
            domain: ENS_VISION_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action.type).eq("exchange")

          const transaction = await action.transactionMethods.transact()

          expect(
            (
              await fixture.publicClient.getTransaction({ hash: transaction })
            ).input.slice(-8),
          ).to.eq(getTagFromDomain(ENS_VISION_DOMAIN).slice(2))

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

          // Double check nft balances
          const owners = await Promise.all([
            testErc721.read.ownerOf([nftId]),
            secondTestErc721.read.ownerOf([nftId]),
            testErc1155.read.balanceOf([fulfiller, nftId]),
          ])

          expect(
            owners.every(
              ownerOrBalance =>
                ownerOrBalance === fulfiller ||
                erc1155Amount === ownerOrBalance,
            ),
          ).to.be.true
        })

        it("ERC721 + ERC1155 <=> ERC20", async () => {
          const { seaport, testErc20, testErc721, testErc1155 } = fixture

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

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(
              fixture.publicClient,
              order,
              fulfiller,
            )

          const { actions } = await seaport.fulfillOrder({
            order,
            account: fulfiller,
            domain: ENS_VISION_DOMAIN,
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
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[1]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const transaction = await fulfillAction.transactionMethods.transact()

          expect(
            (
              await fixture.publicClient.getTransaction({ hash: transaction })
            ).input.slice(-8),
          ).to.eq(getTagFromDomain(ENS_VISION_DOMAIN).slice(2))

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

          // Double check nft balances
          const owners = await Promise.all([
            testErc721.read.ownerOf([nftId]),
            secondTestErc721.read.ownerOf([nftId]),
            testErc1155.read.balanceOf([fulfiller, nftId]),
          ])

          expect(
            owners.every(
              ownerOrBalance =>
                ownerOrBalance === fulfiller ||
                erc1155Amount === ownerOrBalance,
            ),
          ).to.be.true
        })
      })

      describe("[Accept offer] I want to accept an offer for my bundle of ERC721s and ERC1155s", () => {
        beforeEach(async () => {
          const { testErc20, testErc721, testErc1155 } = fixture

          // Mint 3 NFTs to fulfiller
          await testErc721.write.mint([fulfiller, nftId])
          await secondTestErc721.write.mint([fulfiller, nftId])
          await testErc1155.write.mint([fulfiller, nftId, erc1155Amount])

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
              {
                itemType: ItemType.ERC721,
                token: secondTestErc721.address,
                identifier: nftId,
                recipient: offerer,
              },
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId,
                amount: erc1155Amount,
                recipient: offerer,
              },
            ],
            // 2.5% fee
            fees: [{ recipient: zone, basisPoints: 250 }],
          }
        })

        it("ERC20 <=> ERC721 + ERC1155", async () => {
          const { seaport, testErc721, testErc1155, testErc20 } = fixture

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
            domain: ENS_VISION_DOMAIN,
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
            token: secondTestErc721.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC721,
            transactionMethods: secondApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await secondApprovalAction.transactionMethods.transact()

          expect(
            await secondTestErc721.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          const thirdApprovalAction = actions[2]

          expect(thirdApprovalAction).to.deep.equal({
            type: "approval",
            token: testErc1155.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC1155,
            transactionMethods: thirdApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await thirdApprovalAction.transactionMethods.transact()

          expect(
            await testErc1155.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          // We also need to approve ERC-20 as we send that out as fees..
          const fourthApprovalAction = actions[3]

          expect(fourthApprovalAction).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: fourthApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await fourthApprovalAction.transactionMethods.transact()

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[4]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const transaction = await fulfillAction.transactionMethods.transact()

          expect(
            (
              await fixture.publicClient.getTransaction({ hash: transaction })
            ).input.slice(-8),
          ).to.eq(getTagFromDomain(ENS_VISION_DOMAIN).slice(2))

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

          // Double check nft balances
          const owners = await Promise.all([
            testErc721.read.ownerOf([nftId]),
            secondTestErc721.read.ownerOf([nftId]),
            testErc1155.read.balanceOf([offerer, nftId]),
          ])

          expect(
            owners.every(
              ownerOrBalance =>
                ownerOrBalance === offerer || erc1155Amount === ownerOrBalance,
            ),
          ).to.be.true
        })
      })
    })

    describe("A bundle of ERC1155s is to be transferred", () => {
      describe("[Buy now] I want to buy a bundle of ERC1155s", () => {
        beforeEach(async () => {
          const { testErc1155 } = fixture

          // Mint 3 NFTs to offerer
          await testErc1155.write.mint([offerer, nftId, erc1155Amount])
          await testErc1155.write.mint([offerer, nftId2, erc1155Amount])
          await secondTestErc1155.write.mint([offerer, nftId, erc1155Amount])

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
              {
                itemType: ItemType.ERC1155,
                token: secondTestErc1155.address,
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

        it("ERC1155 <=> ETH", async () => {
          const { seaport, testErc1155 } = fixture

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
            domain: ENS_VISION_DOMAIN,
          })

          expect(actions.length).to.eq(1)

          const action = actions[0]

          expect(action.type).eq("exchange")

          const transaction = await action.transactionMethods.transact()

          expect(
            (
              await fixture.publicClient.getTransaction({ hash: transaction })
            ).input.slice(-8),
          ).to.eq(getTagFromDomain(ENS_VISION_DOMAIN).slice(2))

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

          // Double check nft balances
          const owners = await Promise.all([
            testErc1155.read.balanceOf([fulfiller, nftId]),
            testErc1155.read.balanceOf([fulfiller, nftId2]),
            secondTestErc1155.read.balanceOf([fulfiller, nftId]),
          ])

          expect(owners.every(balance => erc1155Amount === balance)).to.be.true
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

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(
              fixture.publicClient,
              order,
              fulfiller,
            )

          const { actions } = await seaport.fulfillOrder({
            order,
            account: fulfiller,
            domain: ENS_VISION_DOMAIN,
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
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[1]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const transaction = await fulfillAction.transactionMethods.transact()

          expect(
            (
              await fixture.publicClient.getTransaction({ hash: transaction })
            ).input.slice(-8),
          ).to.eq(getTagFromDomain(ENS_VISION_DOMAIN).slice(2))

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

          // Double check nft balances
          const owners = await Promise.all([
            testErc1155.read.balanceOf([fulfiller, nftId]),
            testErc1155.read.balanceOf([fulfiller, nftId2]),
            secondTestErc1155.read.balanceOf([fulfiller, nftId]),
          ])

          expect(owners.every(balance => erc1155Amount === balance)).to.be.true
        })
      })

      describe("[Accept offer] I want to accept an offer for my bundle of ERC1155s", () => {
        beforeEach(async () => {
          const { testErc20, testErc1155 } = fixture

          // Mint 3 NFTs to fulfiller
          await testErc1155.write.mint([fulfiller, nftId, erc1155Amount])
          await testErc1155.write.mint([fulfiller, nftId2, erc1155Amount])
          await secondTestErc1155.write.mint([fulfiller, nftId, erc1155Amount])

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
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId,
                amount: erc1155Amount,
                recipient: offerer,
              },
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId2,
                amount: erc1155Amount,
                recipient: offerer,
              },
              {
                itemType: ItemType.ERC1155,
                token: secondTestErc1155.address,
                identifier: nftId,
                amount: erc1155Amount,
                recipient: offerer,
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

          const ownerToTokenToIdentifierBalances =
            await getBalancesForFulfillOrder(
              fixture.publicClient,
              order,
              fulfiller,
            )

          const { actions } = await seaport.fulfillOrder({
            order,
            account: fulfiller,
            domain: ENS_VISION_DOMAIN,
          })

          const approvalAction = actions[0]

          expect(approvalAction).to.deep.equal({
            type: "approval",
            token: testErc1155.address,
            identifierOrCriteria: nftId2,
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
            token: secondTestErc1155.address,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC1155,
            transactionMethods: secondApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await secondApprovalAction.transactionMethods.transact()

          expect(
            await secondTestErc1155.read.isApprovedForAll([
              fulfiller,
              seaport.seaportAddress,
            ]),
          ).to.be.true

          // We also need to approve ERC-20 as we send that out as fees..
          const thirdApprovalAction = actions[2]

          expect(thirdApprovalAction).to.deep.equal({
            type: "approval",
            token: testErc20.address,
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            transactionMethods: thirdApprovalAction.transactionMethods,
            operator: seaport.seaportAddress,
          })

          await thirdApprovalAction.transactionMethods.transact()

          expect(
            await testErc20.read.allowance([fulfiller, seaport.seaportAddress]),
          ).to.eq(MAX_INT)

          const fulfillAction = actions[3]

          expect(fulfillAction).to.be.deep.equal({
            type: "exchange",
            transactionMethods: fulfillAction.transactionMethods,
          })

          const transaction = await fulfillAction.transactionMethods.transact()

          expect(
            (
              await fixture.publicClient.getTransaction({ hash: transaction })
            ).input.slice(-8),
          ).to.eq(getTagFromDomain(ENS_VISION_DOMAIN).slice(2))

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

          // Double check nft balances
          const owners = await Promise.all([
            testErc1155.read.balanceOf([offerer, nftId]),
            testErc1155.read.balanceOf([offerer, nftId2]),
            secondTestErc1155.read.balanceOf([offerer, nftId]),
          ])

          expect(owners.every(balance => erc1155Amount === balance)).to.be.true
        })
      })
    })
  },
)
