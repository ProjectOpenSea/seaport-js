import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import type { OrderWithCounter } from "../src/types"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user filling several orders at once I want what one order pays me to fund another",
  fixture => {
    let bidder: Address
    let seller: Address
    let fulfiller: Address
    let recipient: Address

    beforeEach(async () => {
      const { accounts } = fixture
      ;[bidder, seller, fulfiller, recipient] = accounts
    })

    // A bid of `amount` for one ERC721, from the bidder.
    const bidFor = async (nftId: bigint, amount: string) => {
      const { seaport, testErc20, testErc721 } = fixture
      await testErc20.write.mint([bidder, parseEther(amount)])
      return (
        await seaport.createOrder(
          {
            startTime: 0n,
            offer: [{ token: testErc20.address, amount: parseEther(amount) }],
            consideration: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId,
              },
            ],
          },
          { account: bidder },
        )
      ).executeAllActions()
    }

    // A listing of one ERC721 from the seller, priced in the test ERC20, or in
    // the native token when `token` is left out.
    const listingOf = async (
      nftId: bigint,
      amount: string,
      token?: Address,
      exactApproval = false,
    ) => {
      const { seaport, testErc721 } = fixture
      await testErc721.write.mint([seller, nftId])
      return (
        await seaport.createOrder(
          {
            startTime: 0n,
            offer: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifier: nftId,
              },
            ],
            consideration: [{ token, amount: parseEther(amount) }],
          },
          { account: seller, exactApproval },
        )
      ).executeAllActions()
    }

    const fulfill = async (orders: OrderWithCounter[]) => {
      const { seaport, publicClient } = fixture
      const { executeAllActions } = await seaport.fulfillOrders({
        fulfillOrderDetails: orders.map(order => ({ order })),
        account: fulfiller,
      })
      const receipt = await publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })
      expect(receipt.status).to.eq("success")
    }

    it("pays for an ERC20 listing out of a bid accepted in the same batch", async () => {
      const { testErc20, testErc721 } = fixture
      await testErc721.write.mint([fulfiller, 401n])
      const bid = await bidFor(401n, "10")
      const listing = await listingOf(402n, "8", testErc20.address)

      // The fulfiller holds no ERC20: the 8 the listing costs comes out of the
      // 10 the bid pays, which Seaport transfers first. The listing is passed
      // first to show the order of the entries does not matter.
      expect(await testErc20.read.balanceOf([fulfiller])).to.eq(0n)
      await fulfill([listing, bid])

      expect(await testErc721.read.ownerOf([401n])).to.eq(bidder)
      expect(await testErc721.read.ownerOf([402n])).to.eq(fulfiller)
      expect(await testErc20.read.balanceOf([seller])).to.eq(parseEther("8"))
      expect(await testErc20.read.balanceOf([fulfiller])).to.eq(parseEther("2"))
    })

    it("sells an NFT bought from a listing into a bid in the same batch", async () => {
      const { publicClient, testErc20, testErc721 } = fixture
      const listing = await listingOf(403n, "1")
      const bid = await bidFor(403n, "2")
      const sellerBalance = await publicClient.getBalance({ address: seller })

      // The fulfiller does not hold the NFT the bid asks for until the listing
      // transfers it to them, in the same transaction.
      expect(await testErc721.read.ownerOf([403n])).to.eq(seller)
      await fulfill([bid, listing])

      expect(await testErc721.read.ownerOf([403n])).to.eq(bidder)
      expect(await testErc20.read.balanceOf([fulfiller])).to.eq(parseEther("2"))
      expect(await publicClient.getBalance({ address: seller })).to.eq(
        sellerBalance + parseEther("1"),
      )
    })

    it("asks for the fulfiller's approval of an NFT its seller approved by id", async () => {
      const { seaport, testErc20, testErc721 } = fixture
      const nftId = 409n
      const listing = await listingOf(nftId, "1", undefined, true)
      const bid = await bidFor(nftId, "2")

      // The seller approved Seaport for this token alone. That approval is the
      // seller's and is cleared when the listing transfers the token, so the
      // fulfiller still has to approve Seaport to move it on to the bidder.
      expect(await testErc721.read.getApproved([nftId])).to.eq(
        seaport.seaportAddress,
      )
      await fulfill([listing, bid])

      expect(await testErc721.read.ownerOf([nftId])).to.eq(bidder)
      expect(await testErc20.read.balanceOf([fulfiller])).to.eq(parseEther("2"))
    })

    it("asks for that approval when the bid is a collection offer", async () => {
      const { seaport, publicClient, testErc20, testErc721 } = fixture
      const nftId = 410n
      const listing = await listingOf(nftId, "1", undefined, true)
      await testErc20.write.mint([bidder, parseEther("2")])
      const collectionOffer = await (
        await seaport.createOrder(
          {
            startTime: 0n,
            offer: [{ token: testErc20.address, amount: parseEther("2") }],
            consideration: [
              {
                itemType: ItemType.ERC721,
                token: testErc721.address,
                identifiers: [],
              },
            ],
          },
          { account: bidder },
        )
      ).executeAllActions()

      const { executeAllActions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [
          { order: listing },
          {
            order: collectionOffer,
            considerationCriteria: [{ identifier: nftId, proof: [] }],
          },
        ],
        account: fulfiller,
      })
      const receipt = await publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })
      expect(receipt.status).to.eq("success")
      expect(await testErc721.read.ownerOf([nftId])).to.eq(bidder)
    })

    it("asks for no approval of an NFT the fulfiller holds and approved by id", async () => {
      const { seaport, testErc721 } = fixture
      const nftId = 411n
      await testErc721.write.mint([fulfiller, nftId])
      await testErc721.write.approve([seaport.seaportAddress, nftId], {
        account: fulfiller,
      })
      const bid = await bidFor(nftId, "2")

      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order: bid }],
        account: fulfiller,
      })
      expect(actions.map(({ type }) => type)).to.deep.eq(["exchange"])

      await fulfill([bid])
      expect(await testErc721.read.ownerOf([nftId])).to.eq(bidder)
    })

    it("asks for no approval when the fulfiller already approved the collection", async () => {
      const { seaport, testErc721 } = fixture
      const nftId = 412n
      const listing = await listingOf(nftId, "1", undefined, true)
      const bid = await bidFor(nftId, "2")
      await testErc721.write.setApprovalForAll([seaport.seaportAddress, true], {
        account: fulfiller,
      })

      // Unlike an approval by id, this one is the fulfiller's own and covers
      // the token as soon as the listing transfers it to them.
      const { actions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [{ order: listing }, { order: bid }],
        account: fulfiller,
      })
      expect(actions.map(({ type }) => type)).to.deep.eq(["exchange"])

      await fulfill([listing, bid])
      expect(await testErc721.read.ownerOf([nftId])).to.eq(bidder)
    })

    it("still rejects a batch whose proceeds fall short of what it costs", async () => {
      const { seaport, testErc20, testErc721 } = fixture
      await testErc721.write.mint([fulfiller, 404n])
      await testErc20.write.mint([fulfiller, parseEther("1")])
      const bid = await bidFor(404n, "10")
      const listing = await listingOf(405n, "12", testErc20.address)

      // 1 held and 10 from the bid is 11, short of the 12 the listing costs.
      await expect(
        seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: bid }, { order: listing }],
          account: fulfiller,
        }),
      ).to.be.rejectedWith("The fulfiller does not have the balances needed")
    })

    it("does not credit proceeds forwarded to another recipient", async () => {
      const { seaport, testErc20, testErc721 } = fixture
      await testErc721.write.mint([fulfiller, 406n])
      const bid = await bidFor(406n, "10")
      const listing = await listingOf(407n, "8", testErc20.address)

      // The bid's 10 goes to `recipient`, so the fulfiller has nothing to pay
      // the listing with.
      await expect(
        seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: bid }, { order: listing }],
          account: fulfiller,
          recipient,
        }),
      ).to.be.rejectedWith("The fulfiller does not have the balances needed")
    })

    it("still credits an entry Seaport skips with its own offer", async () => {
      const { seaport, publicClient, testErc20, testErc1155 } = fixture
      const nftId = 408n
      await testErc20.write.mint([bidder, parseEther("100")])
      await testErc1155.write.mint([fulfiller, nftId, 99n])

      // A bid of 100 for 100 units, with a 2.5% fee the fulfiller pays out of
      // it, so the order splits into 100 units of 1 offered and 0.025 owed.
      const bid = await (
        await seaport.createOrder(
          {
            startTime: 0n,
            allowPartialFills: true,
            offer: [{ token: testErc20.address, amount: parseEther("100") }],
            consideration: [
              {
                itemType: ItemType.ERC1155,
                token: testErc1155.address,
                identifier: nftId,
                amount: 100n,
              },
            ],
            fees: [{ recipient, basisPoints: 250 }],
          },
          { account: bidder },
        )
      ).executeAllActions()

      // Seaport fills 2 units, then skips the 99 since 2 + 99 is more than
      // the order holds. The skipped entry's fee of 2.475 is more than the 2
      // the filled entry pays, so it is only covered by its own offer of 99.
      const { executeAllActions } = await seaport.fulfillOrders({
        fulfillOrderDetails: [
          { order: bid, unitsToFill: 2n },
          { order: bid, unitsToFill: 99n },
        ],
        account: fulfiller,
      })
      const receipt = await publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })
      expect(receipt.status).to.eq("success")

      expect(await testErc1155.read.balanceOf([bidder, nftId])).to.eq(2n)
      expect(await testErc20.read.balanceOf([fulfiller])).to.eq(
        parseEther("1.95"),
      )
    })
  },
)
