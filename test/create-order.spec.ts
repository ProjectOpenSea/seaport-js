import { expect } from "chai"
import {
  type Address,
  encodeAbiParameters,
  getAddress,
  getContract,
  keccak256,
  parseEther,
  parseSignature,
  serializeCompactSignature,
  signatureToCompactSignature,
  size,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem"
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts"
import { ItemType, MAX_INT, NO_CONDUIT, OrderType } from "../src/constants"
import { SeaportError } from "../src/errors"
import { Seaport } from "../src/seaport"
import type {
  ApprovalAction,
  CreateOrderAction,
  CreateOrderInput,
} from "../src/types"
import { generateRandomSalt } from "../src/utils/order"
import { TestERC1271WrappedWallet } from "./utils/artifacts"
import { OPENSEA_DOMAIN, OPENSEA_DOMAIN_TAG } from "./utils/constants"
import { describeWithFixture } from "./utils/setup"
import { wrappedDigestAccount } from "./utils/wrapped-digest-signer"

describeWithFixture("As a user I want to create an order", fixture => {
  it("should create the order after setting needed approvals", async () => {
    const { seaportContract, seaport, testErc721, accounts } = fixture

    const [offerer, zone, randomSigner] = accounts
    const nftId = 1n
    await testErc721.write.mint([offerer, nftId])
    const startTime = 0n
    const endTime = MAX_INT
    const salt = generateRandomSalt()

    const { actions } = await seaport.createOrder({
      startTime,
      endTime,
      salt,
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
    })

    const approvalAction = actions[0] as ApprovalAction

    expect(approvalAction).to.be.deep.equal({
      type: "approval",
      token: testErc721.address,
      identifierOrCriteria: nftId,
      itemType: ItemType.ERC721,
      transactionMethods: approvalAction.transactionMethods,
      operator: seaportContract.address,
    })

    await approvalAction.transactionMethods.transact()

    // NFT should now be approved
    expect(
      await testErc721.read.isApprovedForAll([
        offerer,
        seaportContract.address,
      ]),
    ).to.be.true

    const createOrderAction = actions[1] as CreateOrderAction
    const order = await createOrderAction.createOrder()

    expect(createOrderAction.type).to.equal("create")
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
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC721,
            startAmount: 1n,
            token: testErc721.address,
          },
        ],
        offerer: offerer,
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
  })

  it("should create an order that offers ERC20 for ERC721", async () => {
    const { seaportContract, seaport, testErc20, testErc721, accounts } =
      fixture

    const [offerer, zone, randomSigner] = accounts
    const nftId = 1n
    await testErc20.write.mint([offerer, parseEther("10")])
    await testErc721.write.mint([randomSigner, nftId])
    const startTime = 0n
    const endTime = MAX_INT
    const salt = generateRandomSalt()

    const { actions } = await seaport.createOrder({
      startTime,
      endTime,
      salt,
      offer: [
        {
          token: testErc20.address,
          amount: parseEther("10"),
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
    })

    const approvalAction = actions[0] as ApprovalAction

    expect(approvalAction).to.be.deep.equal({
      type: "approval",
      token: testErc20.address,
      identifierOrCriteria: 0n,
      itemType: ItemType.ERC20,
      transactionMethods: approvalAction.transactionMethods,
      operator: seaportContract.address,
    })

    await approvalAction.transactionMethods.transact()

    // NFT should now be approved
    expect(
      await testErc20.read.allowance([offerer, seaportContract.address]),
    ).to.eq(MAX_INT)

    const createOrderAction = actions[1] as CreateOrderAction
    const order = await createOrderAction.createOrder()

    expect(createOrderAction.type).to.equal("create")
    expect(order).to.deep.equal({
      parameters: {
        consideration: [
          {
            endAmount: 1n,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC721,
            startAmount: 1n,
            token: testErc721.address,
            recipient: offerer,
          },
          {
            endAmount: parseEther(".25"),
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            recipient: zone,
            startAmount: parseEther(".25"),
            token: testErc20.address,
          },
        ],
        endTime,
        offer: [
          {
            // Fees were deducted
            endAmount: parseEther("10"),
            identifierOrCriteria: 0n,
            itemType: ItemType.ERC20,
            startAmount: parseEther("10"),
            token: testErc20.address,
          },
        ],
        offerer: offerer,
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
  })

  it("should create an order with multiple item types after setting needed approvals", async () => {
    const { seaportContract, seaport, testErc721, testErc1155, accounts } =
      fixture

    const [offerer, zone, randomSigner] = accounts
    const nftId = 1n
    await testErc721.write.mint([offerer, nftId])
    await testErc1155.write.mint([offerer, nftId, 1n])
    const startTime = 0n
    const endTime = MAX_INT
    const salt = generateRandomSalt()

    const { actions } = await seaport.createOrder({
      startTime,
      endTime,
      salt,
      offer: [
        {
          itemType: ItemType.ERC721,
          token: testErc721.address,
          identifier: nftId,
        },
        {
          itemType: ItemType.ERC1155,
          token: testErc1155.address,
          identifier: nftId,
          amount: 1n,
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
    })

    expect(
      await testErc721.read.isApprovedForAll([
        offerer,
        seaportContract.address,
      ]),
    ).to.be.false
    expect(
      await testErc1155.read.isApprovedForAll([
        offerer,
        seaportContract.address,
      ]),
    ).to.be.false

    const approvalAction = actions[0] as ApprovalAction

    expect(approvalAction).to.be.deep.equal({
      type: "approval",
      token: testErc721.address,
      identifierOrCriteria: nftId,
      itemType: ItemType.ERC721,
      transactionMethods: approvalAction.transactionMethods,
      operator: seaportContract.address,
    })

    await approvalAction.transactionMethods.transact()

    // NFT should now be approved
    expect(
      await testErc721.read.isApprovedForAll([
        offerer,
        seaportContract.address,
      ]),
    ).to.be.true

    const erc1155ApprovalAction = actions[1] as ApprovalAction

    expect(erc1155ApprovalAction).to.be.deep.equal({
      type: "approval",
      token: testErc1155.address,
      identifierOrCriteria: nftId,
      itemType: ItemType.ERC1155,
      transactionMethods: erc1155ApprovalAction.transactionMethods,
      operator: seaportContract.address,
    })

    await erc1155ApprovalAction.transactionMethods.transact()

    // NFT should now be approved
    expect(
      await testErc1155.read.isApprovedForAll([
        offerer,
        seaportContract.address,
      ]),
    ).to.be.true

    const createOrderAction = actions[2] as CreateOrderAction
    const order = await createOrderAction.createOrder()

    expect(createOrderAction.type).to.equal("create")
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
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC721,
            startAmount: 1n,
            token: testErc721.address,
          },
          {
            endAmount: 1n,
            identifierOrCriteria: nftId,
            itemType: ItemType.ERC1155,
            startAmount: 1n,
            token: testErc1155.address,
          },
        ],
        offerer: offerer,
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
  })

  describe("check validations", () => {
    it("throws if currencies are different when applying fees", async () => {
      const { seaport, testErc721, testErc20, accounts } = fixture

      const [offerer, zone] = accounts
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])
      const startTime = 0n
      const endTime = MAX_INT
      const salt = generateRandomSalt()
      await testErc20.write.mint([offerer, 1n])

      const input: CreateOrderInput = {
        startTime,
        endTime,
        salt,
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
            token: testErc20.address,
            amount: parseEther("1"),
            recipient: zone,
          },
        ],
        fees: [{ recipient: zone, basisPoints: 250 }],
      }

      await expect(seaport.createOrder(input)).to.be.rejectedWith(
        "All currency tokens in the order must be the same token when applying fees",
      )

      delete input.fees

      await expect(seaport.createOrder(input)).to.be.not.rejectedWith(
        "All currency tokens in the order must be the same token when applying fees",
      )
    })

    it("throws if the offered ERC721 token does not exist", async () => {
      const { seaport, testErc721, accounts } = fixture

      // ownerOf reverts for a token that was never minted or was burned.
      // Nobody owns it, so this is the offerer's balance falling short.
      const [offerer] = accounts
      const createOrderInput = {
        startTime: 0n,
        endTime: MAX_INT,
        salt: generateRandomSalt(),
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: 404n,
          },
        ],
        consideration: [{ amount: parseEther("10"), recipient: offerer }],
      } as const

      await expect(seaport.createOrder(createOrderInput)).to.be.rejectedWith(
        "The offerer does not have the amount needed to create or fulfill.",
      )
    })

    it("throws if the offered ERC721 token does not exist and its getApproved reverts", async () => {
      const { seaport, testErc1155, accounts } = fixture

      // OpenZeppelin's getApproved reverts for a token that does not exist, as
      // ownerOf does. An ERC1155 read as an ERC721 reverts on both.
      const [offerer] = accounts
      const createOrderInput = {
        startTime: 0n,
        endTime: MAX_INT,
        salt: generateRandomSalt(),
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc1155.address,
            identifier: 404n,
          },
        ],
        consideration: [{ amount: parseEther("10"), recipient: offerer }],
      } as const

      await expect(seaport.createOrder(createOrderInput)).to.be.rejectedWith(
        "The offerer does not have the amount needed to create or fulfill.",
      )
    })

    it("throws if offerer does not have sufficient balances", async () => {
      const { seaport, testErc721, testErc20, accounts } = fixture

      const [offerer, zone] = accounts
      const nftId = 1n
      await testErc721.write.mint([zone, nftId])
      const startTime = 0n
      const endTime = MAX_INT
      const salt = generateRandomSalt()

      const createOrderInput = {
        startTime,
        endTime,
        salt,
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
        fees: [{ recipient: zone, basisPoints: 250 }],
      } as const

      await expect(seaport.createOrder(createOrderInput)).to.be.rejectedWith(
        "The offerer does not have the amount needed to create or fulfill.",
      )

      await testErc721.write.transferFrom([zone, offerer, nftId], {
        account: zone,
      })

      // It should not throw now as the offerer has sufficient balance
      await seaport.createOrder(createOrderInput)

      // Now it should as the offerer does not have any ERC20
      await expect(
        seaport.createOrder({
          ...createOrderInput,
          offer: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
            },
            {
              token: testErc20.address,
              amount: 1n,
            },
          ],
          consideration: [
            {
              token: testErc20.address,
              amount: parseEther("10"),
              recipient: offerer,
            },
          ],
        }),
      ).to.be.rejectedWith(
        "The offerer does not have the amount needed to create or fulfill.",
      )
    })

    it("skips balance and approval validation if consideration config is set to skip on order creation", async () => {
      const { seaport, seaportContract, testErc721, accounts } = fixture

      ;(seaport as any).config.balanceAndApprovalChecksOnOrderCreation = false

      const [offerer, zone, randomSigner] = accounts
      const nftId = 1n
      const startTime = 0n
      const endTime = MAX_INT
      const salt = generateRandomSalt()
      await testErc721.write.mint([randomSigner, nftId])

      const { actions } = await seaport.createOrder({
        startTime,
        endTime,
        salt,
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
      })

      const createOrderAction = actions[0] as CreateOrderAction

      const order = await createOrderAction.createOrder()

      expect(createOrderAction.type).to.equal("create")
      expect(order).to.deep.equal({
        parameters: {
          consideration: [
            {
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
              identifierOrCriteria: nftId,
              itemType: ItemType.ERC721,
              startAmount: 1n,
              token: testErc721.address,
            },
          ],
          offerer: offerer,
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
    })
  })

  it("drops a price item the fee deduction takes to zero, so the listing still fills", async () => {
    const { seaport, testErc721, publicClient, accounts } = fixture
    const [offerer, secondRecipient, fulfiller, feeRecipient] = accounts
    const nftId = 1n
    await testErc721.write.mint([offerer, nftId])

    // The 50bp fee on the 200 wei total is 1 wei, and it has to come from
    // one of the two items. Taking it from the 1 wei item leaves that item at
    // zero, which Seaport rejects with MissingItemAmount.
    const { executeAllActions } = await seaport.createOrder({
      startTime: 0n,
      offer: [
        {
          itemType: ItemType.ERC721,
          token: testErc721.address,
          identifier: nftId,
        },
      ],
      consideration: [
        { amount: 1n, recipient: offerer },
        { amount: 199n, recipient: secondRecipient },
      ],
      fees: [{ recipient: feeRecipient, basisPoints: 50 }],
    })
    const order = await executeAllActions()

    const { consideration } = order.parameters
    expect(
      consideration.every(item => item.startAmount > 0n || item.endAmount > 0n),
    ).to.eq(true)
    expect(
      consideration.reduce((total, item) => total + item.startAmount, 0n),
    ).to.eq(200n)

    const { executeAllActions: fulfill } = await seaport.fulfillOrder({
      order,
      account: fulfiller,
    })
    await publicClient.waitForTransactionReceipt({ hash: await fulfill() })
    expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
  })

  for (const fees of [
    undefined,
    [{ recipient: zeroAddress, basisPoints: 10000 }],
  ]) {
    it(`refuses a negative price ${fees ? "with a 100% fee" : "with no fees"} instead of signing it`, async () => {
      const { seaport, testErc721, accounts } = fixture
      const [offerer, , , feeRecipient] = accounts
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])

      const error = await seaport
        .createOrder({
          startTime: 0n,
          offer: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: nftId,
            },
          ],
          consideration: [{ amount: -1n, recipient: offerer }],
          fees: fees?.map(fee => ({ ...fee, recipient: feeRecipient })),
        })
        .then(({ executeAllActions }) => executeAllActions())
        .then(
          order => order,
          (e: unknown) => e,
        )
      expect(error).to.be.instanceOf(SeaportError)
      expect((error as SeaportError).code).to.eq("INVALID_AMOUNT")
    })
  }

  // Seaport asks the zone to authorize every fill of a restricted order made by
  // anyone but the zone itself (ZoneInteraction._isRestrictedAndCallerNotZone),
  // the offerer included. The zero address answers nothing.
  describe("a restricted order", () => {
    const nftId = 1n

    const restrictedListing = ({
      zone,
      allowPartialFills,
    }: {
      zone?: Address
      allowPartialFills?: boolean
    } = {}): CreateOrderInput => ({
      startTime: 0n,
      ...(zone ? { zone } : {}),
      restrictedByZone: true,
      allowPartialFills,
      offer: [
        {
          itemType: ItemType.ERC721,
          token: fixture.testErc721.address,
          identifier: nftId,
        },
      ],
      consideration: [
        { amount: parseEther("1"), recipient: fixture.accounts[0] },
      ],
    })

    const rejectsWithMissingZone = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
      )
      expect(error, "expected a SeaportError MISSING_ZONE").to.be.instanceOf(
        SeaportError,
      )
      expect((error as SeaportError).code).to.eq("MISSING_ZONE")
    }

    beforeEach(async () => {
      await fixture.testErc721.write.mint([fixture.accounts[0], nftId])
    })

    it("cannot be filled by anyone when its zone is the zero address", async () => {
      const { seaport, accounts } = fixture
      const [offerer, , fulfiller] = accounts

      // Built unrestricted, then signed as restricted with no zone: the order
      // createOrder would have returned before it checked for a zone.
      const { actions, executeApprovals } = await seaport.createOrder({
        ...restrictedListing(),
        restrictedByZone: false,
      })
      await executeApprovals()
      const createAction = actions[actions.length - 1] as CreateOrderAction
      const parameters = {
        ...createAction.orderComponents,
        orderType: OrderType.FULL_RESTRICTED,
      }
      const order = {
        parameters,
        signature: await seaport.signOrder(parameters),
      }

      for (const account of [fulfiller, offerer]) {
        const { executeAllActions } = await seaport.fulfillOrder({
          order,
          account,
        })
        await expect(executeAllActions()).to.be.revertedWithCustomError(
          "InvalidRestrictedOrder",
        )
      }
    })

    it("is refused without a zone, whether or not it allows partial fills", async () => {
      const { seaport } = fixture

      await rejectsWithMissingZone(seaport.createOrder(restrictedListing()))
      await rejectsWithMissingZone(
        seaport.createOrder(restrictedListing({ allowPartialFills: true })),
      )
      await rejectsWithMissingZone(
        seaport.createOrder(restrictedListing({ zone: zeroAddress })),
      )
    })

    it("is refused without a zone in a bulk order", async () => {
      const { seaport } = fixture

      await rejectsWithMissingZone(
        seaport.createBulkOrders([
          { ...restrictedListing(), restrictedByZone: false },
          restrictedListing(),
        ]),
      )
    })

    it("is still created and filled by its zone when it has one", async () => {
      const { seaport, testErc721, publicClient, accounts } = fixture
      const [, , zone] = accounts

      const { executeAllActions } = await seaport.createOrder(
        restrictedListing({ zone }),
      )
      const order = await executeAllActions()
      expect(order.parameters.orderType).to.eq(OrderType.FULL_RESTRICTED)
      expect(order.parameters.zone).to.eq(zone)

      const { executeAllActions: fulfill } = await seaport.fulfillOrder({
        order,
        account: zone,
      })
      await publicClient.waitForTransactionReceipt({ hash: await fulfill() })

      expect(await testErc721.read.ownerOf([nftId])).to.eq(zone)
    })
  })

  it("returns a valid message to sign", async () => {
    const { seaportContract, seaport, testErc721, accounts } = fixture

    const [offerer, zone, randomSigner] = accounts
    const nftId = 1n
    await testErc721.write.mint([offerer, nftId])
    const startTime = 0n
    const endTime = MAX_INT
    const salt = generateRandomSalt()

    const { actions } = await seaport.createOrder({
      startTime,
      endTime,
      salt,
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
    })

    const approvalAction = actions[0] as ApprovalAction

    expect(approvalAction).to.be.deep.equal({
      type: "approval",
      token: testErc721.address,
      identifierOrCriteria: nftId,
      itemType: ItemType.ERC721,
      transactionMethods: approvalAction.transactionMethods,
      operator: seaportContract.address,
    })

    await approvalAction.transactionMethods.transact()

    // NFT should now be approved
    expect(
      await testErc721.read.isApprovedForAll([
        offerer,
        seaportContract.address,
      ]),
    ).to.be.true

    const createOrderAction = actions[1] as CreateOrderAction
    const messageToSign = await createOrderAction.getMessageToSign()
    const order = await createOrderAction.createOrder()

    expect(createOrderAction.type).to.equal("create")
    const rawSignTypedMessage = await fixture.walletClient.request({
      method: "eth_signTypedData_v4",
      params: [offerer, messageToSign],
    })
    expect(
      serializeCompactSignature(
        signatureToCompactSignature(parseSignature(rawSignTypedMessage)),
      ),
    ).eq(order.signature)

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
            signature: rawSignTypedMessage,
          },
        ],
      ],
      { account: randomSigner },
    )

    expect(isValid).to.be.true
  })

  it("should have the same order hash as on the contract", async () => {
    const { seaportContract, seaport, testErc721, accounts } = fixture

    const [offerer, zone] = accounts
    const nftId = 1n
    await testErc721.write.mint([offerer, nftId])
    const startTime = 0n
    const endTime = MAX_INT
    const salt = generateRandomSalt()

    const { executeAllActions } = await seaport.createOrder({
      startTime,
      endTime,
      salt,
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
    })

    const order = await executeAllActions()

    const contractOrderHash = await seaportContract.read.getOrderHash([
      order.parameters,
    ])

    const localOrderHash = seaport.getOrderHash(order.parameters)

    expect(contractOrderHash).eq(localOrderHash)
  })

  it("should create an order with a salt including a hash of the supplied domain", async () => {
    const { seaportContract, seaport, testErc721, accounts } = fixture

    const [offerer, zone] = accounts
    const nftId = 1n
    await testErc721.write.mint([offerer, nftId])
    const startTime = 0n
    const endTime = MAX_INT
    const domain = "opensea.io"
    const openseaMagicValue = "0x360c6ebe"

    const { executeAllActions } = await seaport.createOrder({
      startTime,
      endTime,
      domain,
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
    })

    const order = await executeAllActions()

    const contractOrderHash = await seaportContract.read.getOrderHash([
      order.parameters,
    ])

    const localOrderHash = seaport.getOrderHash(order.parameters)

    expect(contractOrderHash).eq(localOrderHash)
    expect(toHex(order.parameters.salt, { size: 32 }).slice(0, 10)).eq(
      openseaMagicValue,
    )
  })

  it("should create an order with a salt with the first four bytes being empty if no domain is given", async () => {
    const { seaportContract, seaport, testErc721, accounts } = fixture

    const [offerer, zone] = accounts
    const nftId = 1n
    await testErc721.write.mint([offerer, nftId])
    const startTime = 0n
    const endTime = MAX_INT

    const { executeAllActions } = await seaport.createOrder({
      startTime,
      endTime,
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
    })

    const order = await executeAllActions()

    const contractOrderHash = await seaportContract.read.getOrderHash([
      order.parameters,
    ])

    const localOrderHash = seaport.getOrderHash(order.parameters)

    expect(contractOrderHash).eq(localOrderHash)
    expect(toHex(order.parameters.salt, { size: 32 }).slice(0, 10)).eq(
      "0x00000000",
    )
  })

  it("should create an order with the passed in salt", async () => {
    const { seaportContract, seaport, testErc721, accounts } = fixture

    const [offerer, zone] = accounts
    const nftId = 1n
    await testErc721.write.mint([offerer, nftId])
    const startTime = 0n
    const endTime = MAX_INT
    const salt = 0xabcdn

    const { executeAllActions } = await seaport.createOrder({
      startTime,
      endTime,
      salt,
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
    })

    const order = await executeAllActions()

    const contractOrderHash = await seaportContract.read.getOrderHash([
      order.parameters,
    ])

    const localOrderHash = seaport.getOrderHash(order.parameters)

    expect(contractOrderHash).eq(localOrderHash)
    expect(toHex(order.parameters.salt, { size: 32 })).eq(
      `0x${"0".repeat(60)}abcd`,
    )
  })

  it("should create an order with the passed in zone and zoneHash", async () => {
    const { seaportContract, seaport, testErc721, accounts } = fixture

    const [offerer, recipient] = accounts
    const nftId = 1n
    await testErc721.write.mint([offerer, nftId])
    const startTime = 0n
    const endTime = MAX_INT
    const zone = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
    const zoneHash = keccak256("0xf00b")
    const salt = 0xabcdn

    const { executeAllActions } = await seaport.createOrder({
      startTime,
      endTime,
      salt,
      zone,
      zoneHash,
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
      fees: [{ recipient: recipient, basisPoints: 250 }],
    })

    const order = await executeAllActions()

    const contractOrderHash = await seaportContract.read.getOrderHash([
      order.parameters,
    ])

    const localOrderHash = seaport.getOrderHash(order.parameters)

    expect(contractOrderHash).eq(localOrderHash)
    expect(order.parameters.zone).eq(zone)
    expect(order.parameters.zoneHash).eq(zoneHash)
  })

  describe("exposed orderComponents", () => {
    const nftId = 1n

    const orderInput = async () => {
      const { testErc721, accounts } = fixture
      const [offerer] = accounts

      await testErc721.write.mint([offerer, nftId])

      const input: CreateOrderInput = {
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
      }

      return { offerer, input }
    }

    it("cannot be mutated to change what gets signed", async () => {
      const { seaport } = fixture
      const { input } = await orderInput()

      const { actions } = await seaport.createOrder(input)
      const createAction = actions[actions.length - 1]
      if (createAction.type !== "create") throw new Error("expected create")

      const { orderComponents } = createAction

      // The exposed object is the one that gets signed, so a caller must not be
      // able to read it, change the terms, and then sign the changed terms.
      expect(Object.isFrozen(orderComponents)).to.be.true
      expect(Object.isFrozen(orderComponents.consideration)).to.be.true
      expect(Object.isFrozen(orderComponents.consideration[0])).to.be.true
      expect(Object.isFrozen(orderComponents.offer[0])).to.be.true

      const attacker = "0x000000000000000000000000000000000000dEaD"
      expect(() => {
        ;(orderComponents.consideration[0] as { recipient: string }).recipient =
          attacker
      }).to.throw()
      expect(orderComponents.consideration[0].recipient).to.not.equal(attacker)
    })

    it("still signs and hashes correctly once frozen", async () => {
      const { seaport } = fixture
      const { input } = await orderInput()

      const { actions, executeAllActions } = await seaport.createOrder(input)
      const createAction = actions[actions.length - 1]
      if (createAction.type !== "create") throw new Error("expected create")

      // Freezing must not break any consumer of the components: the EIP-712
      // payload, the signature, and the order hash all read the same object.
      const payload = await createAction.getMessageToSign()
      expect(JSON.parse(payload).message.offerer).to.be.a("string")

      const order = await executeAllActions()
      expect(order.signature).to.be.a("string")
      expect(seaport.getOrderHash(order.parameters)).to.be.a("string")
      expect(order.parameters).to.deep.equal(createAction.orderComponents)
    })
  })
})

describeWithFixture(
  "As a user I want to create and fulfill an order using contract wallet",
  fixture => {
    it("should create the order after setting needed approvals and then fulfill", async () => {
      const {
        seaportContract,
        seaport,
        testErc721,
        testERC1271Wallet,
        testErc20,
        accounts,
        publicClient,
      } = fixture
      const [orderSigner, zone, nftOwner] = accounts
      expect(await testERC1271Wallet.read.orderSigner()).to.equal(orderSigner)
      const nftId = 1n
      await testErc721.write.mint([nftOwner, nftId])
      const startTime = 0n
      const endTime = MAX_INT
      const salt = generateRandomSalt()
      // Mint 10 tokens to the wallet contract
      await testErc20.write.mint([testERC1271Wallet.address, parseEther("10")])
      // Give allowance to the seaport contract
      await testERC1271Wallet.write.approveToken([
        testErc20.address,
        seaportContract.address,
        parseEther("10"),
      ])

      const accountAddress = testERC1271Wallet.address
      const orderUseCase = await seaport.createOrder(
        {
          startTime,
          endTime,
          salt,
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
          // 2.5% fee
          fees: [{ recipient: zone, basisPoints: 250 }],
        },
        { account: orderSigner, offerer: accountAddress },
      )

      const offerActions = orderUseCase.actions
      expect(offerActions).to.have.lengthOf(1)

      const createOrderAction = offerActions[0] as CreateOrderAction
      expect(createOrderAction.type).to.equal("create")

      const order = await orderUseCase.executeAllActions()

      const fulfillUsaCase = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order }],
        account: nftOwner,
        domain: OPENSEA_DOMAIN,
      })

      const fulfillActions = fulfillUsaCase.actions

      const fulfillAction1 = fulfillActions[0]
      await fulfillAction1.transactionMethods.transact()
      const fulfillAction2 = fulfillActions[1]
      await fulfillAction2.transactionMethods.transact()

      const exchange = fulfillActions[2]
      expect(exchange.type).to.equal("exchange")

      const exchangeTransaction =
        await exchange.transactionMethods.buildTransaction()
      expect(exchangeTransaction.data?.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)

      const hash = await exchange.transactionMethods.transact()
      const transaction = await publicClient.getTransaction({ hash })
      expect(transaction.input.slice(-8)).to.eq(OPENSEA_DOMAIN_TAG)
      await publicClient.waitForTransactionReceipt({ hash })

      // Contract addresses from the fixture are lower case; ownerOf checksums.
      expect(await testErc721.read.ownerOf([nftId])).to.equal(
        getAddress(testERC1271Wallet.address),
      )
      expect(await testErc20.read.balanceOf([nftOwner])).to.equal(
        parseEther("9.75"),
      )
    })

    it("should fulfill an order signed by a wallet that only accepts its 65 byte signature", async () => {
      const {
        seaportContract,
        domainRegistry,
        seaport,
        testErc721,
        testErc20,
        accounts,
        publicClient,
        walletClient,
        deploy,
      } = fixture
      const [, zone, nftOwner] = accounts

      const walletOwnerKey = generatePrivateKey()
      const walletAddress: Address = await deploy(TestERC1271WrappedWallet, [
        privateKeyToAddress(walletOwnerKey),
      ])
      const wallet = getContract({
        address: walletAddress,
        abi: TestERC1271WrappedWallet.abi,
        client: { public: publicClient, wallet: walletClient },
      })

      // Signs what the wallet checks, its own hash of the order digest, so the
      // signature is 65 bytes but does not recover to the wallet.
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
      })

      const nftId = 1n
      await testErc721.write.mint([nftOwner, nftId])
      await testErc20.write.mint([walletAddress, parseEther("10")])
      await wallet.write.approveToken([
        testErc20.address,
        seaportContract.address,
        parseEther("10"),
      ])

      const { executeAllActions } = await walletSeaport.createOrder(
        {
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
        },
        { account: walletSigner, offerer: walletAddress },
      )
      const order = await executeAllActions()

      expect(size(order.signature)).to.eq(65)

      const { executeAllActions: fulfill } = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order }],
        account: nftOwner,
      })
      await publicClient.waitForTransactionReceipt({ hash: await fulfill() })

      expect(await testErc721.read.ownerOf([nftId])).to.equal(
        getAddress(walletAddress),
      )
      expect(await testErc20.read.balanceOf([nftOwner])).to.equal(
        parseEther("9.75"),
      )
    })

    // Approval actions are sent by the signer, so they can only approve the
    // signer's own tokens. When the wallet's owner signs for a wallet that has
    // not approved Seaport, approving would grant an allowance on the owner's
    // tokens and still leave the order unfillable.
    describe("a wallet that has not approved Seaport", () => {
      const offerFor = async (): Promise<CreateOrderInput> => {
        const { testErc20, testErc721, testERC1271Wallet, accounts } = fixture
        const [, , nftOwner] = accounts
        await testErc721.write.mint([nftOwner, 1n])
        await testErc20.write.mint([
          testERC1271Wallet.address,
          parseEther("10"),
        ])
        return {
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
              identifier: 1n,
            },
          ],
        }
      }

      it("createOrder rejects instead of approving the signer's tokens", async () => {
        const {
          seaport,
          seaportContract,
          testErc20,
          testERC1271Wallet,
          accounts,
        } = fixture
        const [walletOwner] = accounts
        const walletAddress = testERC1271Wallet.address

        await expect(
          seaport.createOrder(await offerFor(), {
            account: walletOwner,
            offerer: walletAddress,
          }),
        ).to.be.rejectedWith(
          `The offerer ${walletAddress} has not approved ${seaportContract.address}`,
        )

        expect(
          await testErc20.read.allowance([
            walletOwner,
            seaportContract.address,
          ]),
        ).to.equal(0n)
      })

      it("createBulkOrders rejects instead of approving the signer's tokens", async () => {
        const { seaport, seaportContract, testERC1271Wallet, accounts } =
          fixture
        const [walletOwner] = accounts
        const walletAddress = testERC1271Wallet.address

        await expect(
          seaport.createBulkOrders([await offerFor()], {
            account: walletOwner,
            offerer: walletAddress,
          }),
        ).to.be.rejectedWith(
          `The offerer ${walletAddress} has not approved ${seaportContract.address}`,
        )
      })

      it("createBulkOrders rejects when the allowance covers each order but not the batch", async () => {
        const {
          seaport,
          seaportContract,
          testErc20,
          testERC1271Wallet,
          accounts,
        } = fixture
        const [walletOwner] = accounts
        const walletAddress = testERC1271Wallet.address
        const order = await offerFor()
        await testErc20.write.mint([walletAddress, parseEther("10")])
        await testERC1271Wallet.write.approveToken([
          testErc20.address,
          seaportContract.address,
          parseEther("10"),
        ])

        await expect(
          seaport.createBulkOrders([order, order], {
            account: walletOwner,
            offerer: walletAddress,
          }),
        ).to.be.rejectedWith(
          `The offerer ${walletAddress} has not approved ${seaportContract.address}`,
        )
      })
    })

    // multiplyBasisPoints floors, so a small enough price makes the fee item come
    // out as zero. Seaport rejects a zero-amount item with MissingItemAmount, so
    // such an item would leave the signed order impossible to fill.
    describe("a fee that rounds down to nothing", () => {
      const nftId = 1n

      const listingFor = (
        amount: bigint,
        basisPoints: number,
        endAmount?: bigint,
      ): CreateOrderInput => {
        const { accounts, testErc721 } = fixture
        const [offerer, zone] = accounts

        return {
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
              amount,
              ...(endAmount ? { endAmount } : {}),
              recipient: offerer,
            },
          ],
          fees: [{ recipient: zone, basisPoints }],
        }
      }

      beforeEach(async () => {
        const { accounts, testErc721 } = fixture
        const [offerer] = accounts
        await testErc721.write.mint([offerer, nftId])
      })

      it("leaves the item out and the order stays fillable", async () => {
        const { accounts, seaport, testErc721, publicClient } = fixture
        const [, , fulfiller] = accounts

        // 0.5% of 100 floors to 0.
        const { executeAllActions } = await seaport.createOrder(
          listingFor(100n, 50),
        )
        const order = await executeAllActions()

        expect(order.parameters.consideration).to.have.lengthOf(1)
        expect(order.parameters.totalOriginalConsiderationItems).to.eq(1n)

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
        })
        for (const action of actions) {
          await publicClient.waitForTransactionReceipt({
            hash: await action.transactionMethods.transact(),
          })
        }

        expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
      })

      it("still adds a fee that survives the rounding", async () => {
        const { seaport } = fixture

        const { executeAllActions } = await seaport.createOrder(
          listingFor(1000n, 250),
        )
        const order = await executeAllActions()

        expect(
          order.parameters.consideration.map(item => item.startAmount),
        ).to.deep.eq([975n, 25n])
      })

      it("keeps a fee that is only zero at the start of its range", async () => {
        const { seaport } = fixture

        // Zero at the start, 250 by the end — it still pays over most of the
        // range, and Seaport only looks at the amount current at fill time.
        const { executeAllActions } = await seaport.createOrder(
          listingFor(10n, 250, 10000n),
        )
        const order = await executeAllActions()

        expect(order.parameters.consideration).to.have.lengthOf(2)
        const fee = order.parameters.consideration[1]
        expect([fee.startAmount, fee.endAmount]).to.deep.eq([0n, 250n])
      })
    })
  },
)
