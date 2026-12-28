import {
  type Address,
  bytesToHex,
  concat,
  type Hex,
  hexToBigInt,
  isAddressEqual,
  keccak256,
  pad,
  slice,
  stringToHex,
  zeroAddress,
} from "viem"
import { ItemType, ONE_HUNDRED_PERCENT_BP } from "../constants"
import { SeaportError } from "../errors"
import type {
  ConsiderationItem,
  CreateInputItem,
  Fee,
  Item,
  OfferItem,
  Order,
  OrderComponents,
  OrderParameters,
} from "../types"
import { gcd } from "./gcd"
import { getMaximumSizeForOrder, isCurrencyItem } from "./item"
import { MerkleTree } from "./merkletree"

const multiplyBasisPoints = (amount: bigint, basisPoints: number) =>
  (amount * BigInt(basisPoints)) / ONE_HUNDRED_PERCENT_BP

const isNativeToken = (token: Address) => isAddressEqual(token, zeroAddress)

const deepFreeze = <T>(value: T): T => {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value
  }

  for (const key of Object.keys(value)) {
    deepFreeze((value as Record<string, unknown>)[key])
  }

  return Object.freeze(value)
}

/**
 * Freezes an order's components before they are handed to a caller.
 *
 * `createOrder` and `createBulkOrders` expose the built `orderComponents` on
 * their create action, and the same object is what `getMessageToSign()` and
 * `createOrder()` sign. Without this, a caller could read the components,
 * mutate them, and then sign terms that differ from the ones the SDK built and
 * validated -- and in an app where one layer inspects the order and another
 * signs it, those two layers would disagree silently.
 *
 * Freezing rather than copying keeps a single object, so a mutation attempt
 * fails loudly under ESM's strict mode instead of being quietly dropped on a
 * clone the signer never sees. Every consumer of these components (`signOrder`,
 * `signBulkOrder`, `_getMessageToSign`, `getBulkOrderTree`) only reads them, and
 * `getBulkOrderTree` copies before padding, so nothing needs them mutable.
 */
export const freezeOrderComponents = <T extends OrderComponents>(
  orderComponents: T,
): T => deepFreeze(orderComponents)

export const feeToConsiderationItem = ({
  fee,
  token,
  baseAmount,
  baseEndAmount = baseAmount,
}: {
  fee: Fee
  token: Address
  baseAmount: bigint
  baseEndAmount?: bigint
}): ConsiderationItem => {
  return {
    itemType: isNativeToken(token) ? ItemType.NATIVE : ItemType.ERC20,
    token,
    identifierOrCriteria: 0n,
    startAmount: multiplyBasisPoints(baseAmount, fee.basisPoints),
    endAmount: multiplyBasisPoints(baseEndAmount, fee.basisPoints),
    recipient: fee.recipient,
  }
}

export const deductFees = <T extends Item>(
  items: T[],
  fees?: readonly Fee[],
): T[] => {
  if (!fees) {
    return items
  }

  for (const { basisPoints } of fees) {
    if (
      !Number.isSafeInteger(basisPoints) ||
      basisPoints < 0 ||
      basisPoints > Number(ONE_HUNDRED_PERCENT_BP)
    ) {
      throw new SeaportError(
        "INVALID_FEE",
        `Fee basisPoints (${basisPoints}) must be a safe integer between 0 and ${ONE_HUNDRED_PERCENT_BP} (100%).`,
      )
    }
  }

  const totalBasisPoints = fees.reduce(
    (accBasisPoints, fee) => accBasisPoints + fee.basisPoints,
    0,
  )

  // Fees are deducted from the order's currency consideration items. A total
  // above 100% (ONE_HUNDRED_PERCENT_BP) would deduct more than the item amount,
  // producing a negative consideration amount and a malformed order that later
  // reverts opaquely at ABI-encode time, so surface a clear error here instead.
  if (totalBasisPoints > Number(ONE_HUNDRED_PERCENT_BP)) {
    throw new SeaportError(
      "INVALID_FEE",
      `Total fee basisPoints (${totalBasisPoints}) cannot exceed ${ONE_HUNDRED_PERCENT_BP} (100%). ` +
        "Fees are deducted from the order's consideration items, so a higher total would produce negative item amounts.",
    )
  }

  // feeToConsiderationItem floors each fee on the order's total, so deduct
  // exactly what those fee items add up to. Flooring the summed basisPoints
  // on each item instead can deduct more or less than the fee items pay: at a
  // price of 100 with two 50bp fees it took 1 from the seller while both fee
  // items floored to 0, and the order paid out 99.
  const currencyItems = items.filter(isCurrencyItem)
  const deductions = (amounts: bigint[]) => {
    const base = amounts.reduce((acc, amount) => acc + amount, 0n)
    const totalFees = fees.reduce(
      (acc, { basisPoints }) => acc + multiplyBasisPoints(base, basisPoints),
      0n,
    )
    return splitProportionally(amounts, totalFees)
  }
  const startDeductions = deductions(
    currencyItems.map(item => item.startAmount),
  )
  const endDeductions = deductions(currencyItems.map(item => item.endAmount))

  let currencyIndex = 0
  return items.map(item => {
    if (!isCurrencyItem(item)) {
      return { ...item }
    }
    const index = currencyIndex++
    return {
      ...item,
      startAmount: item.startAmount - startDeductions[index],
      endAmount: item.endAmount - endDeductions[index],
    }
  })
}

/**
 * Splits `total` across `amounts` in proportion to each amount. Each share is
 * floored, and the units flooring leaves over go one each to the first amounts
 * whose share was rounded down, so the shares add up to `total` exactly. A
 * share only gains a unit when it was rounded down, so no share exceeds its
 * amount while `total` does not exceed the sum of `amounts`.
 */
const splitProportionally = (amounts: bigint[], total: bigint): bigint[] => {
  const sum = amounts.reduce((acc, amount) => acc + amount, 0n)
  if (sum === 0n) {
    return amounts.map(() => 0n)
  }

  const shares = amounts.map(amount => (amount * total) / sum)
  let leftover = total - shares.reduce((acc, share) => acc + share, 0n)

  return shares.map((share, index) => {
    if (leftover > 0n && (amounts[index] * total) % sum !== 0n) {
      leftover -= 1n
      return share + 1n
    }
    return share
  })
}

export const mapInputItemToOfferItem = (item: CreateInputItem): OfferItem => {
  if ("itemType" in item) {
    // Convert this to a criteria based item
    if ("identifiers" in item || "criteria" in item) {
      const root =
        "criteria" in item
          ? item.criteria
          : new MerkleTree(item.identifiers).getRoot()

      return {
        itemType:
          item.itemType === ItemType.ERC721
            ? ItemType.ERC721_WITH_CRITERIA
            : ItemType.ERC1155_WITH_CRITERIA,
        token: item.token,
        identifierOrCriteria: hexToBigInt(root),
        startAmount: item.amount ?? 1n,
        endAmount: item.endAmount ?? item.amount ?? 1n,
      }
    }

    if ("amount" in item || "endAmount" in item) {
      const { amount, endAmount } = item as {
        amount?: bigint
        endAmount?: bigint
      }
      return {
        itemType: item.itemType,
        token: item.token,
        identifierOrCriteria: item.identifier,
        startAmount: amount ?? 1n,
        endAmount: endAmount ?? amount ?? 1n,
      }
    }

    return {
      itemType: item.itemType,
      token: item.token,
      identifierOrCriteria: item.identifier,
      startAmount: 1n,
      endAmount: 1n,
    }
  }

  // Item is a currency
  const token = item.token ?? zeroAddress
  return {
    itemType: isNativeToken(token) ? ItemType.NATIVE : ItemType.ERC20,
    token,
    identifierOrCriteria: 0n,
    startAmount: item.amount,
    endAmount: item.endAmount ?? item.amount,
  }
}

export const areAllCurrenciesSame = ({
  offer,
  consideration,
}: Pick<OrderParameters, "offer" | "consideration">) => {
  const allItems = [...offer, ...consideration]
  const currencies = allItems.filter(isCurrencyItem)

  return currencies.every(
    ({ itemType, token }) =>
      itemType === currencies[0].itemType &&
      isAddressEqual(token, currencies[0].token),
  )
}

export const totalItemsAmount = <T extends OfferItem>(items: T[]) => {
  return items
    .map(({ startAmount, endAmount }) => ({
      startAmount,
      endAmount,
    }))
    .reduce<{ startAmount: bigint; endAmount: bigint }>(
      (
        { startAmount: totalStartAmount, endAmount: totalEndAmount },
        { startAmount, endAmount },
      ) => ({
        startAmount: totalStartAmount + startAmount,
        endAmount: totalEndAmount + endAmount,
      }),
      {
        startAmount: 0n,
        endAmount: 0n,
      },
    )
}

/**
 * Maps order offer and consideration item amounts based on the order's filled status
 * After applying the fraction, we can view this order as the "canonical" order for which we
 * check approvals and balances
 */
export const mapOrderAmountsFromFilledStatus = (
  order: Order,
  { totalFilled, totalSize }: { totalFilled: bigint; totalSize: bigint },
): Order => {
  if (totalFilled === 0n || totalSize === 0n) {
    return order
  }

  // i.e if totalFilled is 3 and totalSize is 4, there are 1 / 4 order amounts left to fill.
  const remainingUnits = totalSize - totalFilled

  return {
    parameters: {
      ...order.parameters,
      offer: order.parameters.offer.map(item => ({
        ...item,
        startAmount: multiplyDivision(
          item.startAmount,
          remainingUnits,
          totalSize,
        ),
        endAmount: multiplyDivision(item.endAmount, remainingUnits, totalSize),
      })),
      consideration: order.parameters.consideration.map(item => ({
        ...item,
        startAmount: multiplyDivision(
          item.startAmount,
          remainingUnits,
          totalSize,
        ),
        endAmount: multiplyDivision(item.endAmount, remainingUnits, totalSize),
      })),
    },
    signature: order.signature,
  }
}

const multiplyDivision = (
  amount: bigint,
  numerator: bigint,
  denominator: bigint,
) => (amount * numerator) / denominator

/**
 * Scales a tip by the fraction of the order being filled, the way Seaport will.
 *
 * Seaport applies the fill fraction to every consideration item, tips
 * included, and reverts with InexactFraction when an amount does not divide
 * evenly. The order's own amounts always do, because the units a fill is
 * measured in come from their greatest common divisor, but a tip is not part
 * of that divisor. Flooring it here would build a transaction that can never
 * succeed, so name the problem instead.
 */
const scaleTipAmount = (
  amount: bigint,
  numerator: bigint,
  denominator: bigint,
) => {
  const scaled = multiplyDivision(amount, numerator, denominator)

  if (scaled * denominator !== amount * numerator) {
    const divisor = denominator / gcd(numerator, denominator)
    throw new SeaportError(
      "INEXACT_TIP",
      `Tip amount ${amount} cannot be scaled to this fill (${numerator}/${denominator} of the order): Seaport scales tips by the fill fraction and reverts with InexactFraction when it does not divide evenly. Use a tip amount that is a multiple of ${divisor}.`,
    )
  }

  return scaled
}

/**
 * Maps order offer and consideration item amounts based on the units needed to fulfill
 * After applying the fraction, we can view this order as the "canonical" order for which we
 * check approvals and balances
 * Returns the numerator and denominator as well, converting this to an AdvancedOrder
 */
export const mapOrderAmountsFromUnitsToFill = (
  order: Order,
  { unitsToFill, totalSize }: { unitsToFill: bigint; totalSize: bigint },
): Order => {
  if (unitsToFill <= 0n) {
    throw new SeaportError(
      "INVALID_UNITS",
      "Units to fill must be greater than 0",
    )
  }

  const maxUnits = getMaximumSizeForOrder(order)

  if (totalSize === 0n) {
    totalSize = maxUnits
  }

  return {
    parameters: {
      ...order.parameters,
      offer: order.parameters.offer.map(item => ({
        ...item,
        startAmount: multiplyDivision(item.startAmount, unitsToFill, totalSize),
        endAmount: multiplyDivision(item.endAmount, unitsToFill, totalSize),
      })),
      consideration: order.parameters.consideration.map(item => ({
        ...item,
        startAmount: multiplyDivision(item.startAmount, unitsToFill, totalSize),
        endAmount: multiplyDivision(item.endAmount, unitsToFill, totalSize),
      })),
    },
    signature: order.signature,
  }
}

export function mapTipAmountsFromUnitsToFill(
  tips: ConsiderationItem[],
  unitsToFill: bigint,
  totalSize: bigint,
): ConsiderationItem[] {
  if (unitsToFill <= 0n) {
    throw new SeaportError(
      "INVALID_UNITS",
      "Units to fill must be greater than 0",
    )
  }

  return tips.map(tip => ({
    ...tip,
    startAmount: scaleTipAmount(tip.startAmount, unitsToFill, totalSize),
    endAmount: scaleTipAmount(tip.endAmount, unitsToFill, totalSize),
  }))
}

export function mapTipAmountsFromFilledStatus(
  tips: ConsiderationItem[],
  totalFilled: bigint,
  totalSize: bigint,
): ConsiderationItem[] {
  if (totalFilled === 0n || totalSize === 0n) {
    return tips
  }

  // i.e if totalFilled is 3 and totalSize is 4, there are 1 / 4 order amounts left to fill.
  const remainingUnits = totalSize - totalFilled

  return tips.map(tip => ({
    ...tip,
    startAmount: scaleTipAmount(tip.startAmount, remainingUnits, totalSize),
    endAmount: scaleTipAmount(tip.endAmount, remainingUnits, totalSize),
  }))
}

/**
 * A random salt for a new order. With a domain, the first four bytes are the
 * domain's tag (the first four bytes of its keccak256), so the order can be
 * attributed to it; the last eight bytes are random either way.
 */
export const generateRandomSalt = (domain?: string): bigint => {
  const random = bytesToHex(crypto.getRandomValues(new Uint8Array(8)))
  const tag: Hex = domain ? slice(keccak256(stringToHex(domain)), 0, 4) : "0x"
  return hexToBigInt(concat([pad(tag, { dir: "right", size: 24 }), random]))
}
