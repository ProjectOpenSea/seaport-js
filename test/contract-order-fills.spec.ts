import { expect } from "chai"
import {
  type Address,
  type Hash,
  parseEther,
  zeroAddress,
  zeroHash,
} from "viem"
import { ItemType, MAX_INT, OrderType } from "../src/constants"
import { SeaportError, type SeaportErrorCode } from "../src/errors"
import type { FulfillOrderDetails, OrderWithCounter } from "../src/types"
import { TestContractOfferer } from "./utils/artifacts"
import { describeWithFixture } from "./utils/setup"

// Seaport asks a contract offerer to generate the whole order from the exact
// items it lists, so a contract order takes no partial fill and no tip.
describeWithFixture("A contract order", fixture => {
  const price = parseEther("1")

  let offerer: Address
  let fulfiller: Address
  let tipRecipient: Address
  let contractOfferer: Address

  beforeEach(async () => {
    ;[offerer, fulfiller, tipRecipient] = fixture.accounts
    contractOfferer = await fixture.deploy(TestContractOfferer)
    await fixture.testErc20.write.mint([fulfiller, price * 3n])
  })

  /** Takes `price` of an ERC20, for the given ERC721 tokens it mints. */
  const contractOrder = (identifiers: bigint[] = []): OrderWithCounter => ({
    parameters: {
      offerer: contractOfferer,
      zone: zeroAddress,
      zoneHash: zeroHash,
      startTime: 0n,
      endTime: MAX_INT,
      orderType: OrderType.CONTRACT,
      offer: identifiers.map(identifierOrCriteria => ({
        itemType: ItemType.ERC721,
        token: fixture.testErc721.address,
        identifierOrCriteria,
        startAmount: 1n,
        endAmount: 1n,
      })),
      consideration: [
        {
          itemType: ItemType.ERC20,
          token: fixture.testErc20.address,
          identifierOrCriteria: 0n,
          startAmount: price,
          endAmount: price,
          recipient: contractOfferer,
        },
      ],
      totalOriginalConsiderationItems: 1n,
      salt: 0n,
      conduitKey: zeroHash,
      counter: 0n,
    },
    signature: "0x",
  })

  const refuses = async (promise: Promise<unknown>, code: SeaportErrorCode) => {
    const error = await promise.then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error, `expected a SeaportError ${code}`).to.be.instanceOf(
      SeaportError,
    )
    expect((error as SeaportError).code).to.eq(code)
  }

  const send = async (useCase: { executeAllActions: () => Promise<Hash> }) => {
    const receipt = await fixture.publicClient.waitForTransactionReceipt({
      hash: await useCase.executeAllActions(),
    })
    expect(receipt.status).to.eq("success")
  }

  const paid = () => fixture.testErc20.read.balanceOf([contractOfferer])

  const simulate = (
    { parameters, signature }: OrderWithCounter,
    fill: { numerator?: bigint; denominator?: bigint; tip?: bigint },
  ) =>
    fixture.seaportContract.simulate.fulfillAdvancedOrder(
      [
        {
          parameters: {
            ...parameters,
            consideration: [
              ...parameters.consideration,
              ...(fill.tip
                ? [
                    {
                      ...parameters.consideration[0],
                      startAmount: fill.tip,
                      endAmount: fill.tip,
                      recipient: tipRecipient,
                    },
                  ]
                : []),
            ],
          },
          signature,
          numerator: fill.numerator ?? 1n,
          denominator: fill.denominator ?? 1n,
          extraData: "0x",
        },
        [],
        zeroHash,
        zeroAddress,
      ],
      { account: fulfiller },
    )

  it("reverts in Seaport with a partial fill or a tip (premise)", async () => {
    await expect(
      simulate(contractOrder(), { numerator: 1n, denominator: 2n }),
    ).to.be.rejectedWith("BadFraction")
    await expect(simulate(contractOrder([7n]), { tip: 5n })).to.be.rejectedWith(
      "ConsiderationLengthNotEqualToTotalOriginal",
    )
  })

  /** An order Seaport can fill, which the contract order would take down. */
  const listing = async () => {
    await fixture.testErc721.write.mint([offerer, 1n])
    return (
      await fixture.seaport.createOrder({
        startTime: 0n,
        offer: [
          {
            itemType: ItemType.ERC721,
            token: fixture.testErc721.address,
            identifier: 1n,
          },
        ],
        consideration: [{ amount: price, recipient: offerer }],
      })
    ).executeAllActions()
  }

  const fulfillments = {
    fulfillOrder: (details: FulfillOrderDetails) =>
      fixture.seaport.fulfillOrder({ ...details, account: fulfiller }),
    fulfillOrders: async (details: FulfillOrderDetails) =>
      fixture.seaport.fulfillOrders({
        fulfillOrderDetails: [{ order: await listing() }, details],
        account: fulfiller,
      }),
  }

  for (const [name, fulfill] of Object.entries(fulfillments)) {
    describe(name, () => {
      it("refuses to fill part of it", async () => {
        const order = contractOrder()
        await refuses(
          fulfill({ order, unitsToFill: price / 2n }),
          "INVALID_UNITS",
        )
      })

      it("refuses to add a tip to it", async () => {
        const token = fixture.testErc20.address
        const order = contractOrder([7n])
        await refuses(
          fulfill({
            order,
            tips: [{ token, amount: 5n, recipient: tipRecipient }],
          }),
          "CONTRACT_ORDER_TIP_UNSUPPORTED",
        )
      })

      it("fills it whole", async () => {
        await send(await fulfill({ order: contractOrder([7n]) }))
        expect(await fixture.testErc721.read.ownerOf([7n])).to.eq(fulfiller)
        expect(await paid()).to.eq(price)
      })

      it("fills it with unitsToFill set to all of it", async () => {
        const order = contractOrder()
        await send(await fulfill({ order, unitsToFill: price }))
        expect(await paid()).to.eq(price)
      })

      it("fills it with a tip of zero, which is dropped", async () => {
        const tips = [{ amount: 0n, recipient: tipRecipient }]
        await send(await fulfill({ order: contractOrder([7n]), tips }))
        expect(await paid()).to.eq(price)
      })
    })
  }
})
