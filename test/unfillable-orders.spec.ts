import { expect } from "chai"
import { type Address, getContract, type Hex, parseEther } from "viem"
import { conduitControllerAbi } from "../src/abi"
import { ItemType, NO_CONDUIT, OrderType } from "../src/constants"
import { SeaportError, type SeaportErrorCode } from "../src/errors"
import { Seaport } from "../src/seaport"
import type {
  ConsiderationInputItem,
  CreateInputItem,
  CreateOrderInput,
  OrderWithCounter,
} from "../src/types"
import { getMaximumSizeForOrder } from "../src/utils/item"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want an order that can never be filled refused before I sign it",
  fixture => {
    let offerer: Address
    let fulfiller: Address

    beforeEach(async () => {
      ;[offerer, fulfiller] = fixture.accounts
      await fixture.testErc721.write.mint([offerer, 1n])
      await fixture.testErc1155.write.mint([offerer, 1n, 5n])
      await fixture.testErc20.write.mint([offerer, 100n])
    })

    const nft = (): CreateInputItem => ({
      itemType: ItemType.ERC721,
      token: fixture.testErc721.address,
      identifier: 1n,
    })

    const listing = (
      overrides: Partial<CreateOrderInput> = {},
    ): CreateOrderInput => ({
      startTime: 0n,
      offer: [nft()],
      consideration: [{ amount: 100n }],
      ...overrides,
    })

    const rejectsWithCode = async (
      promise: Promise<unknown>,
      code: SeaportErrorCode,
    ) => {
      const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
      )
      expect(error, `expected a SeaportError ${code}`).to.be.instanceOf(
        SeaportError,
      )
      expect((error as SeaportError).code).to.eq(code)
    }

    const paths = {
      createOrder: (input: CreateOrderInput) =>
        fixture.seaport.createOrder(input),
      createBulkOrders: (input: CreateOrderInput) =>
        fixture.seaport.createBulkOrders([listing(), input]),
    }

    for (const [name, create] of Object.entries(paths)) {
      describe(name, () => {
        it("refuses an endTime before or equal to the startTime", async () => {
          for (const endTime of [9n, 10n]) {
            await rejectsWithCode(
              create(listing({ startTime: 10n, endTime })),
              "INVALID_TIME",
            )
          }
          await create(listing({ startTime: 10n, endTime: 11n }))
        })

        it("refuses an item that is zero for the whole order, on either side", async () => {
          const zeroErc20 = { token: fixture.testErc20.address, amount: 0n }
          await rejectsWithCode(
            create(listing({ offer: [nft(), zeroErc20] })),
            "INVALID_AMOUNT",
          )
          await rejectsWithCode(
            create(
              listing({
                consideration: [{ amount: 100n }, { amount: 0n }],
              }),
            ),
            "INVALID_AMOUNT",
          )
        })

        it("keeps an item that is zero at only one end", async () => {
          await create(
            listing({ consideration: [{ amount: 0n, endAmount: 100n }] }),
          )
          await create(
            listing({ consideration: [{ amount: 100n, endAmount: 0n }] }),
          )
        })

        it("refuses an ERC721 amount other than 1, on either side", async () => {
          const two = { ...nft(), amount: 2n } as CreateInputItem
          await rejectsWithCode(
            create(listing({ offer: [two] })),
            "INVALID_AMOUNT",
          )
          await rejectsWithCode(
            create(
              listing({
                offer: [{ token: fixture.testErc20.address, amount: 100n }],
                consideration: [two],
              }),
            ),
            "INVALID_AMOUNT",
          )
        })
      })
    }

    it("treats an undefined ERC721 amount as 1", async () => {
      const { seaport, publicClient, testErc721 } = fixture
      const order = await (
        await seaport.createOrder(
          listing({
            offer: [{ ...nft(), amount: undefined } as CreateInputItem],
          }),
        )
      ).executeAllActions()
      expect(order.parameters.offer[0].startAmount).to.eq(1n)

      const { executeAllActions } = await seaport.fulfillOrder({
        order,
        account: fulfiller,
      })
      await publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })
      expect(await testErc721.read.ownerOf([1n])).to.eq(fulfiller)
    })

    describe("createBulkOrders with exactApproval and one ERC721 token in two conduits", () => {
      const conduitKey = () =>
        `${offerer.toLowerCase() as Hex}${"00".repeat(11)}01` as Hex
      let seaport: Seaport
      let conduit: Address

      beforeEach(async () => {
        const { seaportContract, domainRegistry, publicClient, walletClient } =
          fixture
        const [, , controllerAddress] = await seaportContract.read.information()
        const controller = getContract({
          address: controllerAddress,
          abi: conduitControllerAbi,
          client: { public: publicClient, wallet: walletClient },
        })
        await publicClient.waitForTransactionReceipt({
          hash: await controller.write.createConduit([conduitKey(), offerer], {
            account: offerer,
          }),
        })
        ;[conduit] = await controller.read.getConduit([conduitKey()])
        seaport = new Seaport({
          publicClient,
          walletClient,
          seaportAddress: seaportContract.address,
          domainRegistryAddress: domainRegistry.address,
          conduitKeyToConduit: { [conduitKey()]: conduit },
        })
      })

      const createBoth = (exactApproval = true) =>
        seaport.createBulkOrders(
          [
            listing({ conduitKey: NO_CONDUIT }),
            listing({
              conduitKey: conduitKey(),
              consideration: [{ amount: parseEther("1") }],
            }),
          ],
          { account: offerer, exactApproval },
        )

      it("refuses it when neither conduit is approved", async () => {
        await rejectsWithCode(createBoth(), "EXACT_APPROVAL_UNAVAILABLE")
      })

      it("refuses it when the new approval would replace an existing one", async () => {
        await fixture.testErc721.write.approve([conduit, 1n], {
          account: offerer,
        })
        await rejectsWithCode(createBoth(), "EXACT_APPROVAL_UNAVAILABLE")
      })

      it("allows it when the other conduit is approved for all", async () => {
        await fixture.testErc721.write.setApprovalForAll([conduit, true], {
          account: offerer,
        })
        const { actions } = await createBoth()
        expect(actions.map(({ type }) => type)).to.deep.eq([
          "approval",
          "createBulk",
        ])
      })

      it("allows it without exactApproval", async () => {
        const { actions } = await createBoth(false)
        expect(actions.map(({ type }) => type)).to.deep.eq([
          "approval",
          "approval",
          "createBulk",
        ])
      })

      it("allows different tokens in different conduits", async () => {
        await fixture.testErc721.write.mint([offerer, 2n])
        const { actions } = await seaport.createBulkOrders(
          [
            listing(),
            listing({
              conduitKey: conduitKey(),
              offer: [{ ...nft(), identifier: 2n } as CreateInputItem],
            }),
          ],
          { account: offerer, exactApproval: true },
        )
        expect(actions.map(({ type }) => type)).to.deep.eq([
          "approval",
          "approval",
          "createBulk",
        ])
      })
    })
  },
)

// #1148 refuses an ERC721 item with a specific identifier whose amount is not
// 1. A criteria item resolves to one token per fill instead, so an amount N
// above 1 can only be filled one NFT per fill: the order has to allow partial
// fills and split, fees included, into exactly N units.
describeWithFixture(
  "As a user I want an ERC721 criteria order for several NFTs refused unless each fill can move one NFT",
  fixture => {
    let offerer: Address
    let zone: Address
    let fulfiller: Address

    beforeEach(async () => {
      ;[offerer, zone, fulfiller] = fixture.accounts
      await fixture.testErc20.write.mint([offerer, parseEther("100")])
    })

    const fee = () => [{ recipient: zone, basisPoints: 250 }]

    const collectionOffer = ({
      price,
      amount,
      endAmount,
      allowPartialFills = true,
      withFee = true,
    }: {
      price: string
      amount: bigint
      endAmount?: bigint
      allowPartialFills?: boolean
      withFee?: boolean
    }): CreateOrderInput => ({
      startTime: 0n,
      allowPartialFills: allowPartialFills || undefined,
      offer: [{ amount: parseEther(price), token: fixture.testErc20.address }],
      consideration: [
        {
          itemType: ItemType.ERC721,
          token: fixture.testErc721.address,
          identifiers: [],
          amount,
          endAmount,
          recipient: offerer,
        },
      ],
      fees: withFee ? fee() : undefined,
    })

    // The shape opensea-sdk's createCollectionOffer passes in: the API's
    // criteria item with the criteria as its identifier, and the fee as an
    // explicit consideration item rather than `fees`.
    const sdkCollectionOffer = ({
      price,
      quantity,
      feeAmount,
    }: {
      price: bigint
      quantity: bigint
      feeAmount: bigint
    }): CreateOrderInput => ({
      startTime: 0n,
      zone,
      restrictedByZone: true,
      allowPartialFills: true,
      offer: [{ amount: price, token: fixture.testErc20.address }],
      consideration: [
        {
          itemType: ItemType.ERC721_WITH_CRITERIA,
          token: fixture.testErc721.address,
          identifier: 0n,
          amount: quantity,
        } as unknown as ConsiderationInputItem,
        {
          token: fixture.testErc20.address,
          amount: feeAmount,
          recipient: zone,
        },
      ],
    })

    const rejectsWithInvalidAmount = async (
      promise: Promise<unknown>,
      ...messageParts: string[]
    ) => {
      const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
      )
      expect(error, "expected a SeaportError INVALID_AMOUNT").to.be.instanceOf(
        SeaportError,
      )
      expect((error as SeaportError).code).to.eq("INVALID_AMOUNT")
      for (const part of messageParts) {
        expect((error as SeaportError).message).to.include(part)
      }
    }

    // Each path signs the order and returns it. createBulkOrders signs the
    // batch with a valid single-NFT offer, so a refusal refuses the batch.
    const paths: Record<
      string,
      (input: CreateOrderInput) => Promise<OrderWithCounter>
    > = {
      createOrder: async input =>
        (await fixture.seaport.createOrder(input)).executeAllActions(),
      createBulkOrders: async input => {
        const orders = await (
          await fixture.seaport.createBulkOrders([
            collectionOffer({ price: "1", amount: 1n }),
            input,
          ])
        ).executeAllActions()
        return orders[1]
      },
    }

    for (const [name, create] of Object.entries(paths)) {
      describe(name, () => {
        describe("refuses", () => {
          it("a collection offer of 3 for 10 ERC20 with a 2.5% fee, before any approval", async () => {
            const { testErc20, seaportContract } = fixture

            // 3 divides none of 10, 9.75 and 0.25 ERC20, so the order splits
            // into one unit, and its only fill moves all 3 NFTs at once.
            await rejectsWithInvalidAmount(
              create(collectionOffer({ price: "10", amount: 3n })),
              "criteria item of amount 3 ",
              "exactly 3 units",
              "splits into 1 unit(s)",
            )
            expect(
              await testErc20.read.allowance([
                offerer,
                seaportContract.address,
              ]),
            ).to.eq(0n)
          })

          it("a FULL collection offer of 2 for 10 ERC20 with a 2.5% fee, though it splits into 2 units", async () => {
            await rejectsWithInvalidAmount(
              create(
                collectionOffer({
                  price: "10",
                  amount: 2n,
                  allowPartialFills: false,
                }),
              ),
              "criteria item of amount 2 ",
              "does not allow partial fills and splits into 2 unit(s)",
            )
          })

          it("two criteria items asking for 2 and 3 NFTs", async () => {
            // A fill of 1/2 would move one NFT of the first item and 1.5 of
            // the second.
            await rejectsWithInvalidAmount(
              create({
                startTime: 0n,
                allowPartialFills: true,
                offer: [
                  {
                    amount: parseEther("12"),
                    token: fixture.testErc20.address,
                  },
                ],
                consideration: [2n, 3n].map(amount => ({
                  itemType: ItemType.ERC721,
                  token: fixture.testErc721.address,
                  identifiers: [],
                  amount,
                  recipient: offerer,
                })),
              }),
              "criteria item of amount 2 ",
              "splits into 1 unit(s)",
            )
          })

          it("an opensea-sdk collection offer whose totals do not divide by its quantity", async () => {
            await rejectsWithInvalidAmount(
              create(
                sdkCollectionOffer({
                  price: parseEther("10"),
                  quantity: 3n,
                  feeAmount: parseEther("0.25"),
                }),
              ),
              "criteria item of amount 3 ",
              "splits into 1 unit(s)",
            )
          })
        })

        describe("still creates", () => {
          it("a collection offer of 3 for 9 ERC20 with a 2.5% fee, and one unit moves one NFT", async () => {
            const { seaport, testErc20, testErc721, publicClient } = fixture
            await testErc721.write.mint([fulfiller, 1n])
            await testErc721.write.mint([fulfiller, 2n])

            const order = await create(
              collectionOffer({ price: "9", amount: 3n }),
            )
            expect(getMaximumSizeForOrder(order)).to.eq(3n)

            const { executeAllActions } = await seaport.fulfillOrder({
              order,
              unitsToFill: 1n,
              considerationCriteria: [{ identifier: 1n, proof: [] }],
              account: fulfiller,
            })
            await publicClient.waitForTransactionReceipt({
              hash: await executeAllActions(),
            })

            expect(await testErc721.read.ownerOf([1n])).to.eq(offerer)
            expect(await testErc721.read.ownerOf([2n])).to.eq(fulfiller)
            // One unit is 1/3 of the order: 3 ERC20, of which 0.075 is the fee.
            expect(await testErc20.read.balanceOf([offerer])).to.eq(
              parseEther("97"),
            )
            expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
              parseEther("2.925"),
            )
            expect(await testErc20.read.balanceOf([zone])).to.eq(
              parseEther("0.075"),
            )
          })

          it("a collection offer of 2 for 10 ERC20 without a fee", async () => {
            const order = await create(
              collectionOffer({ price: "10", amount: 2n, withFee: false }),
            )
            expect(getMaximumSizeForOrder(order)).to.eq(2n)
          })

          it("an opensea-sdk collection offer whose totals divide by its quantity", async () => {
            const order = await create(
              sdkCollectionOffer({
                price: parseEther("9"),
                quantity: 3n,
                feeAmount: parseEther("0.225"),
              }),
            )
            expect(order.parameters.orderType).to.eq(
              OrderType.PARTIAL_RESTRICTED,
            )
            expect(order.parameters.consideration[0].itemType).to.eq(
              ItemType.ERC721_WITH_CRITERIA,
            )
            expect(getMaximumSizeForOrder(order)).to.eq(3n)
          })

          it("an offer of 2 NFTs by criteria for 2 ERC20", async () => {
            const { testErc20, testErc721 } = fixture
            await testErc721.write.mint([offerer, 1n])
            await testErc721.write.mint([offerer, 2n])

            const order = await create({
              startTime: 0n,
              allowPartialFills: true,
              offer: [
                {
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  identifiers: [1n, 2n],
                  amount: 2n,
                },
              ],
              consideration: [
                {
                  amount: parseEther("2"),
                  token: testErc20.address,
                  recipient: offerer,
                },
              ],
            })
            expect(order.parameters.offer[0].itemType).to.eq(
              ItemType.ERC721_WITH_CRITERIA,
            )
            expect(getMaximumSizeForOrder(order)).to.eq(2n)
          })

          it("a single-NFT collection offer", async () => {
            const order = await create(
              collectionOffer({
                price: "10",
                amount: 1n,
                allowPartialFills: false,
              }),
            )
            expect(order.parameters.orderType).to.eq(OrderType.FULL_OPEN)
          })

          it("an ERC1155 listing of 3 for 10 ERC20 with partial fills and a fee", async () => {
            const { testErc1155, testErc20 } = fixture
            await testErc1155.write.mint([offerer, 5n, 3n])

            const order = await create({
              startTime: 0n,
              allowPartialFills: true,
              offer: [
                {
                  itemType: ItemType.ERC1155,
                  token: testErc1155.address,
                  identifier: 5n,
                  amount: 3n,
                },
              ],
              consideration: [
                {
                  amount: parseEther("10"),
                  token: testErc20.address,
                  recipient: offerer,
                },
              ],
              fees: fee(),
            })
            expect(getMaximumSizeForOrder(order)).to.eq(1n)
          })

          it("an ERC1155 collection offer of 3 for 10 ERC20", async () => {
            const { testErc1155, testErc20 } = fixture

            const order = await create({
              startTime: 0n,
              allowPartialFills: true,
              offer: [{ amount: parseEther("10"), token: testErc20.address }],
              consideration: [
                {
                  itemType: ItemType.ERC1155,
                  token: testErc1155.address,
                  identifiers: [],
                  amount: 3n,
                  recipient: offerer,
                },
              ],
              fees: fee(),
            })
            expect(getMaximumSizeForOrder(order)).to.eq(1n)
          })

          it("a criteria item whose amount goes from 1 to 2, which is not checked", async () => {
            const order = await create(
              collectionOffer({ price: "10", amount: 1n, endAmount: 2n }),
            )
            const [nft] = order.parameters.consideration
            expect([nft.startAmount, nft.endAmount]).to.deep.eq([1n, 2n])
          })
        })
      })
    }
  },
)
