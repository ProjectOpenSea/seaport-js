import { expect } from "chai"
import { type Address, parseEther, zeroAddress, zeroHash } from "viem"
import { ItemType, Side } from "../src/constants"
import { SeaportError } from "../src/errors"
import type {
  CreateOrderInput,
  InputCriteria,
  OrderWithCounter,
} from "../src/types"
import { generateCriteriaResolvers } from "../src/utils/criteria"
import { MerkleTree } from "../src/utils/merkletree"
import { describeWithFixture } from "./utils/setup"

// Seaport reverts with InvalidProof unless the chosen token's proof hashes to
// the root the order was signed with.
describeWithFixture("A proof for an item that takes chosen tokens", fixture => {
  const accepted = [1n, 3n, 5n]
  const tree = new MerkleTree(accepted)
  const price = parseEther("1")

  let offerer: Address
  let fulfiller: Address

  beforeEach(async () => {
    ;[offerer, fulfiller] = fixture.accounts
    for (const identifier of [1n, 2n, 3n, 5n]) {
      await fixture.testErc721.write.mint([fulfiller, identifier])
    }
    await fixture.testErc20.write.mint([offerer, price * 2n])
  })

  /** An offer of WETH-like tokens for any one of the given token ids. */
  const traitOffer = async (
    identifiers = accepted,
    input: Partial<CreateOrderInput> = {},
  ): Promise<OrderWithCounter> =>
    (
      await fixture.seaport.createOrder({
        startTime: 0n,
        offer: [{ token: fixture.testErc20.address, amount: price }],
        consideration: [
          {
            itemType: ItemType.ERC721,
            token: fixture.testErc721.address,
            identifiers,
            recipient: offerer,
          },
        ],
        ...input,
      })
    ).executeAllActions()

  const refuses = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error, "expected a SeaportError INVALID_CRITERIA").to.be.instanceOf(
      SeaportError,
    )
    expect((error as SeaportError).code).to.eq("INVALID_CRITERIA")
  }

  const mismatches: Record<string, InputCriteria> = {
    "a token the order does not accept": {
      identifier: 2n,
      proof: tree.getProof(2n),
    },
    "a proof of another token in the list": {
      identifier: 1n,
      proof: tree.getProof(3n),
    },
    "a proof built from a different list": {
      identifier: 1n,
      proof: new MerkleTree([1n, 2n, 3n]).getProof(1n),
    },
    "no proof for a list of several tokens": { identifier: 1n, proof: [] },
  }

  for (const [name, criteria] of Object.entries(mismatches)) {
    it(`Seaport reverts on ${name} (premise)`, async () => {
      const { parameters, signature } = await traitOffer()
      await expect(
        fixture.seaportContract.simulate.fulfillAdvancedOrder(
          [
            {
              parameters,
              signature,
              numerator: 1n,
              denominator: 1n,
              extraData: "0x",
            },
            [
              {
                orderIndex: 0n,
                side: Side.CONSIDERATION,
                index: 0n,
                identifier: criteria.identifier,
                criteriaProof: criteria.proof,
              },
            ],
            zeroHash,
            zeroAddress,
          ],
          { account: fulfiller },
        ),
      ).to.be.rejectedWith("InvalidProof")
    })

    it(`fulfillOrder refuses ${name}`, async () => {
      await refuses(
        fixture.seaport.fulfillOrder({
          order: await traitOffer(),
          considerationCriteria: [criteria],
          account: fulfiller,
        }),
      )
    })

    it(`fulfillOrders refuses ${name}`, async () => {
      await refuses(
        fixture.seaport.fulfillOrders({
          fulfillOrderDetails: [
            {
              order: await traitOffer(),
              considerationCriteria: [
                { identifier: 5n, proof: tree.getProof(5n) },
              ],
            },
            {
              order: await traitOffer(),
              considerationCriteria: [criteria],
            },
          ],
          account: fulfiller,
        }),
      )
    })
  }

  it("fills with every token the order accepts", async () => {
    const { publicClient, seaport, testErc721 } = fixture
    for (const identifier of accepted) {
      await fixture.testErc20.write.mint([offerer, price])
      const { executeAllActions } = await seaport.fulfillOrder({
        order: await traitOffer(),
        considerationCriteria: [
          { identifier, proof: tree.getProof(identifier) },
        ],
        account: fulfiller,
      })
      await publicClient.waitForTransactionReceipt({
        hash: await executeAllActions(),
      })
      expect(await testErc721.read.ownerOf([identifier])).to.eq(offerer)
    }
  })

  it("fills a list of one, whose proof is empty", async () => {
    const { publicClient, seaport, testErc721 } = fixture
    const { executeAllActions } = await seaport.fulfillOrder({
      order: await traitOffer([3n]),
      considerationCriteria: [{ identifier: 3n, proof: [] }],
      account: fulfiller,
    })
    await publicClient.waitForTransactionReceipt({
      hash: await executeAllActions(),
    })
    expect(await testErc721.read.ownerOf([3n])).to.eq(offerer)
  })

  it("generateCriteriaResolvers names the token it refuses", async () => {
    const order = await traitOffer()
    const resolvers = (criteria: InputCriteria) =>
      generateCriteriaResolvers({
        orders: [order],
        considerationCriterias: [[criteria]],
      })

    expect(() => resolvers(mismatches["a token the order does not accept"]))
      .to.throw(
        SeaportError,
        `The proof for token 2 of ${fixture.testErc721.address} does not match`,
      )
      .with.property("code", "INVALID_CRITERIA")
    expect(
      resolvers({ identifier: 3n, proof: tree.getProof(3n) })[0].criteriaProof,
    ).to.deep.eq(tree.getProof(3n))
  })
})
