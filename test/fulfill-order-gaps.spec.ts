import { expect } from "chai"
import {
  type Address,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  parseEther,
} from "viem"
import { seaportAbi } from "../src/abi"
import { ItemType } from "../src/constants"
import { SeaportError } from "../src/errors"
import { Seaport } from "../src/seaport"
import type { CreateOrderInput, OrderWithCounter } from "../src/types"
import { MerkleTree } from "../src/utils/merkletree"
import { describeWithFixture } from "./utils/setup"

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

describeWithFixture(
  "Fulfilling orders: amounts, status and checks",
  fixture => {
    const nftId = 1n
    let offerer: Address
    let fulfiller: Address
    let other: Address

    beforeEach(async () => {
      ;[offerer, , fulfiller, other] = fixture.accounts
      await fixture.testErc721.write.mint([offerer, nftId])
    })

    const erc721 = (identifier = nftId) => ({
      itemType: ItemType.ERC721 as const,
      token: fixture.testErc721.address,
      identifier,
    })

    const create = async (
      input: Partial<CreateOrderInput> = {},
      account = offerer,
    ): Promise<OrderWithCounter> =>
      (
        await fixture.seaport.createOrder(
          {
            startTime: 0n,
            offer: [erc721()],
            consideration: [{ amount: parseEther("1"), recipient: account }],
            ...input,
          },
          { account },
        )
      ).executeAllActions()

    const mined = async (hash: Promise<`0x${string}`>) =>
      fixture.publicClient.waitForTransactionReceipt({ hash: await hash })

    const latestTimestamp = async () =>
      (await fixture.publicClient.getBlock({ blockTag: "latest" })).timestamp

    const valueToFill = async (order: OrderWithCounter) => {
      const { actions } = await fixture.seaport.fulfillOrder({
        order,
        account: fulfiller,
      })
      return actions[
        actions.length - 1
      ].transactionMethods.buildTransaction() as { value: bigint }
    }

    it("sends five minutes of increase on top of an ascending price by default", async () => {
      const now = await latestTimestamp()
      const startTime = now - 1_000n
      const order = await create({
        startTime,
        endTime: startTime + 10_000n,
        consideration: [
          { amount: 10_000n, endAmount: 20_000n, recipient: offerer },
        ],
      })
      // The price rises by 1 wei a second from 10,000.
      const { value } = await valueToFill(order)
      const elapsed = (await latestTimestamp()) - startTime
      expect(value).to.eq(10_000n + elapsed + 300n)
    })

    it("rounds a descending native price up, as Seaport does", async () => {
      const now = await latestTimestamp()
      const startTime = now - 1_000n
      const duration = 9_973n
      const order = await create({
        startTime,
        endTime: startTime + duration,
        consideration: [{ amount: 1_000n, endAmount: 1n, recipient: offerer }],
      })
      const { value } = await valueToFill(order)
      const elapsed = (await latestTimestamp()) - startTime
      const exact = 1_000n * (duration - elapsed) + 1n * elapsed
      expect(exact % duration).to.not.eq(0n)
      expect(value).to.eq(exact / duration + 1n)
    })

    describe("a listing whose seller no longer holds the NFT", () => {
      for (const route of ["basic", "standard"] as const) {
        it(`is refused on the ${route} route`, async () => {
          const order = await create()
          await fixture.testErc721.write.transferFrom([offerer, other, nftId], {
            account: offerer,
          })
          await rejectsWithCode(
            fixture.seaport.fulfillOrder({
              order,
              account: fulfiller,
              ...(route === "standard" ? { recipient: other } : {}),
            }),
            "OFFERER_INSUFFICIENT_BALANCE",
          )
        })
      }
    })

    it("fills around an entry of a repeated criteria listing that Seaport skips", async () => {
      const { seaport, testErc1155 } = fixture
      for (const id of [1n, 2n, 3n]) {
        await testErc1155.write.mint([offerer, id, 2n])
      }
      const order = await create({
        allowPartialFills: true,
        offer: [
          {
            itemType: ItemType.ERC1155,
            token: testErc1155.address,
            identifiers: [],
            amount: 2n,
          },
        ],
        consideration: [{ amount: parseEther("2"), recipient: offerer }],
      })
      // One unit of id 1 leaves one, so Seaport skips the two of id 2 and fills
      // the one of id 3.
      const { executeAllActions } = await seaport.fulfillOrders({
        fulfillOrderDetails: (
          [
            [1n, 1n],
            [2n, 2n],
            [3n, 1n],
          ] as const
        ).map(([identifier, unitsToFill]) => ({
          order,
          unitsToFill,
          offerCriteria: [{ identifier, proof: [] }],
        })),
        account: fulfiller,
      })
      await mined(executeAllActions())
      const held = [1n, 2n, 3n].map(id =>
        testErc1155.read.balanceOf([fulfiller, id]),
      )
      expect(await Promise.all(held)).to.deep.equal([1n, 0n, 1n])
    })

    it("rejects a criteria-based tip in fulfillOrders", async () => {
      const { seaport, testErc721 } = fixture
      await testErc721.write.mint([fulfiller, 42n])
      const tree = new MerkleTree([42n, 43n])
      const order = await create()
      await rejectsWithCode(
        seaport.fulfillOrders({
          fulfillOrderDetails: [
            {
              order,
              considerationCriteria: [
                { identifier: 42n, proof: tree.getProof(42n) },
              ],
              tips: [
                {
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  criteria: tree.getRoot(),
                  recipient: other,
                },
              ],
            },
          ],
          account: fulfiller,
        }),
        "CRITERIA_TIP_UNSUPPORTED",
      )
    })

    describe("matching orders with native items and no value", () => {
      const native = [{ itemType: ItemType.NATIVE }]
      const nft = [{ itemType: ItemType.ERC721 }]
      for (const [side, parameters] of [
        ["offer", { offer: native, consideration: nft }],
        ["consideration", { offer: nft, consideration: native }],
      ] as const) {
        it(`refuses a native item found only in the ${side}`, () => {
          const orders = [{ parameters, signature: "0x" }] as never
          for (const match of [
            () => fixture.seaport.matchOrders({ orders, fulfillments: [] }),
            () =>
              fixture.seaport.matchAdvancedOrders({
                orders,
                criteriaResolvers: [],
                fulfillments: [],
                recipient: fulfiller,
              }),
          ]) {
            expect(match)
              .to.throw(SeaportError)
              .with.property("code", "MISSING_NATIVE_VALUE")
          }
        })
      }
    })

    describe("an order signed under an earlier counter", () => {
      const staleOrder = async () => {
        const order = await create()
        await mined(
          fixture.seaport.bulkCancelOrders({ account: offerer }).transact(),
        )
        return order
      }

      it("is reported cancelled, and dropped from a batch, when also cancelled under the current counter", async () => {
        const { seaport, testErc721 } = fixture
        const order = await staleOrder()
        const counter = await seaport.getCounter(offerer)
        await mined(
          seaport
            .cancelOrders([{ ...order.parameters, counter }], {
              account: offerer,
            })
            .transact(),
        )
        await rejectsWithCode(
          seaport.fulfillOrder({ order, account: fulfiller }),
          "ORDER_CANCELLED",
        )

        await testErc721.write.mint([other, 2n])
        const live = await create({ offer: [erc721(2n)] }, other)
        const { executeAllActions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order }, { order: live }],
          account: fulfiller,
        })
        await mined(executeAllActions())
        expect(await testErc721.read.ownerOf([2n])).to.eq(fulfiller)
      })

      it("surfaces a validate revert that is not about the signature", async () => {
        const order = await staleOrder()
        await expect(
          fixture.seaport.fulfillOrder({
            order: {
              ...order,
              parameters: {
                ...order.parameters,
                totalOriginalConsiderationItems: 5n,
              },
            },
            account: fulfiller,
          }),
        ).to.be.revertedWithCustomError("MissingOriginalConsiderationItems")
      })

      it("surfaces a validate revert whose data the node returned empty", async () => {
        const { publicClient, walletClient, seaportContract } = fixture
        const order = await staleOrder()
        const revert = new ContractFunctionExecutionError(
          new ContractFunctionRevertedError({
            abi: seaportAbi,
            data: "0x",
            functionName: "validate",
            message: "execution reverted",
          }),
          { abi: seaportAbi, args: [[]], functionName: "validate" },
        )
        const seaport = new Seaport({
          publicClient: {
            ...publicClient,
            simulateContract: async () => {
              throw revert
            },
          } as unknown as typeof publicClient,
          walletClient,
          seaportAddress: seaportContract.address,
        })
        const error = await seaport
          .fulfillOrder({ order, account: fulfiller })
          .then(
            () => undefined,
            (e: unknown) => e,
          )
        expect(error).to.eq(revert)
      })
    })

    it("approves an ERC1155 collection when exactApproval is set", async () => {
      const { seaport, testErc1155, seaportContract } = fixture
      await testErc1155.write.mint([offerer, nftId, 5n])
      const { executeApprovals } = await seaport.createOrder(
        {
          startTime: 0n,
          offer: [
            {
              itemType: ItemType.ERC1155,
              token: testErc1155.address,
              identifier: nftId,
              amount: 5n,
            },
          ],
          consideration: [{ amount: parseEther("1"), recipient: offerer }],
        },
        { exactApproval: true },
      )
      await executeApprovals()
      expect(
        await testErc1155.read.isApprovedForAll([
          offerer,
          seaportContract.address,
        ]),
      ).to.eq(true)
    })

    it("leaves the batch's total native cost to the wallet when each order alone is covered", async () => {
      const { seaport, testClient, testErc721 } = fixture
      await testErc721.write.mint([offerer, 2n])
      const orders = [await create(), await create({ offer: [erc721(2n)] })]
      await testClient.setBalance({
        address: fulfiller,
        value: parseEther("1.5"),
      })
      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: orders.map(order => ({ order })),
        account: fulfiller,
      })
      expect(
        actions[actions.length - 1].transactionMethods.buildTransaction().value,
      ).to.eq(parseEther("2"))
    })

    it("prices an ascending listing from zero with a fee", async () => {
      const { consideration } = (
        await create({
          endTime: 4_102_444_800n,
          consideration: [
            { amount: 0n, endAmount: parseEther("1"), recipient: offerer },
          ],
          fees: [{ recipient: other, basisPoints: 250 }],
        })
      ).parameters
      expect(
        consideration.map(item => [item.startAmount, item.endAmount]),
      ).to.deep.equal([
        [0n, parseEther("0.975")],
        [0n, parseEther("0.025")],
      ])
    })
  },
)
