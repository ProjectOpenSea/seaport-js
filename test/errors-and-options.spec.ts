import { expect } from "chai"
import { createWalletClient, custom, type Hex, parseEther } from "viem"
import { ItemType } from "../src/constants"
import { SeaportError } from "../src/errors"
import { Seaport } from "../src/seaport"
import type { CreateOrderInput } from "../src/types"
import { findGcd } from "../src/utils/gcd"
import { describeWithFixture } from "./utils/setup"

describeWithFixture("Validation errors and call options", fixture => {
  const nftId = 1n

  const listing = (): CreateOrderInput => ({
    startTime: 0n,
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

  const rejectsWithCode = async (promise: Promise<unknown>, code: string) => {
    const error = await promise.then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error, `expected a SeaportError ${code}`).to.be.instanceOf(
      SeaportError,
    )
    expect((error as SeaportError).code).to.eq(code)
  }

  it("names an offerer's missing balance with a code", async () => {
    // Someone else holds the token, so the offerer cannot cover the listing.
    await fixture.testErc721.write.mint([fixture.accounts[1], nftId])
    await rejectsWithCode(
      fixture.seaport.createOrder(listing()),
      "OFFERER_INSUFFICIENT_BALANCE",
    )
  })

  it("names an unknown conduit with a code", async () => {
    await fixture.testErc721.write.mint([fixture.accounts[0], nftId])
    await rejectsWithCode(
      fixture.seaport.createOrder({
        ...listing(),
        conduitKey: `0x${"12".repeat(32)}` as Hex,
      }),
      "UNKNOWN_CONDUIT",
    )
  })

  it("refuses an empty bulk order instead of asking the wallet to sign placeholders", async () => {
    await rejectsWithCode(
      fixture.seaport.createBulkOrders([]),
      "INVALID_BULK_ORDER",
    )
    await rejectsWithCode(
      fixture.seaport.signBulkOrder([]),
      "INVALID_BULK_ORDER",
    )
  })

  it("refuses to size an order with no items", () => {
    expect(() => findGcd([]))
      .to.throw(SeaportError)
      .with.property("code", "EMPTY_ORDER")
  })

  it("keeps a native value the caller sets over the computed one", async () => {
    const { seaport, testErc721, accounts } = fixture
    const [offerer, , fulfiller] = accounts
    await testErc721.write.mint([offerer, nftId])

    const order = await (
      await seaport.createOrder(listing())
    ).executeAllActions()

    const computed = await (
      await seaport.fulfillOrder({ order, account: fulfiller })
    ).actions[0].transactionMethods.buildTransaction()
    expect(computed.value).to.eq(parseEther("1"))

    const extra = parseEther("1.5")
    const { actions } = await seaport.fulfillOrder({
      order,
      account: fulfiller,
      overrides: { value: extra },
    })
    expect(actions[0].transactionMethods.buildTransaction().value).to.eq(extra)
  })

  it("passes receipt options to each approval's wait", async () => {
    const { publicClient, walletClient, seaportContract, domainRegistry } =
      fixture
    const waits: unknown[] = []
    const recordingClient = {
      ...publicClient,
      waitForTransactionReceipt: (
        args: Parameters<typeof publicClient.waitForTransactionReceipt>[0],
      ) => {
        waits.push({ confirmations: args.confirmations, timeout: args.timeout })
        return publicClient.waitForTransactionReceipt(args)
      },
    } as typeof publicClient
    const seaport = new Seaport({
      publicClient: recordingClient,
      walletClient,
      seaportAddress: seaportContract.address,
      domainRegistryAddress: domainRegistry.address,
    })
    await fixture.testErc721.write.mint([fixture.accounts[0], nftId])

    const { actions, executeApprovals } = await seaport.createOrder(listing())
    expect(actions[0].type).to.eq("approval")
    await executeApprovals({ confirmations: 1, timeout: 10_000 })

    expect(waits).to.deep.eq([{ confirmations: 1, timeout: 10_000 }])
  })

  it("refuses to send or sign when the wallet is on another chain than the public client", async () => {
    const { publicClient, walletClient, seaportContract, domainRegistry } =
      fixture
    // Answers eth_chainId as Base and forwards everything else to the node.
    const otherChainWallet = createWalletClient({
      account: walletClient.account,
      transport: custom({
        request: ({ method, params }) =>
          method === "eth_chainId"
            ? Promise.resolve("0x2105")
            : publicClient.request({ method, params } as never),
      }),
    })
    const seaport = new Seaport({
      publicClient,
      walletClient: otherChainWallet,
      seaportAddress: seaportContract.address,
      domainRegistryAddress: domainRegistry.address,
    })

    await rejectsWithCode(
      seaport.bulkCancelOrders().transact(),
      "CHAIN_MISMATCH",
    )

    await fixture.testErc721.write.mint([fixture.accounts[0], nftId])
    const { actions } = await fixture.seaport.createOrder(listing())
    const createAction = actions[actions.length - 1]
    if (createAction.type !== "create") throw new Error("no create action")
    await rejectsWithCode(
      seaport.signOrder(createAction.orderComponents),
      "CHAIN_MISMATCH",
    )
  })

  it("keeps the computed value when a call passes value: undefined", async () => {
    const { seaport, testErc721, accounts } = fixture
    const [offerer, , fulfiller] = accounts
    await testErc721.write.mint([offerer, nftId])
    const order = await (
      await seaport.createOrder(listing())
    ).executeAllActions()

    const { actions } = await seaport.fulfillOrder({
      order,
      account: fulfiller,
    })
    const maybeValue: bigint | undefined = undefined
    expect(
      actions[0].transactionMethods.buildTransaction({ value: maybeValue })
        .value,
    ).to.eq(parseEther("1"))
  })
})
