import { expect } from "chai"
import {
  type Address,
  parseEther,
  type TransactionReceipt,
  zeroAddress,
} from "viem"
import type { Item, Order, OrderStatus, SeaportConfig } from "../../src/types"
import { balanceOf } from "../../src/utils/balance"
import {
  getPresentItemAmount,
  type TimeBasedItemParams,
} from "../../src/utils/item"
import {
  mapOrderAmountsFromFilledStatus,
  mapOrderAmountsFromUnitsToFill,
} from "../../src/utils/order"
import type { TestChain } from "./chain"

type PublicClient = SeaportConfig["publicClient"]

/** Balances keyed by lowercased owner, lowercased token, then decimal identifier. */
export type BalanceSnapshot = Record<
  string,
  Record<string, Record<string, { balance: bigint; item: Item }>>
>

const key = (address: string) => address.toLowerCase()

export const setBalance = async (
  { testClient }: Pick<TestChain, "testClient">,
  address: Address,
  amountEth = "10000",
) => {
  await testClient.setBalance({ address, value: parseEther(amountEth) })
}

export const getBalancesForFulfillOrder = async (
  publicClient: PublicClient,
  order: Order,
  fulfillerAddress: Address,
): Promise<BalanceSnapshot> => {
  const { offer, consideration, offerer } = order.parameters

  const relevantAddresses = [
    ...new Map(
      [
        offerer,
        fulfillerAddress,
        ...consideration.map(item => item.recipient),
      ].map(address => [key(address), address] as const),
    ).values(),
  ]

  const snapshot: BalanceSnapshot = {}
  for (const address of relevantAddresses) {
    snapshot[key(address)] = {}
  }

  await Promise.all(
    [...offer, ...consideration].flatMap(item =>
      relevantAddresses.map(async address => {
        const balance = await balanceOf(address, item, publicClient)
        snapshot[key(address)][key(item.token)] = {
          ...snapshot[key(address)][key(item.token)],
          [item.identifierOrCriteria.toString()]: { item, balance },
        }
      }),
    ),
  )

  return snapshot
}

export const verifyBalancesAfterFulfill = async ({
  ownerToTokenToIdentifierBalances,
  order,
  unitsToFill,
  orderStatus,
  fulfillReceipt,
  fulfillerAddress,
  timeBasedItemParams,
  publicClient,
}: {
  ownerToTokenToIdentifierBalances: BalanceSnapshot
  order: Order
  orderStatus?: OrderStatus
  unitsToFill?: bigint
  fulfillReceipt: TransactionReceipt
  fulfillerAddress: Address
  timeBasedItemParams?: TimeBasedItemParams
  publicClient: PublicClient
}) => {
  const totalFilled = orderStatus?.totalFilled ?? 0n
  const totalSize = orderStatus?.totalSize ?? 0n

  const orderWithAdjustedFills = unitsToFill
    ? mapOrderAmountsFromUnitsToFill(order, { unitsToFill, totalSize })
    : mapOrderAmountsFromFilledStatus(order, { totalFilled, totalSize })

  const { offer, consideration, offerer } = orderWithAdjustedFills.parameters

  const adjust = (owner: Address, item: Item, delta: bigint) => {
    const entry =
      ownerToTokenToIdentifierBalances[key(owner)][key(item.token)][
        item.identifierOrCriteria.toString()
      ]
    ownerToTokenToIdentifierBalances[key(owner)][key(item.token)][
      item.identifierOrCriteria.toString()
    ] = { item, balance: entry.balance + delta }
  }

  // Offer items are depleted
  for (const item of offer) {
    const exchangedAmount = getPresentItemAmount({
      startAmount: item.startAmount,
      endAmount: item.endAmount,
      timeBasedItemParams: timeBasedItemParams
        ? { ...timeBasedItemParams, isConsiderationItem: false }
        : undefined,
    })
    adjust(offerer, item, -exchangedAmount)
    adjust(fulfillerAddress, item, exchangedAmount)
  }

  for (const item of consideration) {
    const exchangedAmount = getPresentItemAmount({
      startAmount: item.startAmount,
      endAmount: item.endAmount,
      timeBasedItemParams: timeBasedItemParams
        ? { ...timeBasedItemParams, isConsiderationItem: true }
        : undefined,
    })
    adjust(fulfillerAddress, item, -exchangedAmount)
    adjust(item.recipient, item, exchangedAmount)
  }

  // Take into account gas costs
  const native =
    ownerToTokenToIdentifierBalances[key(fulfillerAddress)][zeroAddress]?.["0"]
  if (native) {
    ownerToTokenToIdentifierBalances[key(fulfillerAddress)][zeroAddress]["0"] =
      {
        ...native,
        balance:
          native.balance -
          fulfillReceipt.gasUsed * fulfillReceipt.effectiveGasPrice,
      }
  }

  await Promise.all(
    Object.entries(ownerToTokenToIdentifierBalances).flatMap(
      ([owner, tokenToIdentifierBalances]) =>
        Object.values(tokenToIdentifierBalances).flatMap(identifierToBalance =>
          Object.values(identifierToBalance).map(async ({ balance, item }) => {
            const actualBalance = await balanceOf(
              owner as Address,
              item,
              publicClient,
            )
            expect(balance).equal(actualBalance)
          }),
        ),
    ),
  )
}
