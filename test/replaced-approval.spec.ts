import { expect } from "chai"
import {
  type Address,
  createPublicClient,
  createWalletClient,
  type Hash,
  type Hex,
  http,
  parseGwei,
  type Transport,
} from "viem"
import { ItemType } from "../src/constants"
import { SeaportError } from "../src/errors"
import { Seaport } from "../src/seaport"
import { describeWithFixture } from "./utils/setup"

type Replacement = { to: Address; value?: bigint; data?: Hex }

// A wallet cancels or speeds up a pending transaction by sending another one
// with the same nonce and a higher fee. viem's waitForTransactionReceipt then
// resolves with the receipt of whichever one was mined.
describeWithFixture(
  "As a user I want to change my mind about an approval in my wallet",
  fixture => {
    const price = 100n

    let offerer: Address
    let fulfiller: Address
    let operator: Address

    beforeEach(async () => {
      ;[offerer, fulfiller] = fixture.accounts
      operator = fixture.seaportContract.address
      await fixture.testErc721.write.mint([offerer, 1n])
      await fixture.testErc20.write.mint([fulfiller, price])
    })

    afterEach(() => fixture.testClient.setAutomine(true))

    /**
     * Runs `act` with a wallet for `account` whose first transaction, the
     * approval, stays pending until `replace` has been mined in its place.
     * Also returns the methods the wallet was asked for.
     */
    const runReplacingFirstTransaction = async (
      account: Address,
      act: (seaport: Seaport) => Promise<unknown>,
      replace: (pending: Replacement) => Replacement,
    ) => {
      const { chain, seaportContract, testClient } = fixture
      const requested: string[] = []
      let onSeenPending: (hash: Hash) => void
      const seenPending = new Promise<Hash>(resolve => {
        onSeenPending = resolve
      })

      // The fixture's transport holds a sent transaction until it is mined,
      // which would never happen here.
      const rpc = http(process.env.SEAPORT_JS_RPC_URL)
      const transport: Transport = options => {
        const inner = rpc(options)
        const request = (async (args: Parameters<typeof inner.request>[0]) => {
          requested.push(args.method)
          const result = await inner.request(args)
          // viem can only tell that a transaction was replaced once it has
          // read the original one.
          if (args.method === "eth_getTransactionByHash" && result) {
            onSeenPending((args.params as [Hash])[0])
          }
          return result
        }) as typeof inner.request
        return { ...inner, request }
      }
      const publicClient = createPublicClient({
        chain,
        transport,
        cacheTime: 0,
        pollingInterval: 50,
      })
      const walletClient = createWalletClient({ chain, transport, account })
      const seaport = new Seaport({
        publicClient,
        walletClient,
        seaportAddress: seaportContract.address,
      })

      await testClient.setAutomine(false)
      const outcome = act(seaport).then(
        result => ({ result, error: undefined }),
        (error: unknown) => ({ result: undefined, error }),
      )

      const { nonce, to, value, input } = await publicClient.getTransaction({
        hash: await seenPending,
      })
      const replacement = await walletClient.sendTransaction({
        ...replace({ to: to as Address, value, data: input }),
        nonce,
        gas: 100_000n,
        maxFeePerGas: parseGwei("200"),
        maxPriorityFeePerGas: parseGwei("100"),
      })
      await testClient.setAutomine(true)
      await testClient.mine({ blocks: 1 })

      return { ...(await outcome), replacement, requested }
    }

    const list = async (seaport: Seaport) =>
      (
        await seaport.createOrder({
          startTime: 0n,
          offer: [
            {
              itemType: ItemType.ERC721,
              token: fixture.testErc721.address,
              identifier: 1n,
            },
          ],
          consideration: [{ token: fixture.testErc20.address, amount: price }],
        })
      ).executeAllActions()

    const expectReplaced = (error: unknown, replacement: Hash) => {
      expect(error, "expected a SeaportError").to.be.instanceOf(SeaportError)
      expect((error as SeaportError).code).to.eq("APPROVAL_REPLACED")
      expect((error as SeaportError).message).to.contain(replacement)
    }

    const count = (methods: string[], method: string) =>
      methods.filter(name => name === method).length

    for (const [name, replace] of Object.entries({
      "a cancelled": () => ({ to: offerer, value: 0n }),
      "a replaced": () => ({ to: fulfiller, value: 1n }),
    })) {
      it(`does not sign an order after ${name} approval`, async () => {
        const { error, replacement, requested } =
          await runReplacingFirstTransaction(offerer, list, replace)

        expectReplaced(error, replacement)
        expect(requested).not.to.include("eth_signTypedData_v4")
        expect(
          await fixture.testErc721.read.isApprovedForAll([offerer, operator]),
        ).to.eq(false)
      })
    }

    it("does not attempt the fulfillment after a cancelled approval", async () => {
      const order = await list(fixture.seaport)

      const { error, replacement, requested } =
        await runReplacingFirstTransaction(
          fulfiller,
          async seaport =>
            (await seaport.fulfillOrder({ order })).executeAllActions(),
          () => ({ to: fulfiller, value: 0n }),
        )

      expectReplaced(error, replacement)
      // The approval and the replacement sent above, and no fulfillment.
      expect(count(requested, "eth_sendTransaction")).to.eq(2)
      expect(count(requested, "eth_estimateGas")).to.eq(1)
    })

    it("signs the order after an approval that was sped up", async () => {
      const { result, error } = await runReplacingFirstTransaction(
        offerer,
        list,
        pending => pending,
      )

      expect(error).to.eq(undefined)
      expect(result).to.have.property("signature")
      expect(
        await fixture.testErc721.read.isApprovedForAll([offerer, operator]),
      ).to.eq(true)
    })
  },
)
