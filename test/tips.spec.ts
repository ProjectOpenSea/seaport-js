import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { CreateOrderInput } from "../src/types"
import { MerkleTree } from "../src/utils/merkletree"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a fulfiller I want to tip in a token the order does not carry",
  fixture => {
    let offerer: Address
    let fulfiller: Address
    let tipRecipient: Address
    let erc20Listing: CreateOrderInput
    const nftId = 1n
    const listingPrice = parseEther("10")
    const tipAmount = parseEther("1")

    beforeEach(async () => {
      const { accounts, testErc20, testErc721 } = fixture
      ;[offerer, , fulfiller, tipRecipient] = accounts

      await testErc721.write.mint([offerer, nftId])
      await testErc20.write.mint([fulfiller, listingPrice])

      erc20Listing = {
        startTime: 0n,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: testErc721.address,
            identifier: nftId,
          },
        ],
        consideration: [
          {
            amount: listingPrice,
            token: testErc20.address,
            recipient: offerer,
          },
        ],
      }
    })

    it("rejects a criteria-based tip instead of building an unresolvable order", async () => {
      const { seaport, testErc721 } = fixture

      const { executeAllActions } = await seaport.createOrder(erc20Listing, {
        account: offerer,
      })
      const order = await executeAllActions()

      // The fulfiller has to actually own the tipped NFT, or the balance fetch
      // reverts NOT_MINTED before the guard is reached.
      await testErc721.write.mint([fulfiller, 42n])
      const tree = new MerkleTree([42n, 43n])

      // A criteria tip is counted when validating that enough criterias were
      // supplied, but resolvers are generated from the order alone, so without
      // this guard the SDK hands back a transaction that Seaport reverts with
      // UnresolvedConsiderationCriteria.
      await expect(
        seaport.fulfillOrder({
          order,
          account: fulfiller,
          considerationCriteria: [
            { identifier: 42n, proof: tree.getProof(42n) },
          ],
          tips: [
            {
              itemType: ItemType.ERC721,
              token: testErc721.address,
              criteria: tree.getRoot(),
              recipient: tipRecipient,
            },
          ],
        }),
      ).to.be.rejectedWith("Criteria-based tips are not supported")
    })

    it("surfaces the approval a second ERC20 tip needs", async () => {
      const { seaport, publicClient, testErc20, testErc20USDC, testErc721 } =
        fixture

      await testErc20USDC.write.mint([fulfiller, tipAmount])

      const { executeAllActions } = await seaport.createOrder(erc20Listing, {
        account: offerer,
      })
      const order = await executeAllActions()

      const { actions } = await seaport.fulfillOrder({
        order,
        account: fulfiller,
        tips: [
          {
            amount: tipAmount,
            token: testErc20USDC.address,
            recipient: tipRecipient,
          },
        ],
      })

      // The tip is paid by the fulfiller in a token the order never mentions,
      // so it needs an approval of its own next to the listing currency's.
      // Without it the fulfillment would revert on the tip transfer.
      const approvalActions = actions.filter(
        action => action.type === "approval",
      )

      expect(approvalActions.map(action => action.token)).to.have.members([
        testErc20.address,
        testErc20USDC.address,
      ])

      for (const approvalAction of approvalActions) {
        await publicClient.waitForTransactionReceipt({
          hash: await approvalAction.transactionMethods.transact(),
        })
      }

      const fulfillAction = actions[actions.length - 1]
      const hash = await fulfillAction.transactionMethods.transact()
      await publicClient.waitForTransactionReceipt({ hash })

      expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
      expect(await testErc20USDC.read.balanceOf([tipRecipient])).to.eq(
        tipAmount,
      )
    })

    it("carries a native tip as msg.value through fulfillOrders", async () => {
      const { seaport, publicClient, testErc721 } = fixture

      const { executeAllActions } = await seaport.createOrder(erc20Listing, {
        account: offerer,
      })
      const order = await executeAllActions()

      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [
          {
            order,
            tips: [{ amount: tipAmount, recipient: tipRecipient }],
          },
        ],
        account: fulfiller,
      })

      const approvalAction = actions[0]
      expect(approvalAction.type).to.eq("approval")
      await publicClient.waitForTransactionReceipt({
        hash: await approvalAction.transactionMethods.transact(),
      })

      // The listing is priced in ERC20, so the tip is the order's only native
      // item and has to be carried as msg.value.
      const fulfillAction = actions[actions.length - 1]
      const transactionRequest =
        await fulfillAction.transactionMethods.buildTransaction()
      expect(transactionRequest.value).to.eq(tipAmount)

      const balanceBefore = await publicClient.getBalance({
        address: tipRecipient,
      })

      const hash = await fulfillAction.transactionMethods.transact()
      await publicClient.waitForTransactionReceipt({ hash })

      expect(await testErc721.read.ownerOf([nftId])).to.eq(fulfiller)
      expect(
        (await publicClient.getBalance({ address: tipRecipient })) -
          balanceBefore,
      ).to.eq(tipAmount)
    })
  },
)
