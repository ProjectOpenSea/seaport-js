import { expect } from "chai"
import { type Address, parseEther } from "viem"
import { ItemType } from "../src/constants"
import { SeaportError } from "../src/errors"
import type {
  CreateInputItem,
  InputCriteria,
  OrderWithCounter,
} from "../src/types"
import { describeWithFixture } from "./utils/setup"

// Each criteria item needs exactly one criteria: a missing one leaves the item
// without a token to resolve to, and an extra one means the caller and the
// order disagree on what is being filled.
describeWithFixture(
  "The number of criteria passed to a fulfillment",
  fixture => {
    let offerer: Address
    let fulfiller: Address

    const criteria = (identifier: bigint): InputCriteria => ({
      identifier,
      proof: [],
    })

    const create = async (side: "offer" | "consideration") => {
      const { seaport, testErc20, testErc721 } = fixture
      const anyToken: CreateInputItem = {
        itemType: ItemType.ERC721,
        token: testErc721.address,
        identifiers: [],
      }
      const payment = { token: testErc20.address, amount: parseEther("1") }
      const { executeAllActions } = await seaport.createOrder({
        startTime: 0n,
        offer: [side === "offer" ? anyToken : payment],
        consideration: [side === "offer" ? payment : anyToken],
      })
      return executeAllActions()
    }

    beforeEach(async () => {
      const { accounts, testErc20, testErc721 } = fixture
      ;[offerer, fulfiller] = accounts
      // Both sides hold what either order asks of them, so only the criteria can
      // be at fault.
      for (const [account, first] of [
        [offerer, 1n],
        [fulfiller, 3n],
      ] as const) {
        await testErc20.write.mint([account, parseEther("1")])
        await testErc721.write.mint([account, first])
        await testErc721.write.mint([account, first + 1n])
      }
    })

    const paths = {
      fulfillOrder: (
        order: OrderWithCounter,
        criterias: Record<string, InputCriteria[]>,
      ) =>
        fixture.seaport.fulfillOrder({
          order,
          ...criterias,
          account: fulfiller,
        }),
      fulfillOrders: (
        order: OrderWithCounter,
        criterias: Record<string, InputCriteria[]>,
      ) =>
        fixture.seaport.fulfillOrders({
          fulfillOrderDetails: [{ order, ...criterias }],
          account: fulfiller,
        }),
    }

    for (const [name, fulfill] of Object.entries(paths)) {
      for (const [side, key, first] of [
        ["offer", "offerCriteria", 1n],
        ["consideration", "considerationCriteria", 3n],
      ] as const) {
        describe(`${name} with a criteria item in the ${side}`, () => {
          for (const [count, criterias] of [
            ["no criteria", []],
            [
              "more criteria than items",
              [criteria(first), criteria(first + 1n)],
            ],
          ] as const) {
            it(`refuses ${count}`, async () => {
              const order = await create(side)
              const error = await fulfill(order, {
                [key]: [...criterias],
              }).then(
                () => undefined,
                (e: unknown) => e,
              )

              expect(error).to.be.instanceOf(SeaportError)
              expect((error as SeaportError).code).to.eq("MISSING_CRITERIA")
            })
          }

          it("fills with one criteria", async () => {
            const order = await create(side)
            await (
              await fulfill(order, { [key]: [criteria(first)] })
            ).executeAllActions()

            expect(await fixture.testErc721.read.ownerOf([first])).to.eq(
              side === "offer" ? fulfiller : offerer,
            )
          })
        })
      }
    }
  },
)
