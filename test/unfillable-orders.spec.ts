import { expect } from "chai"
import { type Address, getContract, type Hex, parseEther } from "viem"
import { conduitControllerAbi } from "../src/abi"
import { ItemType, NO_CONDUIT } from "../src/constants"
import { SeaportError, type SeaportErrorCode } from "../src/errors"
import { Seaport } from "../src/seaport"
import type { CreateInputItem, CreateOrderInput } from "../src/types"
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
          const endTime = 4_102_444_800n
          await create(
            listing({
              endTime,
              consideration: [{ amount: 0n, endAmount: 100n }],
            }),
          )
          await create(
            listing({
              endTime,
              consideration: [{ amount: 100n, endAmount: 0n }],
            }),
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
