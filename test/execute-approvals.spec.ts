import { expect } from "chai"
import { decodeFunctionData, getAddress, parseEther } from "viem"
import { seaportAbi } from "../src/abi"
import { ItemType, MAX_INT } from "../src/constants"
import type {
  ApprovalAction,
  CreateBulkOrdersAction,
  CreateOrderAction,
} from "../src/types"
import { generateRandomSalt } from "../src/utils/order"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to approve an order onchain instead of signing it",
  fixture => {
    it("exposes the built order components without requesting a signature", async () => {
      const { seaport, testErc721 } = fixture

      const [offerer, zone] = fixture.accounts
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])
      const salt = generateRandomSalt()

      const useCase = await seaport.createOrder({
        startTime: 0n,
        endTime: MAX_INT,
        salt,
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
        fees: [{ recipient: zone, basisPoints: 250 }],
      })

      const createOrderAction = useCase.actions[
        useCase.actions.length - 1
      ] as CreateOrderAction

      // The exposed components must be the same order signOrder would sign.
      const signed = await createOrderAction.createOrder()
      expect(createOrderAction.orderComponents).to.deep.equal(signed.parameters)
    })

    it("runs approvals without performing the final action", async () => {
      const { seaportContract, seaport, testErc721 } = fixture

      const [offerer] = fixture.accounts
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])

      const useCase = await seaport.createOrder({
        startTime: 0n,
        endTime: MAX_INT,
        salt: generateRandomSalt(),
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
      })

      const approvalAction = useCase.actions[0] as ApprovalAction
      expect(approvalAction.type).to.equal("approval")
      expect(
        await testErc721.read.isApprovedForAll([
          offerer,
          seaportContract.address,
        ]),
      ).to.be.false

      await useCase.executeApprovals()

      expect(
        await testErc721.read.isApprovedForAll([
          offerer,
          seaportContract.address,
        ]),
      ).to.be.true
    })

    it("rejects exactApproval for an unapproved criteria-based ERC721", async () => {
      const { seaport, testErc721 } = fixture

      const [offerer] = fixture.accounts
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])

      await expect(
        seaport.createOrder(
          {
            startTime: 0n,
            endTime: MAX_INT,
            salt: generateRandomSalt(),
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifiers: [nftId],
              },
            ],
            consideration: [
              {
                amount: parseEther("10"),
                recipient: offerer,
              },
            ],
          },
          { account: offerer, exactApproval: true },
        ),
      ).to.be.rejectedWith(
        "Exact approval is not available for a criteria-based ERC721 order",
      )
    })

    it("allows exactApproval for a criteria-based ERC721 already approved for all", async () => {
      const { seaportContract, seaport, testErc721 } = fixture

      const [offerer] = fixture.accounts
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])
      await testErc721.write.setApprovalForAll([seaportContract.address, true])

      const useCase = await seaport.createOrder(
        {
          startTime: 0n,
          endTime: MAX_INT,
          salt: generateRandomSalt(),
          offer: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              identifiers: [nftId],
            },
          ],
          consideration: [
            {
              amount: parseEther("10"),
              recipient: offerer,
            },
          ],
        },
        { account: offerer, exactApproval: true },
      )

      expect(useCase.actions).to.have.lengthOf(1)
      expect(useCase.actions[0].type).to.equal("create")
    })

    it("rejects exactApproval for a criteria-based ERC721 in a bulk order", async () => {
      const { seaport, testErc721 } = fixture

      const [offerer] = fixture.accounts
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])

      await expect(
        seaport.createBulkOrders(
          [
            {
              startTime: 0n,
              endTime: MAX_INT,
              salt: generateRandomSalt(),
              offer: [
                {
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  identifiers: [nftId],
                },
              ],
              consideration: [
                {
                  amount: parseEther("10"),
                  recipient: offerer,
                },
              ],
            },
          ],
          { account: offerer, exactApproval: true },
        ),
      ).to.be.rejectedWith(
        "Exact approval is not available for a criteria-based ERC721 order",
      )
    })

    it("validates the order onchain from the exposed components", async () => {
      const { seaport, publicClient, testErc721 } = fixture

      const [offerer] = fixture.accounts
      const nftId = 1n
      await testErc721.write.mint([offerer, nftId])

      const useCase = await seaport.createOrder({
        startTime: 0n,
        endTime: MAX_INT,
        salt: generateRandomSalt(),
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
      })

      await useCase.executeApprovals()

      const { orderComponents } = useCase.actions[
        useCase.actions.length - 1
      ] as CreateOrderAction

      const orderHash = seaport.getOrderHash(orderComponents)
      expect((await seaport.getOrderStatus(orderHash)).isValidated).to.be.false

      // An empty signature is what makes this worth having: Seaport takes the
      // offerer sending the transaction as proof they approved the order.
      const hash = await seaport
        .validate([{ parameters: orderComponents, signature: "0x" }], {
          account: offerer,
        })
        .transact()
      await publicClient.waitForTransactionReceipt({ hash })

      expect((await seaport.getOrderStatus(orderHash)).isValidated).to.be.true
    })

    it("exposes components for every order in a bulk use case, in input order", async () => {
      const { seaport, testErc721 } = fixture

      const [offerer] = fixture.accounts
      await testErc721.write.mint([offerer, 1n])
      await testErc721.write.mint([offerer, 2n])

      const inputs = [1n, 2n].map(identifier => ({
        startTime: 0n,
        endTime: MAX_INT,
        salt: generateRandomSalt(),
        offer: [
          {
            itemType: ItemType.ERC721 as const,
            token: testErc721.address,
            identifier,
          },
        ],
        consideration: [
          {
            amount: parseEther("10"),
            recipient: offerer,
          },
        ],
      }))

      const useCase = await seaport.createBulkOrders(inputs)
      const bulkAction = useCase.actions[
        useCase.actions.length - 1
      ] as CreateBulkOrdersAction

      expect(bulkAction.orderComponents).to.have.lengthOf(2)
      expect(
        bulkAction.orderComponents.map(
          components => components.offer[0].identifierOrCriteria,
        ),
      ).to.deep.equal([1n, 2n])

      const signed = await bulkAction.createBulkOrders()
      expect(bulkAction.orderComponents).to.deep.equal(
        signed.map(order => order.parameters),
      )
    })

    describe("an ERC721 approved one token at a time by exactApproval", () => {
      const nftId = 1n

      // Lists nftId with exactApproval, which approves Seaport for that one
      // token only, and leaves the collection unapproved.
      const createExactApprovalListing = async () => {
        const { seaport, seaportContract, testErc721 } = fixture
        const [offerer] = fixture.accounts
        await testErc721.write.mint([offerer, nftId])

        const useCase = await seaport.createOrder(
          {
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("1"),
                recipient: offerer,
              },
            ],
          },
          { account: offerer, exactApproval: true },
        )
        const order = await useCase.executeAllActions()

        const seaportAddress = getAddress(seaportContract.address)
        expect(await testErc721.read.getApproved([nftId])).to.equal(
          seaportAddress,
        )
        expect(
          await testErc721.read.isApprovedForAll([offerer, seaportAddress]),
        ).to.be.false

        return order
      }

      it("fulfills the listing through fulfillOrder on the basic route", async () => {
        const { seaport, publicClient, testErc721 } = fixture
        const [, fulfiller] = fixture.accounts
        const order = await createExactApprovalListing()

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
        })
        expect(actions).to.have.lengthOf(1)
        const tx = await actions[0].transactionMethods.buildTransaction()
        expect(
          decodeFunctionData({ abi: seaportAbi, data: tx.data }).functionName,
        ).to.equal("fulfillBasicOrder")
        await publicClient.waitForTransactionReceipt({
          hash: await actions[0].transactionMethods.transact(),
        })

        expect(await testErc721.read.ownerOf([nftId])).to.equal(fulfiller)
      })

      it("fulfills the listing through fulfillOrder on the standard route", async () => {
        const { seaport, publicClient, testErc721 } = fixture
        const [, fulfiller, recipient] = fixture.accounts
        const order = await createExactApprovalListing()

        const { actions } = await seaport.fulfillOrder({
          order,
          account: fulfiller,
          recipientAddress: recipient,
        })
        expect(actions).to.have.lengthOf(1)
        const tx = await actions[0].transactionMethods.buildTransaction()
        expect(
          decodeFunctionData({ abi: seaportAbi, data: tx.data }).functionName,
        ).to.equal("fulfillAdvancedOrder")
        await publicClient.waitForTransactionReceipt({
          hash: await actions[0].transactionMethods.transact(),
        })

        expect(await testErc721.read.ownerOf([nftId])).to.equal(recipient)
      })

      it("fulfills the listing through fulfillOrders", async () => {
        const { seaport, testErc721 } = fixture
        const [, fulfiller] = fixture.accounts
        const order = await createExactApprovalListing()

        const { executeAllActions } = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order }],
          account: fulfiller,
        })
        await executeAllActions()

        expect(await testErc721.read.ownerOf([nftId])).to.equal(fulfiller)
      })

      it("does not ask to approve the token again for a second listing", async () => {
        const { seaport, testErc721 } = fixture
        const [offerer] = fixture.accounts
        await createExactApprovalListing()

        const useCase = await seaport.createOrder(
          {
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("2"),
                recipient: offerer,
              },
            ],
          },
          { account: offerer, exactApproval: true },
        )

        expect(useCase.actions.map(({ type }) => type)).to.deep.equal([
          "create",
        ])
      })

      it("does not ask the fulfiller to approve a criteria token it already approved", async () => {
        const { seaport, seaportContract, testErc721, testErc20 } = fixture
        const [offerer, fulfiller] = fixture.accounts
        await testErc721.write.mint([fulfiller, nftId])
        await testErc20.write.mint([offerer, parseEther("1")])
        await testErc721.write.approve([seaportContract.address, nftId], {
          account: fulfiller,
        })

        // A collection offer: any token of the collection.
        const order = await (
          await seaport.createOrder(
            {
              offer: [
                {
                  amount: parseEther("1"),
                  token: testErc20.address,
                },
              ],
              consideration: [
                {
                  itemType: ItemType.ERC721,
                  token: testErc721.address,
                  identifiers: [],
                  recipient: offerer,
                },
              ],
            },
            { account: offerer },
          )
        ).executeAllActions()

        const { actions, executeAllActions } = await seaport.fulfillOrder({
          order,
          considerationCriteria: [{ identifier: nftId, proof: [] }],
          account: fulfiller,
          exactApproval: true,
        })
        expect(actions.map(({ type }) => type)).to.deep.equal(["exchange"])

        await executeAllActions()
        expect(await testErc721.read.ownerOf([nftId])).to.equal(offerer)
      })

      it("still asks for an approval when the token is approved for another operator", async () => {
        const { seaport, testErc721 } = fixture
        const [offerer, otherOperator] = fixture.accounts
        await testErc721.write.mint([offerer, nftId])
        await testErc721.write.approve([otherOperator, nftId])

        const useCase = await seaport.createOrder(
          {
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId,
              },
            ],
            consideration: [
              {
                amount: parseEther("1"),
                recipient: offerer,
              },
            ],
          },
          { account: offerer, exactApproval: true },
        )

        expect(useCase.actions.map(({ type }) => type)).to.deep.equal([
          "approval",
          "create",
        ])
      })
    })
  },
)
