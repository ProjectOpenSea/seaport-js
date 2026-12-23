import { expect } from "chai"
import {
  type Address,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  type Hex,
  http,
  parseEther,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { erc721Abi } from "../src/abi/erc"
import { ItemType, MAX_INT } from "../src/constants"
import { Seaport } from "../src/seaport"
import type { CreateOrderInput } from "../src/types"
import { approvedItemAmount } from "../src/utils/approval"
import { batchReads } from "../src/utils/reads"
import { describeWithFixture } from "./utils/setup"

/**
 * Each operation sends its contract reads as one Multicall3 call, alongside the
 * native balance and block it needs, and signing reads the chain id once from
 * each client. These pin the requests each operation makes, and fulfill the
 * orders signed this way so Seaport itself checks the signatures.
 */
describeWithFixture("Each operation batches its contract reads", fixture => {
  let methods: string[]

  const countingSeaport = (privateKey: Hex, withChain = true) => {
    const transport = http(process.env.SEAPORT_JS_RPC_URL, {
      batch: false,
      onFetchRequest: async request => {
        const body = await request.clone().json()
        for (const { method } of [body].flat()) methods.push(method)
      },
    })
    const chain = withChain ? fixture.chain : undefined
    return new Seaport({
      publicClient: createPublicClient({ chain, transport }),
      walletClient: createWalletClient({
        chain,
        transport,
        account: privateKeyToAccount(privateKey),
      }),
      seaportAddress: fixture.seaportContract.address,
      domainRegistryAddress: fixture.domainRegistry.address,
    })
  }

  const listing = (offerer: Address, nftId: bigint): CreateOrderInput => ({
    startTime: 0n,
    offer: [
      {
        itemType: ItemType.ERC721,
        token: fixture.testErc721.address,
        identifier: nftId,
      },
    ],
    consideration: [{ amount: parseEther("1"), recipient: offerer }],
    fees: [{ recipient: fixture.accounts[5], basisPoints: 250 }],
  })

  const offererKey = generatePrivateKey()
  const fulfillerKey = generatePrivateKey()
  const offerer = privateKeyToAccount(offererKey).address
  const fulfiller = privateKeyToAccount(fulfillerKey).address

  beforeEach(async () => {
    const { testClient, testErc721, seaportContract } = fixture
    methods = []
    for (const address of [offerer, fulfiller]) {
      await testClient.setBalance({ address, value: parseEther("100") })
    }
    for (const nftId of [1n, 2n, 3n, 4n]) {
      await testErc721.write.mint([offerer, nftId])
    }
    await testErc721.write.setApprovalForAll([seaportContract.address, true], {
      account: privateKeyToAccount(offererKey),
    })
  })

  // The fulfiller pays in the native token, so a fulfillment also reads its
  // balance and the latest block, concurrently with the eth_call.
  const fulfillReads = ["eth_call", "eth_getBalance", "eth_getBlockByNumber"]

  it("creates and signs an order with one eth_call", async () => {
    const seaport = countingSeaport(offererKey)

    const { executeAllActions: create } = await seaport.createOrder(
      listing(offerer, 1n),
    )
    expect(methods).to.deep.equal(["eth_call"])

    methods = []
    const order = await create()
    // The wallet's and the node's chain ids, once each: the second feeds
    // the EIP-712 domain.
    expect(methods).to.deep.equal(["eth_chainId", "eth_chainId"])

    methods = []
    const fulfillerSeaport = countingSeaport(fulfillerKey)
    const { executeAllActions } = await fulfillerSeaport.fulfillOrder({
      order,
    })
    expect([...methods].sort()).to.deep.equal(fulfillReads)

    const hash = await executeAllActions()
    await fixture.publicClient.waitForTransactionReceipt({ hash })
    expect(await fixture.testErc721.read.ownerOf([1n])).to.equal(fulfiller)
  })

  it("creates and signs a bulk listing with one eth_call", async () => {
    const seaport = countingSeaport(offererKey)

    const { executeAllActions: create } = await seaport.createBulkOrders([
      listing(offerer, 1n),
      listing(offerer, 2n),
      listing(offerer, 3n),
    ])
    expect(methods).to.deep.equal(["eth_call"])

    methods = []
    const orders = await create()
    expect(methods).to.deep.equal(["eth_chainId", "eth_chainId"])

    methods = []
    const { executeAllActions } = await countingSeaport(
      fulfillerKey,
    ).fulfillOrders({
      fulfillOrderDetails: orders.map(order => ({ order })),
    })
    expect([...methods].sort()).to.deep.equal(fulfillReads)

    await fixture.publicClient.waitForTransactionReceipt({
      hash: await executeAllActions(),
    })
    for (const nftId of [1n, 2n, 3n]) {
      expect(await fixture.testErc721.read.ownerOf([nftId])).to.equal(fulfiller)
    }
  })

  it("reads in parallel without Multicall3", async () => {
    const order = await (
      await countingSeaport(offererKey).createOrder(listing(offerer, 4n))
    ).executeAllActions()
    methods = []

    const { executeAllActions } = await countingSeaport(
      fulfillerKey,
      false,
    ).fulfillOrder({ order })

    // Balances, approvals, the order status and counter as separate
    // eth_calls, with the native balance and block alongside them.
    expect([...new Set(methods)].sort()).to.deep.equal(fulfillReads)
    expect(methods.filter(m => m === "eth_call").length).to.be.greaterThan(1)
    expect(methods.filter(m => m !== "eth_call")).to.have.length(2)
    await fixture.publicClient.waitForTransactionReceipt({
      hash: await executeAllActions(),
    })
    expect(await fixture.testErc721.read.ownerOf([4n])).to.equal(fulfiller)
  })

  it("rejects a send that would revert with Seaport's error, before signing it", async () => {
    const order = await (
      await countingSeaport(offererKey).createOrder(listing(offerer, 1n))
    ).executeAllActions()
    const { actions } = await countingSeaport(fulfillerKey).fulfillOrder({
      order,
    })
    const fulfill = actions[actions.length - 1]
    if (fulfill.type !== "exchange") throw new Error("no exchange action")
    methods = []

    await expect(
      fulfill.transactionMethods.transact({ value: 1n }),
    ).to.be.revertedWithCustomError("InsufficientNativeTokensSupplied")
    expect(methods).to.not.include("eth_sendRawTransaction")
  })

  it("fails a reverting read in a batch as readContract does", async () => {
    const { publicClient } = countingSeaport(offererKey)
    const ownerOf = {
      address: fixture.testErc721.address,
      abi: erc721Abi,
      functionName: "ownerOf",
    } as const
    const reader = batchReads(publicClient)
    const [owned, missing] = await Promise.allSettled([
      reader.readContract({ ...ownerOf, args: [1n] }),
      reader.readContract({ ...ownerOf, args: [999n] }),
    ])
    expect(methods).to.deep.equal(["eth_call"])
    expect(owned).to.deep.equal({ status: "fulfilled", value: offerer })

    const direct = await publicClient
      .readContract({ ...ownerOf, args: [999n] })
      .then(
        () => {
          throw new Error("read succeeded")
        },
        (error: ContractFunctionExecutionError) => error,
      )
    if (missing.status !== "rejected") throw new Error("read succeeded")
    expect(missing.reason).to.be.instanceOf(ContractFunctionExecutionError)
    expect(direct).to.be.instanceOf(ContractFunctionExecutionError)
    expect(missing.reason.cause.name).to.equal(direct.cause.name)
    expect(missing.reason.cause.shortMessage).to.equal(
      direct.cause.shortMessage,
    )
  })

  it("reads getApproved with isApprovedForAll, and fails on it only when it is needed", async () => {
    const { publicClient } = countingSeaport(offererKey)
    const { testErc1155, seaportContract } = fixture
    // An ERC1155 contract read as an ERC721 has isApprovedForAll, but its
    // getApproved reverts.
    await testErc1155.write.setApprovalForAll([seaportContract.address, true], {
      account: privateKeyToAccount(offererKey),
    })
    methods = []
    const item = {
      itemType: ItemType.ERC721,
      token: testErc1155.address,
      identifierOrCriteria: 1n,
      startAmount: 1n,
      endAmount: 1n,
    }

    expect(
      await approvedItemAmount(
        offerer,
        item,
        seaportContract.address,
        batchReads(publicClient),
      ),
    ).to.equal(MAX_INT)
    expect(methods).to.deep.equal(["eth_call"])

    await expect(
      approvedItemAmount(
        fulfiller,
        item,
        seaportContract.address,
        batchReads(publicClient),
      ),
    ).to.be.rejectedWith(ContractFunctionExecutionError)
  })

  it("reads getApproved only after isApprovedForAll when reads are not batched", async () => {
    const { publicClient } = countingSeaport(offererKey, false)
    const { testErc721, seaportContract } = fixture
    methods = []
    const item = {
      itemType: ItemType.ERC721,
      token: testErc721.address,
      identifierOrCriteria: 1n,
      startAmount: 1n,
      endAmount: 1n,
    }

    // The offerer approved the collection for all in beforeEach, so an
    // unbatched reader makes the one isApprovedForAll call and stops.
    expect(
      await approvedItemAmount(
        offerer,
        item,
        seaportContract.address,
        batchReads(publicClient),
      ),
    ).to.equal(MAX_INT)
    expect(methods).to.deep.equal(["eth_call"])

    // Not approved for all: getApproved follows, as on 6.0.1.
    methods = []
    expect(
      await approvedItemAmount(
        fulfiller,
        item,
        seaportContract.address,
        batchReads(publicClient),
      ),
    ).to.equal(0n)
    expect(methods).to.deep.equal(["eth_call", "eth_call"])
  })

  it("falls back to direct reads when the chain's Multicall3 address has no code", async () => {
    const transport = http(process.env.SEAPORT_JS_RPC_URL, { batch: false })
    const chain = {
      ...fixture.chain,
      contracts: {
        multicall3: {
          address: "0x000000000000000000000000000000000000dEaD" as Address,
        },
      },
    }
    const reader = batchReads(createPublicClient({ chain, transport }))
    const { testErc721, seaportContract } = fixture

    const [owner, approvedForAll] = await Promise.all([
      reader.readContract({
        address: testErc721.address,
        abi: erc721Abi,
        functionName: "ownerOf",
        args: [1n],
      }),
      reader.readContract({
        address: testErc721.address,
        abi: erc721Abi,
        functionName: "isApprovedForAll",
        args: [offerer, seaportContract.address],
      }),
    ])
    expect(owner).to.equal(offerer)
    expect(approvedForAll).to.equal(true)
  })

  it("falls back to direct reads when viem also batches calls and Multicall3 has no code", async () => {
    const targets: string[] = []
    const transport = http(process.env.SEAPORT_JS_RPC_URL, {
      batch: false,
      onFetchRequest: async request => {
        const body = await request.clone().json()
        if (body.method === "eth_call") {
          targets.push(body.params[0].to.toLowerCase())
        }
      },
    })
    const chain = {
      ...fixture.chain,
      contracts: {
        multicall3: {
          address: "0x000000000000000000000000000000000000dEaD" as Address,
        },
      },
    }
    const publicClient = createPublicClient({
      chain,
      transport,
      batch: { multicall: true },
    })
    const reader = batchReads(publicClient)
    const { testErc721, seaportContract } = fixture

    const [owner, approvedForAll] = await Promise.all([
      reader.readContract({
        address: testErc721.address,
        abi: erc721Abi,
        functionName: "ownerOf",
        args: [1n],
      }),
      reader.readContract({
        address: testErc721.address,
        abi: erc721Abi,
        functionName: "isApprovedForAll",
        args: [offerer, seaportContract.address],
      }),
    ])
    expect(owner).to.equal(offerer)
    expect(approvedForAll).to.equal(true)
    const token = testErc721.address.toLowerCase()
    expect(targets).to.deep.eq([
      chain.contracts.multicall3.address.toLowerCase(),
      token,
      token,
    ])

    // The single queued read should also bypass automatic multicall.
    targets.length = 0
    expect(
      await reader.readContract({
        address: testErc721.address,
        abi: erc721Abi,
        functionName: "ownerOf",
        args: [1n],
      }),
    ).to.equal(offerer)
    expect(targets).to.deep.eq([token])
    // If the direct call really reverts, retain the per-contract viem error.
    targets.length = 0
    const error = await reader
      .readContract({
        address: testErc721.address,
        abi: erc721Abi,
        functionName: "ownerOf",
        args: [999n],
      })
      .catch((error: unknown) => error)
    expect(error).to.be.instanceOf(ContractFunctionExecutionError)
    if (!(error instanceof ContractFunctionExecutionError)) {
      throw new Error("expected the contract read to revert")
    }
    expect(
      error.walk(e => e instanceof ContractFunctionRevertedError),
    ).to.be.instanceOf(ContractFunctionRevertedError)
    expect(targets).to.deep.eq([token])
    expect(publicClient.batch?.multicall).to.eq(true)
  })
})
