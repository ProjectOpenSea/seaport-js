import { expect } from "chai"
import {
  type Address,
  createPublicClient,
  createWalletClient,
  type Hex,
  http,
  parseEther,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { ItemType } from "../src/constants"
import { Seaport } from "../src/seaport"
import type { CreateOrderInput } from "../src/types"
import { describeWithFixture } from "./utils/setup"

/**
 * Each operation reads everything it needs in one request, and a private key
 * account signs and sends without asking the node for anything it already
 * read. These pin the requests each operation makes, and fulfill the orders
 * signed this way so Seaport itself checks the signatures.
 */
describeWithFixture(
  "Each operation reads the chain in one request",
  fixture => {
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
      await testErc721.write.setApprovalForAll(
        [seaportContract.address, true],
        {
          account: privateKeyToAccount(offererKey),
        },
      )
    })

    it("creates and signs an order with one eth_call", async () => {
      const seaport = countingSeaport(offererKey)

      const order = await (
        await seaport.createOrder(listing(offerer, 1n))
      ).executeAllActions()
      expect(methods).to.deep.equal(["eth_call"])

      methods = []
      const fulfillerSeaport = countingSeaport(fulfillerKey)
      const { executeAllActions } = await fulfillerSeaport.fulfillOrder({
        order,
      })
      const hash = await executeAllActions()
      // One eth_call for the checks. Sending then works out the gas once: viem
      // does it while preparing the transaction (eth_fillTransaction, or
      // eth_estimateGas on older viem), and the library adds no estimate or
      // chain id request of its own.
      expect(methods[0]).to.equal("eth_call")
      expect(methods.filter(m => m === "eth_call")).to.have.length(1)
      expect(
        methods.filter(
          m => m === "eth_estimateGas" || m === "eth_fillTransaction",
        ),
      ).to.have.length(1)
      expect(methods).to.not.include("eth_chainId")
      await fixture.publicClient.waitForTransactionReceipt({ hash })
      expect(await fixture.testErc721.read.ownerOf([1n])).to.equal(fulfiller)
    })

    it("creates and signs a bulk listing with one eth_call", async () => {
      const seaport = countingSeaport(offererKey)

      const orders = await (
        await seaport.createBulkOrders([
          listing(offerer, 1n),
          listing(offerer, 2n),
          listing(offerer, 3n),
        ])
      ).executeAllActions()
      expect(methods).to.deep.equal(["eth_call"])

      methods = []
      const { executeAllActions } = await countingSeaport(
        fulfillerKey,
      ).fulfillOrders({
        fulfillOrderDetails: orders.map(order => ({ order })),
      })
      expect(methods).to.deep.equal(["eth_call"])

      await fixture.publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })
      for (const nftId of [1n, 2n, 3n]) {
        expect(await fixture.testErc721.read.ownerOf([nftId])).to.equal(
          fulfiller,
        )
      }
    })

    it("reads each value once without Multicall3, all in parallel", async () => {
      const order = await (
        await countingSeaport(offererKey).createOrder(listing(offerer, 4n))
      ).executeAllActions()
      methods = []

      const { executeAllActions } = await countingSeaport(
        fulfillerKey,
        false,
      ).fulfillOrder({ order })

      // Balances, approvals, the order status and counter as eth_calls, with
      // the native balance, block time and chain id alongside them.
      expect([...new Set(methods)].sort()).to.deep.equal([
        "eth_call",
        "eth_chainId",
        "eth_getBalance",
        "eth_getBlockByNumber",
      ])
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
  },
)
