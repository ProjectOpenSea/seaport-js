import { expect } from "chai"
import { type Address, getContract, type Hex, parseEther } from "viem"
import { conduitControllerAbi } from "../src/abi"
import { ItemType } from "../src/constants"
import { Seaport } from "../src/seaport"
import type {
  ApprovalAction,
  CreateOrderInput,
  OrderWithCounter,
} from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want a conduit key to resolve whatever hex case it arrives in",
  fixture => {
    let offerer: Address
    let fulfiller: Address
    let seaport: Seaport
    let conduitKey: Hex
    let conduit: Address

    const nftId = 1n
    const price = parseEther("1")

    const upperCased = (key: Hex): Hex => `0x${key.slice(2).toUpperCase()}`

    beforeEach(async () => {
      const {
        accounts,
        publicClient,
        walletClient,
        seaportContract,
        testErc721,
      } = fixture
      ;[offerer, , fulfiller] = accounts

      // The conduit key has to start with its creator's twenty bytes.
      conduitKey = `0x${offerer.slice(2).toLowerCase()}${"00".repeat(11)}01`

      const [, , controllerAddress] = await seaportContract.read.information()
      const controller = getContract({
        address: controllerAddress,
        abi: conduitControllerAbi,
        client: { public: publicClient, wallet: walletClient },
      })

      await publicClient.waitForTransactionReceipt({
        hash: await controller.write.createConduit([conduitKey, offerer], {
          account: offerer,
        }),
      })
      ;[conduit] = await controller.read.getConduit([conduitKey])
      await publicClient.waitForTransactionReceipt({
        hash: await controller.write.updateChannel(
          [conduit, seaportContract.address, true],
          { account: offerer },
        ),
      })

      seaport = new Seaport({
        publicClient,
        walletClient,
        seaportAddress: seaportContract.address,
        conduitKeyToConduit: { [conduitKey]: conduit },
      })

      await testErc721.write.mint([offerer, nftId])
    })

    const listingWithConduit = (key: Hex): CreateOrderInput => ({
      startTime: 0n,
      conduitKey: key,
      offer: [
        {
          itemType: ItemType.ERC721,
          token: fixture.testErc721.address,
          identifier: nftId,
        },
      ],
      consideration: [{ amount: price, recipient: offerer }],
    })

    const createListing = async (key: Hex): Promise<OrderWithCounter> =>
      (
        await seaport.createOrder(listingWithConduit(key), { account: offerer })
      ).executeAllActions()

    it("approves the conduit when creating with an upper-cased key", async () => {
      const { actions } = await seaport.createOrder(
        listingWithConduit(upperCased(conduitKey)),
        { account: offerer },
      )

      const approval = actions[0] as ApprovalAction
      expect(approval.type).to.eq("approval")
      expect(approval.operator).to.eq(conduit)
    })

    it("fulfills an order carrying an upper-cased key", async () => {
      const { publicClient, testErc721 } = fixture

      const order = await createListing(conduitKey)
      const reCased = {
        ...order,
        parameters: {
          ...order.parameters,
          conduitKey: upperCased(order.parameters.conduitKey),
        },
      }

      const { actions } = await seaport.fulfillOrder({
        order: reCased,
        account: fulfiller,
      })

      await publicClient.waitForTransactionReceipt({
        hash: await actions[actions.length - 1].transactionMethods.transact(),
      })

      expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
    })

    it("sources the fulfiller's approvals from an upper-cased key", async () => {
      const { publicClient, testErc20, testErc721 } = fixture

      // Price the listing in ERC20 so the fulfiller needs an approval of its
      // own, which is what the fulfiller side conduit key decides.
      await testErc20.write.mint([fulfiller, price])

      const order = await (
        await seaport.createOrder(
          {
            ...listingWithConduit(conduitKey),
            consideration: [
              {
                amount: price,
                token: testErc20.address,
                recipient: offerer,
              },
            ],
          },
          { account: offerer },
        )
      ).executeAllActions()

      const { actions } = await seaport.fulfillOrder({
        order,
        account: fulfiller,
        conduitKey: upperCased(conduitKey),
      })

      const approval = actions[0] as ApprovalAction
      expect(approval.type).to.eq("approval")
      expect(approval.operator).to.eq(conduit)

      for (const action of actions) {
        await publicClient.waitForTransactionReceipt({
          hash: await action.transactionMethods.transact(),
        })
      }

      expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
    })

    it("still resolves a key that matches the configured case", async () => {
      const { publicClient, testErc721 } = fixture

      const order = await createListing(conduitKey)
      const { actions } = await seaport.fulfillOrder({
        order,
        account: fulfiller,
      })

      await publicClient.waitForTransactionReceipt({
        hash: await actions[actions.length - 1].transactionMethods.transact(),
      })

      expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
    })

    describe("a conduit key the instance was not configured with", () => {
      // Orders from other marketplaces carry their own conduit keys. Without a
      // mapping the operator was undefined, and the transaction failed with an
      // error that named neither the key nor the setting to change.
      const unconfigured = () =>
        new Seaport({
          publicClient: fixture.publicClient,
          walletClient: fixture.walletClient,
          seaportAddress: fixture.seaportContract.address,
        })

      const unknownKeyError = () =>
        `Unknown conduit key ${conduitKey}. Add it with its conduit address to the conduitKeyToConduit setting.`

      it("names the key when creating an order", async () => {
        await expect(
          unconfigured().createOrder(listingWithConduit(conduitKey), {
            account: offerer,
          }),
        ).to.be.rejectedWith(unknownKeyError())
      })

      it("names the key when fulfilling an order", async () => {
        const order = await createListing(conduitKey)

        await expect(
          unconfigured().fulfillOrder({
            order,
            account: fulfiller,
          }),
        ).to.be.rejectedWith(unknownKeyError())
      })

      describe("with order creation checks off", () => {
        const uncheckedUnconfigured = () =>
          new Seaport({
            publicClient: fixture.publicClient,
            walletClient: fixture.walletClient,
            seaportAddress: fixture.seaportContract.address,
            balanceAndApprovalChecksOnOrderCreation: false,
          })

        it("still creates an order that a configured instance can fill", async () => {
          const { publicClient, testErc721 } = fixture
          const { actions } = await seaport.createOrder(
            listingWithConduit(conduitKey),
            { account: offerer },
          )
          const approval = actions[0] as ApprovalAction
          await publicClient.waitForTransactionReceipt({
            hash: await approval.transactionMethods.transact(),
          })

          const order = await (
            await uncheckedUnconfigured().createOrder(
              listingWithConduit(conduitKey),
              { account: offerer },
            )
          ).executeAllActions()
          expect(order.parameters.conduitKey).to.eq(conduitKey)

          const { executeAllActions } = await seaport.fulfillOrder({
            order,
            account: fulfiller,
          })
          await publicClient.waitForTransactionReceipt({
            hash: await executeAllActions(),
          })

          expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
        })

        it("still creates bulk orders", async () => {
          const orders = await (
            await uncheckedUnconfigured().createBulkOrders(
              [listingWithConduit(conduitKey)],
              { account: offerer },
            )
          ).executeAllActions()

          expect(orders).to.have.length(1)
          expect(orders[0].parameters.conduitKey).to.eq(conduitKey)
        })
      })

      it("names the key when fulfilling a batch", async () => {
        const order = await createListing(conduitKey)

        await expect(
          unconfigured().fulfillOrders({
            fulfillOrderDetails: [{ order }],
            account: fulfiller,
          }),
        ).to.be.rejectedWith(unknownKeyError())
      })
    })
  },
)
