import { expect } from "chai"
import {
  type Address,
  createWalletClient,
  custom,
  type Hex,
  parseEther,
  size,
} from "viem"
import {
  generatePrivateKey,
  privateKeyToAccount,
  privateKeyToAddress,
} from "viem/accounts"
import {
  ItemType,
  OPENSEA_CONDUIT_ADDRESS,
  OPENSEA_CONDUIT_KEY,
} from "../src/constants"
import { SeaportError } from "../src/errors"
import { Seaport } from "../src/seaport"
import type {
  ApprovalAction,
  CreateOrderInput,
  OrderComponents,
} from "../src/types"
import { describeWithFixture } from "./utils/setup"
import { wrappedDigestAccount } from "./utils/wrapped-digest-signer"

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

describeWithFixture("Creating orders: terms, conduits and signers", fixture => {
  const nftId = 1n
  let offerer: Address
  let marketplace: Address

  beforeEach(async () => {
    ;[offerer, marketplace] = fixture.accounts
    await fixture.testErc721.write.mint([offerer, nftId])
  })

  // An order whose amounts change over time needs an end time (2100-01-01).
  const endTime = 4_102_444_800n

  const listing = (
    price: { amount: bigint; endAmount?: bigint } = { amount: parseEther("1") },
  ): CreateOrderInput => ({
    startTime: 0n,
    endTime,
    offer: [
      {
        itemType: ItemType.ERC721,
        token: fixture.testErc721.address,
        identifier: nftId,
      },
    ],
    consideration: [{ ...price, recipient: offerer }],
  })

  const componentsOf = async (
    input: CreateOrderInput,
  ): Promise<OrderComponents> => {
    const { actions } = await fixture.seaport.createOrder(input)
    const create = actions[actions.length - 1]
    if (create.type !== "create") throw new Error("expected create")
    return create.orderComponents
  }

  const unconfigured = (config: Record<string, unknown> = {}) =>
    new Seaport({
      publicClient: fixture.publicClient,
      walletClient: fixture.walletClient,
      seaportAddress: fixture.seaportContract.address,
      ...config,
    })

  describe("a price that is zero at one end", () => {
    it("keeps the seller's item when the price descends to zero", async () => {
      const { consideration } = await componentsOf(
        listing({ amount: parseEther("1"), endAmount: 0n }),
      )
      expect(
        consideration.map(({ startAmount, endAmount, recipient }) => ({
          startAmount,
          endAmount,
          recipient,
        })),
      ).to.deep.equal([
        { startAmount: parseEther("1"), endAmount: 0n, recipient: offerer },
      ])
    })

    it("keeps the seller's item when the price ascends from zero", async () => {
      const { consideration } = await componentsOf(
        listing({ amount: 0n, endAmount: parseEther("1") }),
      )
      expect(
        consideration.map(({ startAmount, endAmount, recipient }) => ({
          startAmount,
          endAmount,
          recipient,
        })),
      ).to.deep.equal([
        { startAmount: 0n, endAmount: parseEther("1"), recipient: offerer },
      ])
    })

    it("keeps a fee that descends to zero with the price", async () => {
      const { consideration } = await componentsOf({
        ...listing({ amount: parseEther("1"), endAmount: 0n }),
        fees: [{ recipient: marketplace, basisPoints: 250 }],
      })
      const fee = consideration.find(item => item.recipient === marketplace)
      expect(fee?.startAmount).to.eq(parseEther("0.025"))
      expect(fee?.endAmount).to.eq(0n)
    })

    it("drops the item a 100% fee empties even when its end price was zero", async () => {
      const { consideration } = await componentsOf({
        ...listing({ amount: parseEther("1"), endAmount: 0n }),
        fees: [{ recipient: marketplace, basisPoints: 10_000 }],
      })
      expect(consideration.map(item => item.recipient)).to.deep.equal([
        marketplace,
      ])
    })
  })

  it("refuses an amount that is negative at only one end", async () => {
    for (const price of [
      { amount: -1n, endAmount: 1n },
      { amount: 1n, endAmount: -1n },
    ]) {
      await rejectsWithCode(
        fixture.seaport.createOrder(listing(price)),
        "INVALID_AMOUNT",
      )
    }
  })

  describe("an offer whose amount descends", () => {
    const bid = (): CreateOrderInput => ({
      startTime: 0n,
      endTime,
      offer: [{ token: fixture.testErc20.address, amount: 10n, endAmount: 5n }],
      consideration: [
        {
          itemType: ItemType.ERC721,
          token: fixture.testErc721.address,
          identifier: nftId,
        },
      ],
    })

    it("is refused when the offerer cannot cover its start amount", async () => {
      await fixture.testErc20.write.mint([offerer, 9n])
      await rejectsWithCode(
        fixture.seaport.createOrder(bid()),
        "OFFERER_INSUFFICIENT_BALANCE",
      )
    })

    it("is approved for its start amount with exactApproval", async () => {
      await fixture.testErc20.write.mint([offerer, 10n])
      const { executeApprovals } = await fixture.seaport.createOrder(bid(), {
        exactApproval: true,
      })
      await executeApprovals()
      expect(
        await fixture.testErc20.read.allowance([
          offerer,
          fixture.seaportContract.address,
        ]),
      ).to.eq(10n)
    })
  })

  it("sends through a wallet client that was given no chain", async () => {
    const { publicClient, seaportContract } = fixture
    const seaport = unconfigured({
      walletClient: createWalletClient({
        account: offerer,
        transport: custom({
          request: ({ method, params }) =>
            publicClient.request({ method, params } as never),
        }),
      }),
    })
    await publicClient.waitForTransactionReceipt({
      hash: await seaport.bulkCancelOrders().transact(),
    })
    expect(await seaportContract.read.getCounter([offerer])).to.not.eq(0n)
  })

  it("resolves the OpenSea conduit key without any configuration", async () => {
    const { actions } = await unconfigured().createOrder({
      ...listing(),
      conduitKey: OPENSEA_CONDUIT_KEY,
    })
    const approval = actions[0] as ApprovalAction
    expect(approval.type).to.eq("approval")
    expect(approval.operator).to.eq(OPENSEA_CONDUIT_ADDRESS)
  })

  it("resolves a conduit key configured in upper case", async () => {
    const key = `0x${"ab".repeat(32)}` as Hex
    const conduit = fixture.accounts[7]
    const { actions } = await unconfigured({
      conduitKeyToConduit: { [`0x${"AB".repeat(32)}`]: conduit },
    }).createOrder({ ...listing(), conduitKey: key })
    expect((actions[0] as ApprovalAction).operator).to.eq(conduit)
  })

  it("uses the configured default conduit to create, fulfill and batch fulfill", async () => {
    const { testErc20, testErc721 } = fixture
    const defaultConduitKey = `0x${"cd".repeat(32)}` as Hex
    const [, , buyer, , , , , conduit] = fixture.accounts
    const seaport = unconfigured({
      defaultConduitKey,
      conduitKeyToConduit: { [defaultConduitKey]: conduit },
    })
    const operators = (actions: readonly { type: string }[]) =>
      actions
        .filter(({ type }) => type === "approval")
        .map(action => (action as ApprovalAction).operator)

    const input: CreateOrderInput = {
      ...listing(),
      consideration: [
        { amount: 10n, token: testErc20.address, recipient: offerer },
      ],
    }
    const { actions } = await seaport.createOrder(input)
    expect(operators(actions)).to.deep.equal([conduit])
    const create = actions[actions.length - 1]
    if (create.type !== "create") throw new Error("expected create")
    expect(create.orderComponents.conduitKey).to.eq(defaultConduitKey)

    await testErc721.write.setApprovalForAll([conduit, true])
    await testErc20.write.mint([buyer, 10n])
    const order = await create.createOrder()
    const single = await seaport.fulfillOrder({ order, account: buyer })
    expect(operators(single.actions)).to.deep.equal([conduit])
    const batch = await seaport.fulfillOrders({
      fulfillOrderDetails: [{ order }],
      account: buyer,
    })
    expect(operators(batch.actions)).to.deep.equal([conduit])
  })

  it("starts an order now when no startTime is given", async () => {
    const before = BigInt(Math.floor(Date.now() / 1000))
    const { startTime } = await componentsOf({
      ...listing(),
      startTime: undefined,
    })
    expect(startTime >= before).to.eq(true)
    expect(startTime <= BigInt(Math.floor(Date.now() / 1000))).to.eq(true)
  })

  it("names the missing wallet client when asked to sign without one", async () => {
    const seaport = new Seaport({ publicClient: fixture.publicClient })
    const components = await componentsOf(listing())
    await rejectsWithCode(
      seaport.signOrder(components),
      "MISSING_WALLET_CLIENT",
    )
  })

  it("asks for the approval when the offerer is the signer in another casing", async () => {
    const { actions } = await fixture.seaport.createOrder(listing(), {
      account: offerer,
      offerer: offerer.toLowerCase() as Address,
    })
    expect(actions.map(({ type }) => type)).to.deep.equal([
      "approval",
      "create",
    ])
  })

  it("signs with the local key when the account is its address in lower case", async () => {
    const { publicClient, chain, seaportContract } = fixture
    const account = privateKeyToAccount(generatePrivateKey())
    const seaport = new Seaport({
      publicClient,
      walletClient: createWalletClient({
        chain,
        account,
        transport: custom({
          request: ({ method, params }) => {
            if (method.startsWith("eth_sign")) {
              throw new Error(`the node cannot sign (${method})`)
            }
            return publicClient.request({ method, params } as never)
          },
        }),
      }),
      seaportAddress: seaportContract.address,
    })
    const signature = await seaport.signOrder(
      { ...(await componentsOf(listing())), offerer: account.address },
      { account: account.address.toLowerCase() as Address },
    )
    expect(size(signature)).to.eq(64)
  })

  it("refuses to build an instance without a public client", () => {
    expect(() => new Seaport({} as never))
      .to.throw(SeaportError)
      .with.property("code", "MISSING_PUBLIC_CLIENT")
  })

  describe("bulk orders", () => {
    it("accepts 2^24 orders and refuses one more", async () => {
      // Sparse arrays, so nothing is allocated. With no account the call stops
      // right after the count check.
      const seaport = new Seaport({ publicClient: fixture.publicClient })
      await rejectsWithCode(
        seaport.createBulkOrders(new Array(2 ** 24)),
        "MISSING_ACCOUNT",
      )
      await rejectsWithCode(
        seaport.createBulkOrders(new Array(2 ** 24 + 1)),
        "INVALID_BULK_ORDER",
      )
    })

    it("freezes the array of orders the signature covers", async () => {
      const { actions } = await fixture.seaport.createBulkOrders([
        listing(),
        listing(),
      ])
      const create = actions[actions.length - 1]
      if (create.type !== "createBulk") throw new Error("expected createBulk")
      expect(() => {
        ;(create.orderComponents as OrderComponents[]).reverse()
      }).to.throw(TypeError)
    })

    it("does not compact the signature when only some orders are the signer's", async () => {
      const key = generatePrivateKey()
      const signer = wrappedDigestAccount(key, digest => digest)
      const components = await componentsOf(listing())
      const orders = await fixture.seaport.signBulkOrder(
        [
          { ...components, offerer: privateKeyToAddress(key) },
          { ...components, offerer: fixture.testERC1271Wallet.address },
        ],
        { account: signer },
      )
      // 65 + 3 + 32: the signature as produced, the key and one proof element.
      expect(orders.map(({ signature }) => size(signature))).to.deep.equal([
        100, 100,
      ])
    })

    it("leaves no unhandled rejection when an order fails before the counter read does", async () => {
      const { publicClient } = fixture
      const seaport = unconfigured({
        publicClient: {
          ...publicClient,
          chain: undefined,
          readContract: async () => {
            throw new Error("node unavailable")
          },
        },
      })
      const unhandled: unknown[] = []
      const listener = (reason: unknown) => unhandled.push(reason)
      process.prependListener("unhandledRejection", listener)
      try {
        await rejectsWithCode(
          seaport.createBulkOrders([listing({ amount: -1n })]),
          "INVALID_AMOUNT",
        )
        await new Promise(resolve => setImmediate(resolve))
      } finally {
        process.removeListener("unhandledRejection", listener)
      }
      expect(unhandled).to.deep.equal([])
    })
  })
})
