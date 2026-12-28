import type { Address } from "viem"
import { ItemType, MAX_INT, OrderType } from "../constants"
import { SeaportError } from "../errors"
import type { InputCriteria, Item, OrderParameters } from "../types"
import { approvedItemAmount } from "./approval"
import { balanceOf } from "./balance"
import { getItemToCriteriaMap } from "./criteria"
import {
  getSummedTokenAndIdentifierAmounts,
  isErc721Item,
  type TimeBasedItemParams,
} from "./item"
import type { Reader } from "./reads"

export type BalancesAndApprovals = {
  token: Address
  identifierOrCriteria: bigint
  balance: bigint
  approvedAmount: bigint
  itemType: ItemType
}[]

export type InsufficientBalances = {
  token: Address
  identifierOrCriteria: bigint
  requiredAmount: bigint
  amountHave: bigint
  itemType: ItemType
}[]

export type InsufficientApprovals = {
  token: Address
  identifierOrCriteria: bigint
  approvedAmount: bigint
  requiredApprovedAmount: bigint
  operator: Address
  itemType: ItemType
}[]

// The summed amounts are keyed by lowercased token and decimal identifier, see
// getSummedTokenAndIdentifierAmounts.
const findBalanceAndApproval = (
  balancesAndApprovals: BalancesAndApprovals,
  token: string,
  identifierOrCriteria: string | bigint,
) => {
  const identifier = BigInt(identifierOrCriteria)
  const balanceAndApproval = balancesAndApprovals.find(
    ({
      token: checkedToken,
      identifierOrCriteria: checkedIdentifierOrCriteria,
    }) =>
      token.toLowerCase() === checkedToken.toLowerCase() &&
      checkedIdentifierOrCriteria === identifier,
  )

  if (!balanceAndApproval) {
    throw new SeaportError(
      "BALANCE_CHECK_FAILED",
      `Checking for balance and approvals for token ${token} id ${identifierOrCriteria} failed`,
    )
  }

  return balanceAndApproval
}

export const getBalancesAndApprovals = async ({
  owner,
  items,
  criterias,
  operator,
  reader,
}: {
  owner: Address
  items: Item[]
  criterias: InputCriteria[]
  operator: Address
  reader: Reader
}): Promise<BalancesAndApprovals> => {
  const itemToCriteria = getItemToCriteriaMap(items, criterias)

  return Promise.all(
    items.map(async item => {
      const criteria = itemToCriteria.get(item)
      // Read together so the reader sends both in one call. approvedItemAmount
      // answers MAX_INT for the native token, which needs no approval.
      const [approved, balance] = await Promise.all([
        approvedItemAmount(owner, item, operator, reader, criteria).then(
          amount => ({ amount }),
          (error: unknown) => ({ error }),
        ),
        balanceOf(owner, item, reader, criteria),
      ])
      // An ERC721 the owner does not hold fails the balance check whatever
      // its approval, and OpenZeppelin's getApproved reverts for a token that
      // does not exist.
      if (
        "error" in approved &&
        !(isErc721Item(item.itemType) && balance === 0n)
      ) {
        throw approved.error
      }
      // An ERC721 approved by id is approved by whoever holds it, and a transfer
      // clears that approval. For a token the owner does not hold it is someone
      // else's, such as the seller's of a listing filled in the same batch as a
      // bid for the token, so only an approval of the collection counts.
      const isOtherOwnersApproval =
        isErc721Item(item.itemType) &&
        balance === 0n &&
        "amount" in approved &&
        approved.amount !== MAX_INT
      const approvedAmount =
        "error" in approved || isOtherOwnersApproval ? 0n : approved.amount

      return {
        token: item.token,
        identifierOrCriteria: criteria?.identifier ?? item.identifierOrCriteria,
        balance,
        approvedAmount,
        itemType: item.itemType,
      }
    }),
  )
}

export const getInsufficientBalanceAndApprovalAmounts = ({
  balancesAndApprovals,
  tokenAndIdentifierAmounts,
  operator,
}: {
  balancesAndApprovals: BalancesAndApprovals
  tokenAndIdentifierAmounts: ReturnType<
    typeof getSummedTokenAndIdentifierAmounts
  >
  operator: Address
}): {
  insufficientBalances: InsufficientBalances
  insufficientApprovals: InsufficientApprovals
} => {
  const tokenAndIdentifierAndAmountNeeded = [
    ...Object.entries(tokenAndIdentifierAmounts).map(
      ([token, identifierToAmount]) =>
        Object.entries(identifierToAmount).map(
          ([identifierOrCriteria, amountNeeded]) =>
            [token, identifierOrCriteria, amountNeeded] as const,
        ),
    ),
  ].flat()

  const filterBalancesOrApprovals = (
    filterKey: "balance" | "approvedAmount",
  ): InsufficientBalances =>
    tokenAndIdentifierAndAmountNeeded
      .filter(
        ([token, identifierOrCriteria, amountNeeded]) =>
          findBalanceAndApproval(
            balancesAndApprovals,
            token,
            identifierOrCriteria,
          )[filterKey] < amountNeeded,
      )
      .map(([token, identifierOrCriteria, amount]) => {
        const balanceAndApproval = findBalanceAndApproval(
          balancesAndApprovals,
          token,
          identifierOrCriteria,
        )

        return {
          // Report the address as the order carried it, not as the summation
          // keyed it. `token` here is a key from getSummedTokenAndIdentifierAmounts,
          // which lowercases so that two casings of one address sum into a
          // single bucket. That key is an internal grouping detail; it reaches
          // callers through InsufficientApprovals -> ApprovalAction.token, so
          // using it here silently lowercased every approval action's token and
          // broke consumers comparing against a checksummed address.
          token: balanceAndApproval.token,
          identifierOrCriteria: BigInt(identifierOrCriteria),
          requiredAmount: amount,
          amountHave: balanceAndApproval[filterKey],
          itemType: balanceAndApproval.itemType,
        }
      })

  const mapToApproval = (
    insufficientBalance: InsufficientBalances[number],
  ): InsufficientApprovals[number] => ({
    token: insufficientBalance.token,
    identifierOrCriteria: insufficientBalance.identifierOrCriteria,
    approvedAmount: insufficientBalance.amountHave,
    requiredApprovedAmount: insufficientBalance.requiredAmount,
    itemType: insufficientBalance.itemType,
    operator,
  })

  const [insufficientBalances, insufficientApprovals] = [
    filterBalancesOrApprovals("balance"),
    filterBalancesOrApprovals("approvedAmount").map(mapToApproval),
  ]

  return {
    insufficientBalances,
    insufficientApprovals,
  }
}

/**
 * 1. The offerer should have sufficient balance of all offered items.
 * 2. If the order uses no conduit, the offerer should have sufficient approvals set
 *    for the Seaport contract for all offered ERC20, ERC721, and ERC1155 items.
 * 3. If the order uses a conduit, the offerer should have sufficient approvals set
 *    for that conduit for all offered ERC20, ERC721, and ERC1155 items.
 */
export const validateOfferBalancesAndApprovals = ({
  offer,
  criterias,
  balancesAndApprovals,
  timeBasedItemParams,
  throwOnInsufficientBalances = true,
  throwOnInsufficientApprovals,
  operator,
}: {
  balancesAndApprovals: BalancesAndApprovals
  timeBasedItemParams?: TimeBasedItemParams
  throwOnInsufficientBalances?: boolean
  throwOnInsufficientApprovals?: boolean
  operator: Address
} & Pick<OrderParameters, "offer"> & {
    criterias: InputCriteria[]
  }): InsufficientApprovals => {
  const { insufficientBalances, insufficientApprovals } =
    getInsufficientBalanceAndApprovalAmounts({
      balancesAndApprovals,
      tokenAndIdentifierAmounts: getSummedTokenAndIdentifierAmounts({
        items: offer,
        criterias,
        timeBasedItemParams: timeBasedItemParams
          ? { ...timeBasedItemParams, isConsiderationItem: false }
          : undefined,
      }),
      operator,
    })

  if (throwOnInsufficientBalances && insufficientBalances.length > 0) {
    throw new SeaportError(
      "OFFERER_INSUFFICIENT_BALANCE",
      "The offerer does not have the amount needed to create or fulfill.",
    )
  }

  if (throwOnInsufficientApprovals && insufficientApprovals.length > 0) {
    throw new SeaportError(
      "OFFERER_INSUFFICIENT_APPROVAL",
      "The offerer does not have the sufficient approvals.",
    )
  }

  return insufficientApprovals
}

/**
 * When fulfilling a basic order, the following requirements need to be checked to ensure that the order will be fulfillable:
 * 1. Offer checks need to be performed to ensure that the offerer still has sufficient balance and approvals
 * 2. The fulfiller should have sufficient balance of all consideration items except for those with an
 *    item type that matches the order's offered item type — by way of example, if the fulfilled order offers
 *    an ERC20 item and requires an ERC721 item to the offerer and the same ERC20 item to another recipient,
 *    the fulfiller needs to own the ERC721 item but does not need to own the ERC20 item as it will be sourced from the offerer.
 * 3. If the fulfiller uses no conduit, they need to have sufficient approvals set for the
 *    Seaport contract for all ERC20, ERC721, and ERC1155 consideration items on the fulfilled order except
 *    for ERC20 items with an item type that matches the order's offered item type.
 * 4. If the fulfiller uses a conduit, they need to have sufficient approvals set for that
 *    conduit for all ERC20, ERC721, and ERC1155 consideration items on the fulfilled order
 *    except for ERC20 items with an item type that matches the order's offered item type.
 * 5. If the fulfilled order specifies Ether (or other native tokens) as consideration items, the fulfiller must
 *    be able to supply the sum total of those items as msg.value.
 *
 * @returns the approvals the fulfiller still needs
 */
export const validateBasicFulfillBalancesAndApprovals = ({
  offer,
  consideration,
  offererBalancesAndApprovals,
  fulfillerBalancesAndApprovals,
  timeBasedItemParams,
  offererOperator,
  fulfillerOperator,
}: {
  offererBalancesAndApprovals: BalancesAndApprovals
  fulfillerBalancesAndApprovals: BalancesAndApprovals
  timeBasedItemParams: TimeBasedItemParams
  offererOperator: Address
  fulfillerOperator: Address
} & Pick<OrderParameters, "offer" | "consideration">) => {
  validateOfferBalancesAndApprovals({
    offer,
    criterias: [],
    balancesAndApprovals: offererBalancesAndApprovals,
    timeBasedItemParams,
    throwOnInsufficientApprovals: true,
    operator: offererOperator,
  })

  const considerationWithoutOfferItemType = consideration.filter(
    item => item.itemType !== offer[0].itemType,
  )

  const { insufficientBalances, insufficientApprovals } =
    getInsufficientBalanceAndApprovalAmounts({
      balancesAndApprovals: fulfillerBalancesAndApprovals,
      tokenAndIdentifierAmounts: getSummedTokenAndIdentifierAmounts({
        items: considerationWithoutOfferItemType,
        criterias: [],
        timeBasedItemParams: {
          ...timeBasedItemParams,
          isConsiderationItem: true,
        },
      }),
      operator: fulfillerOperator,
    })

  if (insufficientBalances.length > 0) {
    throw new SeaportError(
      "FULFILLER_INSUFFICIENT_BALANCE",
      "The fulfiller does not have the balances needed to fulfill.",
    )
  }

  return insufficientApprovals
}

/**
 * Check the fulfiller can cover a whole batch, not just each order in it.
 *
 * `fulfillOrders` validates every order against the same un-decremented
 * balances, so a fulfiller who can afford each order individually but not all
 * of them together was handed a transaction that cannot succeed, with no error.
 *
 * What the batch pays the fulfiller is credited, because it is load-bearing:
 * accepting a bid means its ERC20 fee items sit in the consideration the
 * fulfiller owes while being funded by the bid's own ERC20 offer. Seaport
 * transfers every offer item in the batch before it collects any consideration,
 * so the credit is batch-wide, as it is in the per-order check; this one adds
 * up what every order owes.
 *
 * Every token Seaport transfers from the fulfiller is covered: an ERC20, and an
 * ERC721 or ERC1155 the fulfiller sells to more than one bid. Native balances
 * are not, as they cannot be checked without modelling gas, and an over-strict
 * check here would block a working batch, which is worse than the silence it
 * replaces. A token with no entry is skipped for the same reason.
 */
export const validateCumulativeFulfillerBalances = ({
  requiredAmounts,
  receivedAmounts,
  fulfillerBalancesAndApprovals,
}: {
  requiredAmounts: Record<string, Record<string, bigint>>
  receivedAmounts: Record<string, Record<string, bigint>>
  fulfillerBalancesAndApprovals: BalancesAndApprovals
}) => {
  for (const [token, identifierToAmount] of Object.entries(requiredAmounts)) {
    for (const [identifierOrCriteria, required] of Object.entries(
      identifierToAmount,
    )) {
      const balanceAndApproval = fulfillerBalancesAndApprovals.find(
        entry =>
          entry.token.toLowerCase() === token.toLowerCase() &&
          entry.identifierOrCriteria === BigInt(identifierOrCriteria),
      )
      if (
        !balanceAndApproval ||
        balanceAndApproval.itemType === ItemType.NATIVE
      ) {
        continue
      }
      const received = receivedAmounts[token]?.[identifierOrCriteria] ?? 0n
      if (balanceAndApproval.balance + received < required) {
        throw new SeaportError(
          "FULFILLER_INSUFFICIENT_BALANCE",
          "The fulfiller does not have the balances needed to fulfill.",
        )
      }
    }
  }
}

/**
 * Check each offerer can cover all of their orders in a batch together, not
 * just each order on its own.
 *
 * Every order's offer is checked against its offerer's balance and approval as
 * they stand, so two bids of 10 from an offerer holding 15 each pass, and the
 * batch reverts when Seaport transfers the 20 they offer between them. The same
 * goes for an allowance: approving the exact amount of each bid leaves one
 * allowance the size of the last bid, not the sum.
 *
 * A balance is one per offerer, whichever operator moves it, so it is checked
 * against everything the offerer offers in the batch. An approval is one per
 * offerer and operator, so it is checked against what goes through that
 * operator only: orders on two conduits draw on one balance but two approvals.
 *
 * Leave out entries Seaport will skip (see `getEntriesSeaportFills`), such as
 * the same listing passed twice: every entry passed in is counted in full.
 */
export const validateCumulativeOffererBalancesAndApprovals = (
  orders: {
    offerer: Address
    operator: Address
    offeredAmounts: Record<string, Record<string, bigint>>
    balancesAndApprovals: BalancesAndApprovals
  }[],
) => {
  type Group = {
    operator: Address
    offeredAmounts: Record<string, Record<string, bigint>>
    balancesAndApprovals: BalancesAndApprovals
  }

  const addTo = (
    groups: Map<string, Group>,
    key: string,
    order: (typeof orders)[number],
  ) => {
    const group = groups.get(key) ?? {
      operator: order.operator,
      offeredAmounts: {},
      balancesAndApprovals: [],
    }
    group.balancesAndApprovals.push(...order.balancesAndApprovals)
    groups.set(key, group)

    for (const [token, identifierToAmount] of Object.entries(
      order.offeredAmounts,
    )) {
      for (const [identifier, amount] of Object.entries(identifierToAmount)) {
        group.offeredAmounts[token] ??= {}
        group.offeredAmounts[token][identifier] =
          (group.offeredAmounts[token][identifier] ?? 0n) + amount
      }
    }
  }

  const byOfferer = new Map<string, Group>()
  const byOffererAndOperator = new Map<string, Group>()

  for (const order of orders) {
    const offerer = order.offerer.toLowerCase()
    addTo(byOfferer, offerer, order)
    addTo(
      byOffererAndOperator,
      `${offerer}-${order.operator.toLowerCase()}`,
      order,
    )
  }

  const insufficient = ({
    offeredAmounts,
    balancesAndApprovals,
    operator,
  }: Group) =>
    getInsufficientBalanceAndApprovalAmounts({
      balancesAndApprovals,
      tokenAndIdentifierAmounts: offeredAmounts,
      operator,
    })

  for (const group of byOfferer.values()) {
    if (insufficient(group).insufficientBalances.length > 0) {
      throw new SeaportError(
        "OFFERER_INSUFFICIENT_BALANCE",
        "The offerer does not have the amount needed to create or fulfill.",
      )
    }
  }

  for (const group of byOffererAndOperator.values()) {
    if (insufficient(group).insufficientApprovals.length > 0) {
      throw new SeaportError(
        "OFFERER_INSUFFICIENT_APPROVAL",
        "The offerer does not have the sufficient approvals.",
      )
    }
  }
}

/**
 * When fulfilling a standard order, the following requirements need to be checked to ensure that the order will be fulfillable:
 * 1. Offer checks need to be performed to ensure that the offerer still has sufficient balance and approvals
 * 2. The fulfiller should have sufficient balance of all consideration items after receiving all offered items
 *    — by way of example, if the fulfilled order offers an ERC20 item and requires an ERC721 item to the offerer
 *    and the same ERC20 item to another recipient with an amount less than or equal to the offered amount,
 *    the fulfiller does not need to own the ERC20 item as it will first be received from the offerer.
 * 3. If the fulfiller uses no conduit, they need to have sufficient approvals set for the
 *    Seaport contract for all ERC20, ERC721, and ERC1155 consideration items on the fulfilled order.
 * 4. If the fulfiller uses a conduit, they need to have sufficient approvals set for that
 *    conduit for all ERC20, ERC721, and ERC1155 consideration items on the fulfilled order.
 * 5. If the fulfilled order specifies Ether (or other native tokens) as consideration items, the fulfiller must
 *    be able to supply the sum total of those items as msg.value.
 *
 * @returns the approvals the fulfiller still needs
 */
export const validateStandardFulfillBalancesAndApprovals = ({
  offer,
  consideration,
  offerCriteria,
  considerationCriteria,
  offererBalancesAndApprovals,
  fulfillerBalancesAndApprovals,
  timeBasedItemParams,
  offererOperator,
  fulfillerOperator,
  offerItemsGoToFulfiller = true,
  orderType,
}: Pick<OrderParameters, "offer" | "consideration" | "orderType"> & {
  offerCriteria: InputCriteria[]
  considerationCriteria: InputCriteria[]
  offererBalancesAndApprovals: BalancesAndApprovals
  fulfillerBalancesAndApprovals: BalancesAndApprovals
  timeBasedItemParams: TimeBasedItemParams
  offererOperator: Address
  fulfillerOperator: Address
  offerItemsGoToFulfiller?: boolean
}) => {
  // A contract offerer can mint or fetch its items while Seaport fills the
  // order, so what it holds and approves beforehand decides nothing.
  if (orderType !== OrderType.CONTRACT) {
    validateOfferBalancesAndApprovals({
      offer,
      criterias: offerCriteria,
      balancesAndApprovals: offererBalancesAndApprovals,
      timeBasedItemParams,
      throwOnInsufficientApprovals: true,
      operator: offererOperator,
    })
  }

  // Requirement 2 above only holds while the offered items land with the
  // fulfiller. When they are forwarded to someone else, the fulfiller never
  // receives them and has to cover every consideration item out of what they
  // already hold, so crediting the offer here would clear a fulfillment that
  // reverts on transfer.
  const fulfillerBalancesAndApprovalsAfterReceivingOfferedItems =
    offerItemsGoToFulfiller
      ? addToExistingBalances({
          items: offer,
          criterias: offerCriteria,
          balancesAndApprovals: fulfillerBalancesAndApprovals,
          timeBasedItemParams,
        })
      : fulfillerBalancesAndApprovals

  const { insufficientBalances, insufficientApprovals } =
    getInsufficientBalanceAndApprovalAmounts({
      balancesAndApprovals:
        fulfillerBalancesAndApprovalsAfterReceivingOfferedItems,
      tokenAndIdentifierAmounts: getSummedTokenAndIdentifierAmounts({
        items: consideration,
        criterias: considerationCriteria,
        timeBasedItemParams: {
          ...timeBasedItemParams,
          isConsiderationItem: true,
        },
      }),
      operator: fulfillerOperator,
    })

  if (insufficientBalances.length > 0) {
    throw new SeaportError(
      "FULFILLER_INSUFFICIENT_BALANCE",
      "The fulfiller does not have the balances needed to fulfill.",
    )
  }

  return insufficientApprovals
}

const addToExistingBalances = ({
  items,
  criterias,
  timeBasedItemParams,
  balancesAndApprovals,
}: {
  items: Item[]
  criterias: InputCriteria[]
  timeBasedItemParams: TimeBasedItemParams
  balancesAndApprovals: BalancesAndApprovals
}) => {
  const summedItemAmounts = getSummedTokenAndIdentifierAmounts({
    items,
    criterias,
    timeBasedItemParams: { ...timeBasedItemParams, isConsiderationItem: false },
  })

  // Deep clone existing balances
  const balancesAndApprovalsAfterReceivingItems = balancesAndApprovals.map(
    item => ({ ...item }),
  )

  // Add each summed item amount to the existing balances as we may want to check balances after receiving all items
  Object.entries(summedItemAmounts).forEach(
    ([token, identifierOrCriteriaToAmount]) =>
      Object.entries(identifierOrCriteriaToAmount).forEach(
        ([identifierOrCriteria, amount]) => {
          const balanceAndApproval = findBalanceAndApproval(
            balancesAndApprovalsAfterReceivingItems,
            token,
            identifierOrCriteria,
          )

          const balanceAndApprovalIndex =
            balancesAndApprovalsAfterReceivingItems.indexOf(balanceAndApproval)

          balancesAndApprovalsAfterReceivingItems[
            balanceAndApprovalIndex
          ].balance =
            balancesAndApprovalsAfterReceivingItems[balanceAndApprovalIndex]
              .balance + amount
        },
      ),
  )

  return balancesAndApprovalsAfterReceivingItems
}
