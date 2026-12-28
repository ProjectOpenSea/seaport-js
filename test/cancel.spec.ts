import { expect } from "chai"
import {
  type Address,
  concat,
  encodeFunctionData,
  getAddress,
  type Hash,
  keccak256,
  parseEther,
  zeroHash,
} from "viem"
import { seaportAbi } from "../src/abi"
import { ItemType } from "../src/constants"
import type { CreateOrderInput, TransactionOverrides } from "../src/types"
import { getTransactionMethods } from "../src/utils/usecase"
import { OVERRIDE_GAS_LIMIT } from "./utils/constants"
import { describeWithFixture } from "./utils/setup"

describeWithFixture("As a user I want to cancel an order", fixture => {
  let offerer: Address
  let zone: Address
  let fulfiller: Address
  let secondOfferer: Address
  let standardCreateOrderInput: CreateOrderInput
  const nftId = 1n
  const gas = BigInt(OVERRIDE_GAS_LIMIT)

  const waitFor = async (hash: Promise<Hash>) =>
    fixture.publicClient.waitForTransactionReceipt({ hash: await hash })

  beforeEach(async () => {
    ;[offerer, zone, fulfiller, secondOfferer] = fixture.accounts
  })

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

  it("validate then bulk cancel orders", async () => {
    const { seaport, publicClient } = fixture

    const { executeAllActions } = await seaport.createOrder(
      standardCreateOrderInput,
    )
    const executeAllActionsOnChainOrder = (
      await seaport.createOrder(standardCreateOrderInput)
    ).executeAllActions

    const offChainOrder = await executeAllActions()
    const onChainOrder = await executeAllActionsOnChainOrder()

    // Remove signature
    onChainOrder.signature = "0x"

    const overrides = { gas }

    const validateHash = await seaport
      .validate([onChainOrder], { account: offerer, overrides })
      .transact()
    expect(
      (await publicClient.getTransaction({ hash: validateHash })).gas,
    ).to.eq(gas)

    const bulkCancelOrdersHash = await seaport
      .bulkCancelOrders({ account: offerer, overrides })
      .transact()
    expect(
      (await publicClient.getTransaction({ hash: bulkCancelOrdersHash })).gas,
    ).to.eq(gas)

    await expect(
      seaport.fulfillOrder({
        order: offChainOrder,
        account: fulfiller,
      }),
    ).to.be.rejectedWith("The order you are trying to fulfill is cancelled")

    await expect(
      seaport.fulfillOrder({
        order: onChainOrder,
        account: fulfiller,
      }),
    ).to.be.rejectedWith("The order you are trying to fulfill is cancelled")

    expect(
      (await seaport.getCounter(offerer)) > offChainOrder.parameters.counter,
    ).to.be.true
  })

  it("is refused onchain for an order signed under the old counter", async () => {
    const { seaport, seaportContract } = fixture

    const order = await (
      await seaport.createOrder(standardCreateOrderInput)
    ).executeAllActions()
    await waitFor(seaport.bulkCancelOrders({ account: offerer }).transact())

    const value = order.parameters.consideration.reduce(
      (sum, { endAmount }) => sum + endAmount,
      0n,
    )
    await expect(
      seaportContract.simulate.fulfillOrder([order, zeroHash], {
        account: fulfiller,
        value,
      }),
    ).to.be.revertedWithCustomError("InvalidSigner")
  })

  it("rejects an order cancelled by bulkCancelOrders in fulfillOrder", async () => {
    const { seaport } = fixture

    const order = await (
      await seaport.createOrder(standardCreateOrderInput)
    ).executeAllActions()
    await waitFor(seaport.bulkCancelOrders({ account: offerer }).transact())

    await expect(
      seaport.fulfillOrder({ order, account: fulfiller }),
    ).to.be.rejectedWith("The order you are trying to fulfill is cancelled")
  })

  it("drops an order cancelled by bulkCancelOrders from fulfillOrders and fills the rest", async () => {
    const { seaport, testErc721 } = fixture

    const staleOrder = await (
      await seaport.createOrder(standardCreateOrderInput)
    ).executeAllActions()
    await waitFor(seaport.bulkCancelOrders({ account: offerer }).transact())

    const liveNftId = 2n
    await testErc721.write.mint([secondOfferer, liveNftId])
    const liveOrder = await (
      await seaport.createOrder(
        {
          ...standardCreateOrderInput,
          offer: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifier: liveNftId,
            },
          ],
          consideration: [
            {
              amount: parseEther("1"),
              recipient: secondOfferer,
            },
          ],
        },
        { account: secondOfferer },
      )
    ).executeAllActions()

    const { actions } = await seaport.fulfillOrders({
      fulfillOrderDetails: [{ order: staleOrder }, { order: liveOrder }],
      account: fulfiller,
    })
    const fulfillAction = actions[actions.length - 1]

    // Only the live order is paid for.
    const transaction =
      await fulfillAction.transactionMethods.buildTransaction()
    expect(transaction.value).to.eq(parseEther("1"))

    await waitFor(fulfillAction.transactionMethods.transact())

    expect(await testErc721.read.ownerOf([liveNftId])).to.eq(fulfiller)
    expect(await testErc721.read.ownerOf([nftId])).to.eq(offerer)
  })

  it("still fills an order signed after bulkCancelOrders", async () => {
    const { seaport, testErc721 } = fixture

    await waitFor(seaport.bulkCancelOrders({ account: offerer }).transact())
    const order = await (
      await seaport.createOrder(standardCreateOrderInput)
    ).executeAllActions()

    const { executeAllActions } = await seaport.fulfillOrder({
      order,
      account: fulfiller,
    })
    await executeAllActions()

    expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
  })

  it("still fills an order the offerer validated again after bulkCancelOrders", async () => {
    const { seaport, testErc721 } = fixture

    const order = await (
      await seaport.createOrder(standardCreateOrderInput)
    ).executeAllActions()
    await waitFor(seaport.bulkCancelOrders({ account: offerer }).transact())

    // Seaport validates under the current counter and skips the signature check
    // when the offerer calls, so the order is live again.
    await waitFor(seaport.validate([order], { account: offerer }).transact())

    const { executeAllActions } = await seaport.fulfillOrder({
      order,
      account: fulfiller,
    })
    await executeAllActions()

    expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
  })

  it("still lets the offerer fill their own order after bulkCancelOrders", async () => {
    const { seaport } = fixture

    const order = await (
      await seaport.createOrder(standardCreateOrderInput)
    ).executeAllActions()
    await waitFor(seaport.bulkCancelOrders({ account: offerer }).transact())

    // Seaport skips the signature check when the offerer is the caller, so the
    // order still settles, under the hash for the current counter.
    const { executeAllActions } = await seaport.fulfillOrder({
      order,
      account: offerer,
    })
    await executeAllActions()

    const counter = await seaport.getCounter(offerer)
    const status = await seaport.getOrderStatus(
      seaport.getOrderHash({
        ...order.parameters,
        counter,
      }),
    )
    expect(status.totalFilled).to.eq(1n)
    expect(status.totalSize).to.eq(1n)
  })

  for (const batch of [false, true]) {
    it(`fills a counter-stale order authorized by its wallet in ${batch ? "fulfillOrders" : "fulfillOrder"}`, async () => {
      const {
        seaport,
        publicClient,
        seaportContract,
        testERC1271Wallet: wallet,
        testErc20,
        testErc721,
      } = fixture
      const walletAddress = wallet.address
      const market = seaportContract.address
      const bid = parseEther("1")
      await testErc20.write.mint([walletAddress, bid])
      await wallet.write.approveToken([testErc20.address, market, bid])
      // The wallet's order signer (accounts[0], its deployer) signs for it.
      const order = await (
        await seaport.createOrder(
          {
            startTime: 0n,
            offer: [{ token: testErc20.address, amount: bid }],
            consideration: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId,
              },
            ],
          },
          { account: offerer, offerer: walletAddress },
        )
      ).executeAllActions()

      await wallet.write.incrementCounter([market])
      const counter = await seaport.getCounter(walletAddress)
      expect(counter).not.to.eq(order.parameters.counter)
      const hash = seaport.getOrderHash({
        ...order.parameters,
        counter,
      })
      const [, domainSeparator] = await seaportContract.read.information()
      await wallet.write.approveSignature([
        keccak256(concat(["0x1901", domainSeparator, hash])),
        order.signature,
      ])

      const account = offerer
      const fill = batch
        ? await seaport.fulfillOrders({
            fulfillOrderDetails: [{ order }],
            account,
          })
        : await seaport.fulfillOrder({ order, account })
      await publicClient.waitForTransactionReceipt({
        hash: await fill.executeAllActions(),
      })
      expect(await testErc721.read.ownerOf([nftId])).to.eq(
        getAddress(walletAddress),
      )
      expect(await testErc20.read.balanceOf([account])).to.eq(bid)
    })
  }

  it("validate then cancel single order", async () => {
    const { seaport, publicClient } = fixture

    const { executeAllActions } = await seaport.createOrder(
      standardCreateOrderInput,
    )
    const order = await executeAllActions()

    // Remove signature
    order.signature = "0x"

    await waitFor(seaport.validate([order], { account: offerer }).transact())
    const orderHash = seaport.getOrderHash(order.parameters)
    expect(await seaport.getOrderStatus(orderHash)).to.have.property(
      "isValidated",
      true,
    )

    const overrides = { gas }
    const cancelOrdersHash = await seaport
      .cancelOrders([order.parameters], { account: offerer, overrides })
      .transact()
    await publicClient.waitForTransactionReceipt({ hash: cancelOrdersHash })
    expect(await seaport.getOrderStatus(orderHash)).to.have.property(
      "isCancelled",
      true,
    )
    expect(
      (await publicClient.getTransaction({ hash: cancelOrdersHash })).gas,
    ).to.eq(gas)
  })

  it("treats empty overrides as a no-op", async () => {
    const { seaport } = fixture

    const { executeAllActions } = await seaport.createOrder(
      standardCreateOrderInput,
    )
    const order = await executeAllActions()

    const build = (overrides?: TransactionOverrides) =>
      seaport
        .cancelOrders([order.parameters], { account: offerer, overrides })
        .buildTransaction()

    expect(build({})).to.deep.equal(build())
    expect(build({}).to).to.equal(fixture.seaportContract.address)
  })

  it("does not mutate caller arguments array or fail on frozen arguments", async () => {
    const { seaport, publicClient, walletClient } = fixture

    const { executeAllActions } = await seaport.createOrder(
      standardCreateOrderInput,
    )
    const order = await executeAllActions()

    const overrides = Object.freeze({ gas })
    const args = Object.freeze([Object.freeze([order.parameters])] as const)

    const methods = getTransactionMethods({
      clients: { publicClient, walletClient },
      account: offerer,
      address: fixture.seaportContract.address,
      abi: seaportAbi,
      functionName: "cancel",
      args,
      overrides,
    })

    const tx = await methods.buildTransaction()
    expect(tx.data).to.eq(
      encodeFunctionData({
        abi: seaportAbi,
        functionName: "cancel",
        args: [[order.parameters]],
      }),
    )
    // Seaport only lets the offerer (or zone) cancel, so a simulated cancel
    // that succeeds was sent from the offerer.
    expect(await methods.simulate()).to.eq(true)
    expect(args).to.have.length(1)
    expect(overrides).to.deep.equal({ gas })
  })

  it("leaves a mutable caller arguments array intact", async () => {
    const { seaport, publicClient, walletClient } = fixture

    const { executeAllActions } = await seaport.createOrder(
      standardCreateOrderInput,
    )
    const order = await executeAllActions()

    const overrides = { gas }
    const args: [(typeof order.parameters)[]] = [[order.parameters]]

    await getTransactionMethods({
      clients: { publicClient, walletClient },
      account: offerer,
      address: fixture.seaportContract.address,
      abi: seaportAbi,
      functionName: "cancel",
      args,
      overrides,
    }).buildTransaction()

    expect(args).to.deep.equal([[order.parameters]])
    expect(overrides).to.deep.equal({ gas })
  })

  it("carries an EIP-7702 authorizationList override into the transaction", async () => {
    const { seaport } = fixture

    const { executeAllActions } = await seaport.createOrder(
      standardCreateOrderInput,
    )
    const order = await executeAllActions()

    const tx = await seaport
      .cancelOrders([order.parameters], {
        account: offerer,
        overrides: { authorizationList: [] },
      })
      .buildTransaction()

    expect(tx.to).to.equal(fixture.seaportContract.address)
    expect(tx.authorizationList).to.deep.equal([])

    const withoutOverride = await seaport
      .cancelOrders([order.parameters], { account: offerer })
      .buildTransaction()
    expect(withoutOverride).to.not.have.property("authorizationList")
  })
})
