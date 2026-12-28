import { expect } from "chai"
import {
  type Address,
  encodeAbiParameters,
  getContract,
  type Hex,
  keccak256,
  parseEther,
  zeroAddress,
  zeroHash,
} from "viem"
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts"
import { conduitControllerAbi } from "../src/abi"
import { ItemType, MAX_INT, NO_CONDUIT, OrderType } from "../src/constants"
import { Seaport } from "../src/seaport"
import type {
  ApprovalAction,
  BasicErc721Item,
  CreateBulkOrdersAction,
  CreateOrderInput,
} from "../src/types"
import { getApprovalActions } from "../src/utils/approval"
import { generateRandomSalt } from "../src/utils/order"
import { TestERC1271WrappedWallet } from "./utils/artifacts"
import { describeWithFixture } from "./utils/setup"
import { wrappedDigestAccount } from "./utils/wrapped-digest-signer"

describeWithFixture(
  "As a user I want to create bulk orders with one signature",
  fixture => {
    it("should create the orders after setting needed approvals", async () => {
      const { seaportContract, seaport, testErc721, accounts } = fixture

      const [offerer, zone, randomSigner] = accounts

      const nftId1 = 1n
      const nftId2 = 2n
      const nftId3 = 3n
      const nftIds = [nftId1, nftId2, nftId3]
      for (const nftId of nftIds) {
        await testErc721.write.mint([offerer, nftId])
      }

      const startTime = 0n
      const endTime = MAX_INT
      const salt = generateRandomSalt()

      const order = {
        startTime,
        endTime,
        salt,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: nftId1,
          } as BasicErc721Item,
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

      const orders = [
        order,
        { ...order, offer: [{ ...order.offer[0], identifier: nftId2 }] },
        { ...order, offer: [{ ...order.offer[0], identifier: nftId3 }] },
      ]

      const { actions } = await seaport.createBulkOrders(orders)

      // Expect only one approval action for the collection of tokens nftId1-nftId3
      expect(actions.filter(a => a.type === "approval")).to.have.lengthOf(1)

      const approvalAction = actions[0] as ApprovalAction

      expect(approvalAction).to.be.deep.equal({
        type: "approval",
        token: testErc721.address,
        identifierOrCriteria: nftId1,
        itemType: ItemType.ERC721,
        transactionMethods: approvalAction.transactionMethods,
        operator: seaportContract.address,
      })

      await fixture.publicClient.waitForTransactionReceipt({
        hash: await approvalAction.transactionMethods.transact(),
      })

      // NFT should now be approved
      expect(
        await testErc721.read.isApprovedForAll([
          offerer,
          seaportContract.address,
        ]),
      ).to.be.true

      const createOrderAction = actions[1] as CreateBulkOrdersAction
      const createdOrders = await createOrderAction.createBulkOrders()

      expect(createOrderAction.type).to.equal("createBulk")

      // Validate each order
      for (const [index, order] of createdOrders.entries()) {
        expect(order).to.deep.equal({
          parameters: {
            consideration: [
              {
                // Fees were deducted
                endAmount: parseEther("9.75"),
                identifierOrCriteria: 0n,
                itemType: ItemType.NATIVE,
                recipient: offerer,
                startAmount: parseEther("9.75"),
                token: zeroAddress,
              },
              {
                endAmount: parseEther(".25"),
                identifierOrCriteria: 0n,
                itemType: ItemType.NATIVE,
                recipient: zone,
                startAmount: parseEther(".25"),
                token: zeroAddress,
              },
            ],
            endTime,
            offer: [
              {
                endAmount: 1n,
                identifierOrCriteria: nftIds[index],
                itemType: ItemType.ERC721,
                startAmount: 1n,
                token: testErc721.address,
              },
            ],
            offerer,
            orderType: OrderType.FULL_OPEN,
            salt,
            startTime,
            totalOriginalConsiderationItems: 2n,
            zone: zeroAddress,
            zoneHash: zeroHash,
            conduitKey: NO_CONDUIT,
            counter: 0n,
          },
          signature: order.signature,
        })

        const { result: isValid } = await seaportContract.simulate.validate(
          [
            [
              {
                parameters: {
                  ...order.parameters,
                  totalOriginalConsiderationItems: BigInt(
                    order.parameters.consideration.length,
                  ),
                },
                signature: order.signature,
              },
            ],
          ],
          { account: randomSigner },
        )

        expect(isValid).to.be.true
      }
    })

    it("should not dedupe approval actions with the same token but different operators", async () => {
      const {
        seaportContract,
        testErc721,
        accounts,
        publicClient,
        walletClient,
      } = fixture
      const [signer] = accounts

      const token = testErc721.address
      const seaportOperator = seaportContract.address
      const conduitOperator = "0x000000000000000000000000000000000000dEaD"

      const approvalActions = getApprovalActions(
        [
          {
            token,
            operator: seaportOperator,
            itemType: ItemType.ERC721,
            identifierOrCriteria: 1n,
            requiredApprovedAmount: 1n,
            approvedAmount: 0n,
          },
          {
            token,
            operator: conduitOperator,
            itemType: ItemType.ERC721,
            identifierOrCriteria: 2n,
            requiredApprovedAmount: 1n,
            approvedAmount: 0n,
          },
        ],
        false,
        { publicClient, walletClient },
        signer,
      )

      expect(approvalActions).to.have.lengthOf(2)
      expect(approvalActions.map(action => action.operator)).to.deep.equal([
        seaportOperator,
        conduitOperator,
      ])
    })

    it("does not mutate caller's CreateOrderInput objects", async () => {
      const { seaport, testErc721, accounts } = fixture

      const [offerer, zone] = accounts

      await testErc721.write.mint([offerer, 1n])

      const input: CreateOrderInput = {
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: 1n,
          },
        ],
        consideration: [
          {
            amount: parseEther("1"),
            recipient: offerer,
          },
        ],
        fees: [{ recipient: zone, basisPoints: 250 }],
      }

      // counter is intentionally absent — caller did not set it
      expect(input.counter).to.be.undefined

      await seaport.createBulkOrders([input], { account: offerer })

      // Regression: input.counter ??= offererCounter mutated the caller's object.
      // After the fix (spread copy), the original must remain untouched.
      expect(input.counter).to.be.undefined
    })
    it("exactApproval: true sums ERC20 required amounts across all bulk orders", async () => {
      // Regression: with exactApproval=true, createBulkOrders was deduping
      // ERC20 approval actions by token+operator key and keeping only the
      // FIRST order's amount.  If a second order offered more of the same
      // token, its approve() would under-approve and every subsequent
      // fulfillment would revert with an insufficient-allowance error.
      //
      // After the fix, the single approval action that survives dedup must
      // carry the SUM of all orders' required amounts.
      const { seaport, seaportContract, testErc20, accounts, publicClient } =
        fixture

      const [offerer] = accounts

      const order1Amount = parseEther("100")
      const order2Amount = parseEther("200")
      const totalAmount = order1Amount + order2Amount

      await testErc20.write.mint([offerer, totalAmount])

      const operator = seaportContract.address
      const erc20Address = testErc20.address
      const offererAddress = offerer

      const makeOrder = (amount: bigint): CreateOrderInput => ({
        offer: [
          {
            token: erc20Address,
            amount,
          },
        ],
        consideration: [
          {
            amount: parseEther("1"),
            recipient: offererAddress,
          },
        ],
      })

      const { actions } = await seaport.createBulkOrders(
        [makeOrder(order1Amount), makeOrder(order2Amount)],
        { account: offererAddress, exactApproval: true },
      )

      const approvalActions = actions.filter(a => a.type === "approval")

      // Should be exactly one approval action (one ERC20 token, one operator).
      expect(approvalActions).to.have.lengthOf(1)

      // Execute the approval and verify the on-chain allowance equals the SUM.
      await publicClient.waitForTransactionReceipt({
        hash: await approvalActions[0].transactionMethods.transact(),
      })

      const allowance = await testErc20.read.allowance([
        offererAddress,
        operator,
      ])
      expect(allowance).to.equal(
        totalAmount,
        "approval must cover the sum of both orders, not just the first",
      )
    })

    const allowanceAfterBulkErc20Orders = async (
      existingAllowance: bigint,
      orderAmounts: bigint[],
    ) => {
      const { seaport, seaportContract, testErc20, accounts, publicClient } =
        fixture
      const [offerer] = accounts
      const offererAddress = offerer
      const operator = seaportContract.address
      const erc20Address = testErc20.address

      await testErc20.write.mint([
        offererAddress,
        orderAmounts.reduce((sum, amount) => sum + amount, 0n),
      ])
      await publicClient.waitForTransactionReceipt({
        hash: await testErc20.write.approve([operator, existingAllowance], {
          account: offerer,
        }),
      })

      const { actions } = await seaport.createBulkOrders(
        orderAmounts.map(amount => ({
          offer: [{ token: erc20Address, amount }],
          consideration: [
            { amount: parseEther("1"), recipient: offererAddress },
          ],
        })),
        { account: offererAddress, exactApproval: true },
      )

      const approvalActions = actions.filter(a => a.type === "approval")
      for (const approval of approvalActions) {
        await publicClient.waitForTransactionReceipt({
          hash: await approval.transactionMethods.transact(),
        })
      }

      return {
        approvalActions,
        allowance: await testErc20.read.allowance([offererAddress, operator]),
      }
    }

    it("exactApproval: true approves the batch total when the existing allowance covers only some orders", async () => {
      const { approvalActions, allowance } =
        await allowanceAfterBulkErc20Orders(parseEther("150"), [
          parseEther("100"),
          parseEther("200"),
        ])

      expect(approvalActions).to.have.lengthOf(1)
      expect(allowance).to.equal(parseEther("300"))
    })

    it("exactApproval: true adds an approval when the existing allowance covers each order but not the batch", async () => {
      const { approvalActions, allowance } =
        await allowanceAfterBulkErc20Orders(parseEther("250"), [
          parseEther("100"),
          parseEther("200"),
        ])

      expect(approvalActions).to.have.lengthOf(1)
      expect(allowance).to.equal(parseEther("300"))
    })

    it("exactApproval: true adds no approval when the existing allowance covers the batch total", async () => {
      const { approvalActions, allowance } =
        await allowanceAfterBulkErc20Orders(parseEther("300"), [
          parseEther("100"),
          parseEther("200"),
        ])

      expect(approvalActions).to.have.lengthOf(0)
      expect(allowance).to.equal(parseEther("300"))
    })

    it("exactApproval: true approves each operator only what its own orders spend", async () => {
      const {
        seaportContract,
        domainRegistry,
        testErc20,
        accounts,
        publicClient,
        walletClient,
      } = fixture
      const [offerer] = accounts
      const offererAddress = offerer
      const erc20Address = testErc20.address

      const conduitKey: Hex = `${offererAddress.toLowerCase() as Hex}${"00".repeat(11)}01`
      const [, , controllerAddress] = await seaportContract.read.information()
      const controller = getContract({
        address: controllerAddress,
        abi: conduitControllerAbi,
        client: { public: publicClient, wallet: walletClient },
      })
      await publicClient.waitForTransactionReceipt({
        hash: await controller.write.createConduit(
          [conduitKey, offererAddress],
          { account: offerer },
        ),
      })
      const [conduit] = await controller.read.getConduit([conduitKey])

      const seaport = new Seaport({
        publicClient,
        walletClient,
        seaportAddress: seaportContract.address,
        domainRegistryAddress: domainRegistry.address,
        conduitKeyToConduit: { [conduitKey]: conduit },
      })

      await testErc20.write.mint([offererAddress, parseEther("300")])

      const order = (key: Hex, amount: bigint): CreateOrderInput => ({
        conduitKey: key,
        offer: [{ token: erc20Address, amount }],
        consideration: [{ amount: parseEther("1"), recipient: offererAddress }],
      })

      const { actions } = await seaport.createBulkOrders(
        [
          order(NO_CONDUIT, parseEther("100")),
          order(conduitKey, parseEther("200")),
        ],
        { account: offererAddress, exactApproval: true },
      )

      for (const action of actions.filter(a => a.type === "approval")) {
        await publicClient.waitForTransactionReceipt({
          hash: await action.transactionMethods.transact(),
        })
      }

      expect(
        await testErc20.read.allowance([
          offererAddress,
          seaportContract.address,
        ]),
      ).to.equal(parseEther("100"))
      expect(
        await testErc20.read.allowance([offererAddress, conduit]),
      ).to.equal(parseEther("200"))
    })

    it("adds no approval actions when order creation checks are turned off", async () => {
      const { seaport, testErc20, accounts } = fixture
      const [offerer] = accounts
      const offererAddress = offerer

      ;(seaport as any).config.balanceAndApprovalChecksOnOrderCreation = false

      const { actions } = await seaport.createBulkOrders(
        [
          {
            offer: [
              {
                token: testErc20.address,
                amount: parseEther("100"),
              },
            ],
            consideration: [
              { amount: parseEther("1"), recipient: offererAddress },
            ],
          },
        ],
        { account: offererAddress, exactApproval: true },
      )

      expect(actions.map(action => action.type)).to.deep.equal(["createBulk"])
    })
    it("creates the orders for the account passed in, not the signer, like createOrder does", async () => {
      const {
        seaportContract,
        domainRegistry,
        testErc721,
        testErc20,
        accounts,
        publicClient,
        walletClient,
        deploy,
      } = fixture
      const [, zone] = accounts

      // A contract wallet whose owner key signs for it, as in the createOrder
      // test for a wallet that only accepts its 65 byte signature.
      const walletOwnerKey = generatePrivateKey()
      const walletAddress: Address = await deploy(TestERC1271WrappedWallet, [
        privateKeyToAddress(walletOwnerKey),
      ])

      const walletSigner = wrappedDigestAccount(walletOwnerKey, digest =>
        keccak256(
          encodeAbiParameters(
            [{ type: "address" }, { type: "bytes32" }],
            [walletAddress, digest],
          ),
        ),
      )
      const walletSeaport = new Seaport({
        publicClient,
        walletClient,
        seaportAddress: seaportContract.address,
        domainRegistryAddress: domainRegistry.address,
        balanceAndApprovalChecksOnOrderCreation: false,
      })

      const input = (nftId: bigint): CreateOrderInput => ({
        startTime: 0n,
        endTime: MAX_INT,
        salt: generateRandomSalt(),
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
          },
        ],
        fees: [{ recipient: zone, basisPoints: 250 }],
      })

      // createOrder takes the account passed in as the offerer.
      const single = await (
        await walletSeaport.createOrder(input(1n), {
          account: walletSigner,
          offerer: walletAddress,
        })
      ).executeAllActions()
      expect(single.parameters.offerer).to.equal(walletAddress)

      // createBulkOrders has to do the same, or it signs orders that commit
      // the signer's own assets instead of the account the caller named.
      const bulk = await (
        await walletSeaport.createBulkOrders([input(2n), input(3n)], {
          account: walletSigner,
          offerer: walletAddress,
        })
      ).executeAllActions()

      for (const order of bulk) {
        expect(order.parameters.offerer).to.equal(walletAddress)
        expect(order.parameters.consideration[0].recipient).to.equal(
          walletAddress,
        )
      }
    })

    it("does not request another approval when the same ERC721 token is listed in multiple bulk orders with a single-token approval", async () => {
      const {
        seaport,
        seaportContract,
        testErc721,
        testErc20,
        accounts,
        publicClient,
      } = fixture
      const [offerer, , fulfiller] = accounts
      const nftId = 1n

      await testErc721.write.mint([offerer, nftId])
      await publicClient.waitForTransactionReceipt({
        hash: await testErc721.write.approve([seaportContract.address, nftId], {
          account: offerer,
        }),
      })

      const ethListing: CreateOrderInput = {
        startTime: 0n,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: nftId,
          },
        ],
        consideration: [{ amount: parseEther("1"), recipient: offerer }],
      }
      const erc20Listing: CreateOrderInput = {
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
            amount: parseEther("100"),
            token: testErc20.address,
            recipient: offerer,
          },
        ],
      }

      const defaultApproval = await seaport.createBulkOrders(
        [ethListing, erc20Listing],
        { account: offerer },
      )
      expect(defaultApproval.actions.map(action => action.type)).to.deep.equal([
        "createBulk",
      ])

      const exact = await seaport.createBulkOrders([ethListing, erc20Listing], {
        account: offerer,
        exactApproval: true,
      })
      expect(exact.actions.map(action => action.type)).to.deep.equal([
        "createBulk",
      ])

      const [signedEthListing] = await exact.executeAllActions()
      const { executeAllActions: fulfill } = await seaport.fulfillOrder({
        order: signedEthListing,
        account: fulfiller,
      })
      await publicClient.waitForTransactionReceipt({ hash: await fulfill() })

      expect(await testErc721.read.ownerOf([nftId])).to.equal(fulfiller)
      expect(
        await testErc721.read.isApprovedForAll([
          offerer,
          seaportContract.address,
        ]),
      ).to.be.false
    })

    it("does not throw SIGNER_CANNOT_APPROVE when another offerer already granted a single-token ERC721 approval", async () => {
      const { seaport, seaportContract, testErc721, accounts, publicClient } =
        fixture
      const [signer, offerer] = accounts
      const nftId = 1n

      await testErc721.write.mint([offerer, nftId])
      await publicClient.waitForTransactionReceipt({
        hash: await testErc721.write.approve([seaportContract.address, nftId], {
          account: offerer,
        }),
      })

      const listing = (price: bigint): CreateOrderInput => ({
        startTime: 0n,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: nftId,
          },
        ],
        consideration: [{ amount: price, recipient: offerer }],
      })

      const { actions } = await seaport.createBulkOrders(
        [listing(parseEther("1")), listing(parseEther("2"))],
        { account: signer, offerer },
      )

      expect(actions.map(action => action.type)).to.deep.equal(["createBulk"])
    })

    it("exactApproval: true approves only the unapproved ERC721 token in a mixed bulk batch", async () => {
      const { seaport, seaportContract, testErc721, accounts, publicClient } =
        fixture
      const [offerer] = accounts

      await testErc721.write.mint([offerer, 1n])
      await testErc721.write.mint([offerer, 2n])
      await publicClient.waitForTransactionReceipt({
        hash: await testErc721.write.approve([seaportContract.address, 1n], {
          account: offerer,
        }),
      })

      const listing = (nftId: bigint, price: bigint): CreateOrderInput => ({
        startTime: 0n,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: nftId,
          },
        ],
        consideration: [{ amount: price, recipient: offerer }],
      })

      const { actions } = await seaport.createBulkOrders(
        [
          listing(1n, parseEther("1")),
          listing(1n, parseEther("2")),
          listing(2n, parseEther("3")),
        ],
        { account: offerer, exactApproval: true },
      )

      const approvalActions = actions.filter(
        action => action.type === "approval",
      )
      expect(approvalActions).to.have.lengthOf(1)
      expect(approvalActions[0].identifierOrCriteria).to.equal(2n)
    })

    it("still requires collection approval when a bulk batch combines single-token approved ERC721 token 0 with a wildcard criteria offer", async () => {
      const { seaport, seaportContract, testErc721, accounts, publicClient } =
        fixture
      const [offerer] = accounts

      await testErc721.write.mint([offerer, 0n])
      await testErc721.write.mint([offerer, 1n])
      await publicClient.waitForTransactionReceipt({
        hash: await testErc721.write.approve([seaportContract.address, 0n], {
          account: offerer,
        }),
      })

      const { actions, executeApprovals } = await seaport.createBulkOrders(
        [
          {
            startTime: 0n,
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: 0n,
              },
            ],
            consideration: [{ amount: parseEther("1"), recipient: offerer }],
          },
          {
            startTime: 0n,
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifiers: [],
              },
            ],
            consideration: [{ amount: parseEther("2"), recipient: offerer }],
          },
        ],
        { account: offerer },
      )

      const approvalActions = actions.filter(
        action => action.type === "approval",
      )
      expect(approvalActions).to.have.lengthOf(1)
      expect(approvalActions[0].itemType).to.equal(
        ItemType.ERC721_WITH_CRITERIA,
      )

      await executeApprovals()
      expect(
        await testErc721.read.isApprovedForAll([
          offerer,
          seaportContract.address,
        ]),
      ).to.be.true
    })
  },
)
