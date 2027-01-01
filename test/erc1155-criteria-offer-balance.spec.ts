import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import { MerkleTree } from "../src/utils/merkletree"
import { describeWithFixture } from "./utils/setup"

describeWithFixture(
  "As a user I want to list more than one criteria-based ERC1155 item from a collection",
  fixture => {
    let offerer: Address
    let fulfiller: Address

    beforeEach(async () => {
      ;[offerer, , fulfiller] = fixture.accounts
      await fixture.testErc1155.write.mint([offerer, 1n, 5n])
      await fixture.testErc1155.write.mint([offerer, 2n, 5n])
    })

    const list = (items: { identifiers: bigint[]; amount: bigint }[]) =>
      fixture.seaport.createOrder({
        startTime: 0n,
        offer: items.map(item => ({
          itemType: ItemType.ERC1155,
          token: fixture.testErc1155.address,
          ...item,
        })),
        consideration: [{ amount: parseEther("1"), recipient: offerer }],
      })

    const tree = new MerkleTree([1n, 2n])

    for (const { name, identifiers, proof } of [
      {
        name: "any token in the collection",
        identifiers: [],
        proof: () => [],
      },
      {
        name: "the same set of tokens",
        identifiers: [1n, 2n],
        proof: (id: bigint) => tree.getProof(id),
      },
    ]) {
      it(`creates and fills a listing of two items that each match ${name}`, async () => {
        const { seaport, testErc1155 } = fixture

        const { executeAllActions } = await list([
          { identifiers, amount: 2n },
          { identifiers, amount: 3n },
        ])
        const order = await executeAllActions()

        const { executeAllActions: fulfill } = await seaport.fulfillOrder({
          order,
          offerCriteria: [
            { identifier: 1n, proof: proof(1n) },
            { identifier: 2n, proof: proof(2n) },
          ],
          account: fulfiller,
        })
        const hash = await fulfill()
        await fixture.publicClient.waitForTransactionReceipt({ hash })

        expect(await testErc1155.read.balanceOf([fulfiller, 1n])).to.equal(2n)
        expect(await testErc1155.read.balanceOf([fulfiller, 2n])).to.equal(3n)
      })
    }

    it("still checks the offerer's balance once the identifiers are known", async () => {
      const { executeAllActions } = await list([
        { identifiers: [], amount: 3n },
        { identifiers: [], amount: 3n },
      ])
      const order = await executeAllActions()

      // Both items resolve to token 1, of which the offerer holds 5, not 6.
      await expect(
        fixture.seaport.fulfillOrder({
          order,
          offerCriteria: [
            { identifier: 1n, proof: [] },
            { identifier: 1n, proof: [] },
          ],
          account: fulfiller,
        }),
      ).to.be.rejectedWith(
        "The offerer does not have the amount needed to create or fulfill.",
      )
    })
  },
)
