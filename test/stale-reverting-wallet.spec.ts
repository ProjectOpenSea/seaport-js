import { expect } from "chai"
import { getContract, parseEther } from "viem"
import { ItemType } from "../src/constants"
import { TestERC1271RevertingWallet } from "./utils/artifacts"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "Counter-stale order of a reverting ERC-1271 wallet",
  fixture => {
    for (const customError of [false, true]) {
      it(`is dropped from a batch when the wallet reverts with ${customError ? "a custom error" : "a reason string"}`, async () => {
        const { seaport, seaportContract, testErc20, testErc721, deploy } =
          fixture
        const { publicClient, walletClient, accounts } = fixture
        const [owner, seller, buyer] = accounts.map((a: any) => a.address ?? a)
        const market = seaportContract.address
        const price = parseEther("1")

        const wallet = getContract({
          address: await deploy(TestERC1271RevertingWallet),
          abi: TestERC1271RevertingWallet.abi,
          client: { public: publicClient, wallet: walletClient },
        })
        await wallet.write.setCustomError([customError])
        await testErc20.write.mint([wallet.address, price])
        await wallet.write.approveToken([testErc20.address, market, price])
        const nft = (identifier: bigint) => ({
          itemType: ItemType.ERC721 as const,
          token: testErc721.address,
          identifier,
        })

        // A bid from the contract wallet, later cancelled by a counter increment
        const stale = await (
          await seaport.createOrder(
            {
              startTime: 0n,
              offer: [{ token: testErc20.address, amount: price }],
              consideration: [nft(1n)],
            },
            { account: owner, offerer: wallet.address },
          )
        ).executeAllActions()
        await wallet.write.incrementCounter([market])

        // A healthy listing that must still be filled
        await testErc721.write.mint([seller, 2n])
        const listing = await (
          await seaport.createOrder(
            {
              startTime: 0n,
              offer: [nft(2n)],
              consideration: [{ amount: price }],
            },
            { account: seller },
          )
        ).executeAllActions()

        await testErc721.write.mint([buyer, 1n])
        const fill = await seaport.fulfillOrders({
          fulfillOrderDetails: [{ order: stale }, { order: listing }],
          account: buyer,
        })
        await publicClient.waitForTransactionReceipt({
          hash: (await fill.executeAllActions()) as any,
        })
        expect(await testErc721.read.ownerOf([2n])).to.eq(buyer)
      })
    }
  },
)
