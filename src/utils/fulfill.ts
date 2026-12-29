import {
  type AbiStateMutability,
  type Address,
  type ContractFunctionName,
  type ContractFunctionReturnType,
  type Hash,
  type Hex,
  isAddressEqual,
  size,
  zeroAddress,
} from "viem"
import { seaportAbi } from "../abi"
import { BasicOrderRouteType, ItemType, OrderType } from "../constants"
import { SeaportError } from "../errors"
import type {
  AccountOption,
  AdvancedOrder,
  ConsiderationItem,
  ExchangeAction,
  FulfillmentComponent,
  InputCriteria,
  Order,
  OrderParameters,
  OrderStatus,
  OrderUseCase,
  OrderWithCounter,
  TipInputItem,
  TransactionOverrides,
} from "../types"
import { getApprovalActions, getApprovalDedupKey } from "./approval"
import {
  type BalancesAndApprovals,
  getInsufficientBalanceAndApprovalAmounts,
  type InsufficientApprovals,
  validateBasicFulfillBalancesAndApprovals,
  validateCumulativeFulfillerBalances,
  validateCumulativeOffererBalancesAndApprovals,
  validateStandardFulfillBalancesAndApprovals,
} from "./balanceAndApprovalCheck"
import { generateCriteriaResolvers, getItemToCriteriaMap } from "./criteria"
import { gcd } from "./gcd"
import {
  getMaximumSizeForOrder,
  getSummedTokenAndIdentifierAmounts,
  isCriteriaItem,
  isCurrencyItem,
  isErc721Item,
  isNativeCurrencyItem,
  type TimeBasedItemParams,
} from "./item"
import {
  areAllCurrenciesSame,
  mapInputItemToOfferItem,
  mapOrderAmountsFromFilledStatus,
  mapOrderAmountsFromUnitsToFill,
  mapTipAmountsFromFilledStatus,
  mapTipAmountsFromUnitsToFill,
  totalItemsAmount,
} from "./order"
import {
  type Clients,
  executeAllActions,
  executeApprovals,
  getTransactionMethods,
} from "./usecase"

/**
 * The native amount the order needs as msg.value, unless the caller set
 * `value` themselves (for example to send extra for a zone that takes it).
 * Seaport refunds any excess to the caller.
 */
const withNativeValue = (
  overrides: TransactionOverrides | undefined,
  totalNativeAmount: bigint | undefined,
): TransactionOverrides => ({
  ...overrides,
  value: overrides?.value ?? totalNativeAmount ?? 0n,
})

export type SeaportFunctionResult<
  F extends ContractFunctionName<typeof seaportAbi>,
> = ContractFunctionReturnType<typeof seaportAbi, AbiStateMutability, F>

type SeaportTarget = {
  clients: Clients
  account?: AccountOption
  seaportAddress: Address
}

/**
 * We should use basic fulfill order if the order adheres to the following criteria:
 * 1. The order should not be partially filled.
 * 2. The order only contains a single offer item and contains at least one consideration item
 * 3. The order does not offer an item with Ether (or other native tokens) as its item type.
 * 4. The order only contains a single ERC721 or ERC1155 item and that item is not criteria-based
 * 5. All other items have the same Native or ERC20 item type and token
 * 6. All items have the same startAmount and endAmount
 * 7. First consideration item must contain the offerer as the recipient
 * 8. If the order has multiple consideration items and all consideration items other than the
 *    first consideration item have the same item type as the offered item, the offered item
 *    amount is not less than the sum of all consideration item amounts excluding the
 *    first consideration item amount
 * 9. The token on native currency items needs to be set to the null address and the identifier on
 *    currencies needs to be zero, and the amounts on the 721 item need to be 1
 */
export const shouldUseBasicFulfill = (
  { offer, consideration, offerer, orderType }: OrderParameters,
  totalFilled: OrderStatus["totalFilled"],
  tips: ConsiderationItem[] = [],
) => {
  // 0. Basic orders encode the order type in two bits of basicOrderType, so
  // only the four standard types fit. A contract order (4) would be read as
  // a different route and type.
  if (orderType > OrderType.PARTIAL_RESTRICTED) {
    return false
  }

  // 1. The order must not be partially filled
  if (totalFilled !== 0n) {
    return false
  }

  // 2. Must be single offer and at least one consideration
  if (offer.length !== 1 || consideration.length === 0) {
    return false
  }

  // Tips are passed to Seaport as additional recipients on the basic order, so
  // they have to satisfy the same constraints as the order's own consideration.
  const considerationIncludingTips = [...consideration, ...tips]

  const allItems = [...offer, ...considerationIncludingTips]

  const nfts = allItems.filter(({ itemType }) =>
    [ItemType.ERC721, ItemType.ERC1155].includes(itemType),
  )

  const nftsWithCriteria = allItems.filter(({ itemType }) =>
    isCriteriaItem(itemType),
  )

  const offersNativeCurrency = isNativeCurrencyItem(offer[0])

  // 3. The order does not offer an item with Ether (or other native tokens) as its item type.
  if (offersNativeCurrency) {
    return false
  }

  // 4. The order only contains a single ERC721 or ERC1155 item and that item is not criteria-based
  if (nfts.length !== 1 || nftsWithCriteria.length !== 0) {
    return false
  }

  // 5. All currencies need to have the same address and item type (Native, ERC20)
  if (
    !areAllCurrenciesSame({
      offer,
      consideration: considerationIncludingTips,
    })
  ) {
    return false
  }

  // 6. All individual items need to have the same startAmount and endAmount
  const differentStartAndEndAmount = allItems.some(
    ({ startAmount, endAmount }) => startAmount !== endAmount,
  )

  if (differentStartAndEndAmount) {
    return false
  }

  const [firstConsideration, ...restConsideration] = considerationIncludingTips

  // BasicOrderParameters can only encode the supported offer/first
  // consideration type pairs. An ERC20 bid, for example, must put the NFT
  // first, not an ERC20 rebate.
  if (
    offerAndConsiderationFulfillmentMapping[offer[0].itemType]?.[
      firstConsideration.itemType
    ] === undefined
  ) {
    return false
  }

  // 7. First consideration item must contain the offerer as the recipient
  const firstConsiderationRecipientIsNotOfferer = !isAddressEqual(
    firstConsideration.recipient,
    offerer,
  )

  if (firstConsiderationRecipientIsNotOfferer) {
    return false
  }

  // 8. If the order has multiple consideration items and all consideration items other than the
  // first consideration item have the same item type as the offered item, the offered item
  // amount is not less than the sum of all consideration item amounts excluding the
  // first consideration item amount
  if (
    considerationIncludingTips.length > 1 &&
    restConsideration.every(item => item.itemType === offer[0].itemType) &&
    totalItemsAmount(restConsideration).endAmount > offer[0].endAmount
  ) {
    return false
  }

  const currencies = allItems.filter(isCurrencyItem)

  //  9. The token on native currency items needs to be set to the null address and the identifier on
  //  currencies needs to be zero, and the amounts on the 721 item need to be 1
  const nativeCurrencyIsZeroAddress = currencies
    .filter(({ itemType }) => itemType === ItemType.NATIVE)
    .every(({ token }) => isAddressEqual(token, zeroAddress))

  const currencyIdentifiersAreZero = currencies.every(
    ({ identifierOrCriteria }) => identifierOrCriteria === 0n,
  )

  const erc721sAreSingleAmount = nfts
    .filter(({ itemType }) => itemType === ItemType.ERC721)
    .every(({ endAmount }) => endAmount === 1n)

  return (
    nativeCurrencyIsZeroAddress &&
    currencyIdentifiersAreZero &&
    erc721sAreSingleAmount
  )
}

const offerAndConsiderationFulfillmentMapping: {
  [_key in ItemType]?: { [_key in ItemType]?: BasicOrderRouteType }
} = {
  [ItemType.ERC20]: {
    [ItemType.ERC721]: BasicOrderRouteType.ERC721_TO_ERC20,
    [ItemType.ERC1155]: BasicOrderRouteType.ERC1155_TO_ERC20,
  },
  [ItemType.ERC721]: {
    [ItemType.NATIVE]: BasicOrderRouteType.ETH_TO_ERC721,
    [ItemType.ERC20]: BasicOrderRouteType.ERC20_TO_ERC721,
  },
  [ItemType.ERC1155]: {
    [ItemType.NATIVE]: BasicOrderRouteType.ETH_TO_ERC1155,
    [ItemType.ERC20]: BasicOrderRouteType.ERC20_TO_ERC1155,
  },
} as const

export function fulfillBasicOrder(
  {
    order,
    clients,
    account,
    seaportAddress,
    offererBalancesAndApprovals,
    fulfillerBalancesAndApprovals,
    timeBasedItemParams,
    offererOperator,
    fulfillerOperator,
    tips = [],
    conduitKey,
    domain,
    overrides,
  }: SeaportTarget & {
    order: Order
    offererBalancesAndApprovals: BalancesAndApprovals
    fulfillerBalancesAndApprovals: BalancesAndApprovals
    timeBasedItemParams: TimeBasedItemParams
    offererOperator: Address
    fulfillerOperator: Address
    tips?: ConsiderationItem[]
    conduitKey: Hex
    domain?: string
    overrides?: TransactionOverrides
  },
  exactApproval: boolean,
): OrderUseCase<ExchangeAction<boolean>> {
  const { offer, consideration } = order.parameters
  const considerationIncludingTips = [...consideration, ...tips]

  const offerItem = offer[0]
  const [forOfferer, ...forAdditionalRecipients] = considerationIncludingTips

  const basicOrderRouteType =
    offerAndConsiderationFulfillmentMapping[offerItem.itemType]?.[
      forOfferer.itemType
    ]

  if (basicOrderRouteType === undefined) {
    throw new SeaportError(
      "INVALID_BASIC_ORDER",
      "Order parameters did not result in a valid basic fulfillment",
    )
  }

  const additionalRecipients = forAdditionalRecipients.map(
    ({ startAmount, recipient }) => ({ amount: startAmount, recipient }),
  )

  const considerationWithoutOfferItemType = considerationIncludingTips.filter(
    item => item.itemType !== offer[0].itemType,
  )

  const totalNativeAmount = getSummedTokenAndIdentifierAmounts({
    items: considerationWithoutOfferItemType,
    criterias: [],
    timeBasedItemParams: {
      ...timeBasedItemParams,
      isConsiderationItem: true,
    },
  })[zeroAddress]?.["0"]

  const insufficientApprovals = validateBasicFulfillBalancesAndApprovals({
    offer,
    consideration: considerationIncludingTips,
    offererBalancesAndApprovals,
    fulfillerBalancesAndApprovals,
    timeBasedItemParams,
    offererOperator,
    fulfillerOperator,
  })

  const basicOrderParameters = {
    offerer: order.parameters.offerer,
    offererConduitKey: order.parameters.conduitKey,
    zone: order.parameters.zone,
    //  Note the use of a "basicOrderType" enum;
    //  this represents both the usual order type as well as the "route"
    //  of the basic order (a simple derivation function for the basic order
    //  type is `basicOrderType = orderType + (4 * basicOrderRoute)`.)
    basicOrderType: order.parameters.orderType + 4 * basicOrderRouteType,
    offerToken: offerItem.token,
    offerIdentifier: offerItem.identifierOrCriteria,
    offerAmount: offerItem.endAmount,
    considerationToken: forOfferer.token,
    considerationIdentifier: forOfferer.identifierOrCriteria,
    considerationAmount: forOfferer.endAmount,
    startTime: order.parameters.startTime,
    endTime: order.parameters.endTime,
    salt: order.parameters.salt,
    totalOriginalAdditionalRecipients: BigInt(
      order.parameters.consideration.length - 1,
    ),
    signature: order.signature,
    fulfillerConduitKey: conduitKey,
    additionalRecipients,
    zoneHash: order.parameters.zoneHash,
  }

  const approvalActions = getApprovalActions(
    insufficientApprovals,
    exactApproval,
    clients,
    account,
  )

  const exchangeAction = {
    type: "exchange",
    transactionMethods: getTransactionMethods({
      clients,
      account,
      address: seaportAddress,
      abi: seaportAbi,
      functionName: "fulfillBasicOrder",
      args: [basicOrderParameters],
      domain,
      overrides: withNativeValue(overrides, totalNativeAmount),
    }),
  } as const

  const actions = [...approvalActions, exchangeAction] as const

  return {
    actions,
    executeAllActions: options =>
      executeAllActions(
        actions,
        clients.publicClient,
        options,
      ) as Promise<Hash>,
    executeApprovals: options =>
      executeApprovals(actions, clients.publicClient, options),
  }
}

export function fulfillStandardOrder(
  {
    order,
    unitsToFill,
    totalSize,
    totalFilled,
    offerCriteria,
    considerationCriteria,
    tips = [],
    extraData,
    clients,
    account,
    seaportAddress,
    offererBalancesAndApprovals,
    fulfillerBalancesAndApprovals,
    offererOperator,
    fulfillerOperator,
    timeBasedItemParams,
    conduitKey,
    recipientAddress,
    fulfillerAddress,
    domain,
    overrides,
  }: SeaportTarget & {
    order: Order
    unitsToFill?: bigint
    totalFilled: bigint
    totalSize: bigint
    offerCriteria: InputCriteria[]
    considerationCriteria: InputCriteria[]
    tips?: ConsiderationItem[]
    extraData?: Hex
    offererBalancesAndApprovals: BalancesAndApprovals
    fulfillerBalancesAndApprovals: BalancesAndApprovals
    offererOperator: Address
    fulfillerOperator: Address
    conduitKey: Hex
    recipientAddress: Address
    fulfillerAddress: Address
    timeBasedItemParams: TimeBasedItemParams
    domain?: string
    overrides?: TransactionOverrides
  },
  exactApproval: boolean,
): OrderUseCase<ExchangeAction<boolean>> {
  assertNoCriteriaTips(tips)

  if (unitsToFill) {
    unitsToFill = clampUnitsToRemaining(unitsToFill, { totalFilled, totalSize })
  }

  // If we are supplying units to fill, we adjust the order by the minimum of the amount to fill and
  // the remaining order left to be fulfilled
  const orderWithAdjustedFills = unitsToFill
    ? mapOrderAmountsFromUnitsToFill(order, {
        unitsToFill,
        totalSize,
      })
    : // Else, we adjust the order by the remaining order left to be fulfilled
      mapOrderAmountsFromFilledStatus(order, {
        totalFilled,
        totalSize,
      })

  let adjustedTips: ConsiderationItem[] = []

  if (tips.length > 0) {
    if (unitsToFill) {
      // mapOrderAmountsFromUnitsToFill resolves a totalSize of 0 (an order
      // that hasn't been partially filled yet) to the order's own maximum
      // size internally; tips must be scaled by that same resolved value,
      // or a raw totalSize of 0 passed straight through divides by zero.
      const resolvedTotalSize =
        totalSize === 0n ? getMaximumSizeForOrder(order) : totalSize
      adjustedTips = mapTipAmountsFromUnitsToFill(
        tips,
        unitsToFill,
        resolvedTotalSize,
      )
    } else {
      // mapTipAmountsFromFilledStatus already treats totalSize === 0n as
      // "leave unscaled", matching mapOrderAmountsFromFilledStatus above -
      // no resolution needed here.
      adjustedTips = mapTipAmountsFromFilledStatus(tips, totalFilled, totalSize)
    }
  }

  const {
    parameters: { offer, consideration },
  } = orderWithAdjustedFills

  const considerationIncludingTips = [...consideration, ...adjustedTips]

  assertOneTokenPerErc721Transfer({
    order,
    orderToFill: orderWithAdjustedFills,
    tips,
    tipsToFill: adjustedTips,
  })

  const offerCriteriaItems = offer.filter(({ itemType }) =>
    isCriteriaItem(itemType),
  )

  const considerationCriteriaItems = considerationIncludingTips.filter(
    ({ itemType }) => isCriteriaItem(itemType),
  )

  const hasCriteriaItems =
    offerCriteriaItems.length > 0 || considerationCriteriaItems.length > 0

  if (
    offerCriteriaItems.length !== offerCriteria.length ||
    considerationCriteriaItems.length !== considerationCriteria.length
  ) {
    throw new SeaportError(
      "MISSING_CRITERIA",
      "You must supply the appropriate criterias for criteria based items",
    )
  }

  const totalNativeAmount = getSummedTokenAndIdentifierAmounts({
    items: considerationIncludingTips,
    criterias: considerationCriteria,
    timeBasedItemParams: {
      ...timeBasedItemParams,
      isConsiderationItem: true,
    },
  })[zeroAddress]?.["0"]

  const insufficientApprovals = validateStandardFulfillBalancesAndApprovals({
    orderType: order.parameters.orderType,
    offer,
    consideration: considerationIncludingTips,
    offerCriteria,
    considerationCriteria,
    offererBalancesAndApprovals,
    fulfillerBalancesAndApprovals,
    timeBasedItemParams,
    offererOperator,
    fulfillerOperator,
    offerItemsGoToFulfiller: offerItemsLandWithFulfiller(
      recipientAddress,
      fulfillerAddress,
    ),
  })

  const approvalActions = getApprovalActions(
    insufficientApprovals,
    exactApproval,
    clients,
    account,
  )

  const isGift = !offerItemsLandWithFulfiller(
    recipientAddress,
    fulfillerAddress,
  )

  const useAdvanced =
    Boolean(unitsToFill) ||
    hasCriteriaItems ||
    isGift ||
    hasExtraData(extraData)

  const orderAccountingForTips: Order = {
    ...order,
    parameters: {
      ...order.parameters,
      consideration: [...order.parameters.consideration, ...tips],
      totalOriginalConsiderationItems: BigInt(consideration.length),
    },
  }

  const transactionOptions = {
    clients,
    account,
    address: seaportAddress,
    abi: seaportAbi,
    domain,
    overrides: withNativeValue(overrides, totalNativeAmount),
  }

  const { numerator, denominator } = getAdvancedOrderNumeratorDenominator(
    order,
    unitsToFill,
  )

  const exchangeAction = {
    type: "exchange",
    transactionMethods: useAdvanced
      ? getTransactionMethods({
          ...transactionOptions,
          functionName: "fulfillAdvancedOrder",
          args: [
            {
              ...orderAccountingForTips,
              numerator,
              denominator,
              extraData: extraData ?? "0x",
            },
            hasCriteriaItems
              ? generateCriteriaResolvers({
                  orders: [order],
                  offerCriterias: [offerCriteria],
                  considerationCriterias: [considerationCriteria],
                })
              : [],
            conduitKey,
            recipientAddress,
          ],
        })
      : getTransactionMethods({
          ...transactionOptions,
          functionName: "fulfillOrder",
          args: [orderAccountingForTips, conduitKey],
        }),
  } as const

  const actions = [...approvalActions, exchangeAction] as const

  return {
    actions,
    executeAllActions: options =>
      executeAllActions(
        actions,
        clients.publicClient,
        options,
      ) as Promise<Hash>,
    executeApprovals: options =>
      executeApprovals(actions, clients.publicClient, options),
  }
}

/**
 * Whether the order's offered items end up with the fulfiller.
 *
 * `recipientAddress` forwards them somewhere else, with the zero address
 * meaning "leave them with the fulfiller". Naming the fulfiller explicitly is
 * the same thing, so it counts as landing with them too.
 */
export function offerItemsLandWithFulfiller(
  recipientAddress: Address | undefined,
  fulfillerAddress: Address,
): boolean {
  return (
    !recipientAddress ||
    isAddressEqual(recipientAddress, zeroAddress) ||
    isAddressEqual(recipientAddress, fulfillerAddress)
  )
}

/**
 * Whether the caller supplied extraData for the order's zone.
 *
 * Only `fulfillAdvancedOrder` carries extraData. `fulfillBasicOrder` and
 * `fulfillOrder` hand the zone an empty value, so a fill with extraData to pass
 * on has to take the advanced route or the bytes are silently dropped.
 */
export function hasExtraData(extraData?: Hex): boolean {
  return extraData !== undefined && size(extraData) > 0
}

export function validateAndSanitizeFromOrderStatus(
  order: Order,
  orderStatus: OrderStatus,
): Order {
  const { isValidated, isCancelled, totalFilled, totalSize } = orderStatus

  if (totalSize > 0n && totalFilled / totalSize === 1n) {
    throw new SeaportError(
      "ORDER_FILLED",
      "The order you are trying to fulfill is already filled",
    )
  }

  if (isCancelled) {
    throw new SeaportError(
      "ORDER_CANCELLED",
      "The order you are trying to fulfill is cancelled",
    )
  }

  if (isValidated) {
    // If the order is already validated, manually wipe the signature off of the order to save gas
    return { parameters: { ...order.parameters }, signature: "0x" }
  }

  return order
}

/**
 * Whether an order can still be filled at all.
 *
 * Mirrors the two rejections in `validateAndSanitizeFromOrderStatus`, which
 * throws so that a single-order fulfill fails loudly. A batch fulfill cannot
 * use that: `fulfillAvailableAdvancedOrders` skips orders it cannot fill and
 * settles the rest, so one stale order in the batch has to be dropped rather
 * than take the whole call down with it.
 */
export function isOrderFulfillable({
  isCancelled,
  totalFilled,
  totalSize,
}: OrderStatus): boolean {
  return !isCancelled && !(totalSize > 0n && totalFilled / totalSize === 1n)
}

/**
 * Whether an order's endTime has already passed at `currentBlockTimestamp`.
 *
 * Seaport only accepts an order while `startTime <= block.timestamp < endTime`,
 * and `fulfillAvailableAdvancedOrders` skips one outside that window just as it
 * skips a cancelled one. Block time only moves forward, so an order that has
 * expired at the latest block is still expired when the fulfillment lands. An
 * order that has not started yet is left alone: it can become active by then.
 */
export function hasOrderExpired(
  { parameters: { endTime } }: Order,
  currentBlockTimestamp: bigint,
): boolean {
  return endTime <= currentBlockTimestamp
}

export type FulfillOrdersMetadata = {
  order: Order
  orderHash: Hex
  unitsToFill?: bigint
  orderStatus: OrderStatus
  offerCriteria: InputCriteria[]
  considerationCriteria: InputCriteria[]
  tips: ConsiderationItem[]
  extraData: Hex
  offererBalancesAndApprovals: BalancesAndApprovals
  offererOperator: Address
}[]

export function fulfillAvailableOrders({
  ordersMetadata,
  clients,
  account,
  seaportAddress,
  fulfillerBalancesAndApprovals,
  fulfillerOperator,
  currentBlockTimestamp,
  ascendingAmountTimestampBuffer,
  conduitKey,
  recipientAddress,
  fulfillerAddress,
  exactApproval,
  domain,
  overrides,
}: SeaportTarget & {
  ordersMetadata: FulfillOrdersMetadata
  fulfillerBalancesAndApprovals: BalancesAndApprovals
  fulfillerOperator: Address
  currentBlockTimestamp: bigint
  ascendingAmountTimestampBuffer: number
  conduitKey: Hex
  recipientAddress: Address
  fulfillerAddress: Address
  exactApproval: boolean
  domain?: string
  overrides?: TransactionOverrides
}): OrderUseCase<
  ExchangeAction<SeaportFunctionResult<"fulfillAvailableAdvancedOrders">>
> {
  ordersMetadata.forEach(({ tips }) => assertNoCriteriaTips(tips))

  // Drop the orders that cannot be filled instead of throwing on the first one.
  // Every array built below is indexed by position in this list, so the
  // fulfillments and criteria resolvers are derived from it too. An expired
  // order is skipped on chain too, so keeping it would only check its offerer's
  // balance and charge the fulfiller for an order that will never settle.
  const sanitizedOrdersMetadata = ordersMetadata
    .filter(
      ({ order, orderStatus }) =>
        isOrderFulfillable(orderStatus) &&
        !hasOrderExpired(order, currentBlockTimestamp),
    )
    .map(orderMetadata => ({
      ...orderMetadata,
      unitsToFill: orderMetadata.unitsToFill
        ? clampUnitsToRemaining(
            orderMetadata.unitsToFill,
            orderMetadata.orderStatus,
          )
        : orderMetadata.unitsToFill,
      order: validateAndSanitizeFromOrderStatus(
        orderMetadata.order,
        orderMetadata.orderStatus,
      ),
    }))

  if (sanitizedOrdersMetadata.length === 0) {
    throw new SeaportError(
      "NO_FULFILLABLE_ORDERS",
      "None of the orders can be fulfilled: every one is already filled, cancelled or expired.",
    )
  }

  const adjustTips = (
    orderMetadata: FulfillOrdersMetadata[number],
  ): ConsiderationItem[] => {
    if (!orderMetadata.tips?.length) {
      return []
    }

    if (orderMetadata.unitsToFill) {
      // mapOrderAmountsFromUnitsToFill (used just below for the order
      // itself) resolves a totalSize of 0 to the order's own maximum size
      // internally; tips must be scaled by that same resolved value, or a
      // raw totalSize of 0 passed straight through divides by zero.
      const resolvedTotalSize =
        orderMetadata.orderStatus.totalSize === 0n
          ? getMaximumSizeForOrder(orderMetadata.order)
          : orderMetadata.orderStatus.totalSize
      return mapTipAmountsFromUnitsToFill(
        orderMetadata.tips,
        orderMetadata.unitsToFill,
        resolvedTotalSize,
      )
    }
    // mapTipAmountsFromFilledStatus already treats totalSize === 0n as
    // "leave unscaled", matching mapOrderAmountsFromFilledStatus below - no
    // resolution needed here.
    return mapTipAmountsFromFilledStatus(
      orderMetadata.tips,
      orderMetadata.orderStatus.totalFilled,
      orderMetadata.orderStatus.totalSize,
    )
  }

  const ordersMetadataWithAdjustedFills = sanitizedOrdersMetadata.map(
    orderMetadata => ({
      ...orderMetadata,
      // If we are supplying units to fill, we adjust the order by the minimum of the amount to fill and
      // the remaining order left to be fulfilled
      order: orderMetadata.unitsToFill
        ? mapOrderAmountsFromUnitsToFill(orderMetadata.order, {
            unitsToFill: orderMetadata.unitsToFill,
            totalSize: orderMetadata.orderStatus.totalSize,
          })
        : // Else, we adjust the order by the remaining order left to be fulfilled
          mapOrderAmountsFromFilledStatus(orderMetadata.order, {
            totalFilled: orderMetadata.orderStatus.totalFilled,
            totalSize: orderMetadata.orderStatus.totalSize,
          }),
      tips: adjustTips(orderMetadata),
    }),
  )

  ordersMetadataWithAdjustedFills.forEach(({ order, tips }, index) =>
    assertOneTokenPerErc721Transfer({
      order: sanitizedOrdersMetadata[index].order,
      orderToFill: order,
      tips: sanitizedOrdersMetadata[index].tips,
      tipsToFill: tips,
    }),
  )

  let totalNativeAmount = 0n
  const totalInsufficientApprovals: InsufficientApprovals = []
  // What the fulfiller owes across the WHOLE batch, per lowercased token and
  // identifier. Each order's own requirement is checked separately below, but
  // an ERC20 approval is one allowance shared by every order in the batch, so
  // the amount to approve is this total rather than any single order's share.
  const cumulativeFulfillerAmounts: Record<string, Record<string, bigint>> = {}
  // What the batch pays the fulfiller, which funds part of what it owes: a
  // bid's ERC20 fee items are consideration the fulfiller owes but are paid out
  // of the bid's own ERC20 offer.
  //
  // Only when the offer actually reaches the fulfiller. `recipientAddress`
  // forwards it elsewhere, and then every consideration item has to come out of
  // what the fulfiller already holds -- the same reasoning the per-order check
  // applies via `offerItemsGoToFulfiller`.
  const offerItemsGoToFulfiller = offerItemsLandWithFulfiller(
    recipientAddress,
    fulfillerAddress,
  )
  const cumulativeReceivedAmounts: Record<string, Record<string, bigint>> = {}
  // What each order offers, for checking every offerer against all of their
  // orders in the batch at once (see validateCumulativeOffererBalancesAndApprovals).
  const offeredByOrder: Parameters<
    typeof validateCumulativeOffererBalancesAndApprovals
  >[0] = []
  const criteriaOffersAndConsiderations = sanitizedOrdersMetadata
    .flatMap(orderMetadata => [
      orderMetadata.order.parameters.offer,
      orderMetadata.order.parameters.consideration,
    ])
    .flat()
    .filter(({ itemType }) => isCriteriaItem(itemType))

  const hasCriteriaItems = criteriaOffersAndConsiderations.length > 0

  const addApprovalIfNeeded = (
    orderInsufficientApprovals: InsufficientApprovals,
  ) => {
    orderInsufficientApprovals.forEach(insufficientApproval => {
      const key = getApprovalDedupKey(insufficientApproval, exactApproval)
      if (
        !totalInsufficientApprovals.some(
          approval => getApprovalDedupKey(approval, exactApproval) === key,
        )
      ) {
        totalInsufficientApprovals.push(insufficientApproval)
      }
    })
  }

  const entriesSeaportFills = getEntriesSeaportFills(sanitizedOrdersMetadata)

  ordersMetadataWithAdjustedFills.forEach(
    (
      {
        order,
        tips,
        offerCriteria,
        considerationCriteria,
        offererBalancesAndApprovals,
        offererOperator,
      },
      index,
    ) => {
      const considerationIncludingTips = [
        ...order.parameters.consideration,
        ...tips,
      ]

      const timeBasedItemParams = {
        startTime: order.parameters.startTime,
        endTime: order.parameters.endTime,
        currentBlockTimestamp,
        ascendingAmountTimestampBuffer,
        isConsiderationItem: true,
      }

      const summedConsideration = getSummedTokenAndIdentifierAmounts({
        items: considerationIncludingTips,
        criterias: considerationCriteria,
        timeBasedItemParams,
      })

      // An entry Seaport skips (see getEntriesSeaportFills) transfers nothing,
      // so it adds nothing to what the fulfiller sends, owes or receives. It is
      // still checked below, as every entry is.
      const seaportFillsEntry = entriesSeaportFills[index]

      if (seaportFillsEntry) {
        totalNativeAmount =
          totalNativeAmount + (summedConsideration[zeroAddress]?.["0"] ?? 0n)

        for (const [token, identifierToAmount] of Object.entries(
          summedConsideration,
        )) {
          for (const [identifier, amount] of Object.entries(
            identifierToAmount,
          )) {
            cumulativeFulfillerAmounts[token] ??= {}
            cumulativeFulfillerAmounts[token][identifier] =
              (cumulativeFulfillerAmounts[token][identifier] ?? 0n) + amount
          }
        }
      }

      const summedOffer = getSummedTokenAndIdentifierAmounts({
        items: order.parameters.offer,
        criterias: offerCriteria,
        timeBasedItemParams: {
          ...timeBasedItemParams,
          isConsiderationItem: false,
        },
      })

      if (
        seaportFillsEntry &&
        order.parameters.orderType !== OrderType.CONTRACT
      ) {
        offeredByOrder.push({
          offerer: order.parameters.offerer,
          operator: offererOperator,
          offeredAmounts: summedOffer,
          balancesAndApprovals: offererBalancesAndApprovals,
        })
      }

      if (seaportFillsEntry && offerItemsGoToFulfiller) {
        for (const [token, identifierToAmount] of Object.entries(summedOffer)) {
          for (const [identifier, amount] of Object.entries(
            identifierToAmount,
          )) {
            cumulativeReceivedAmounts[token] ??= {}
            cumulativeReceivedAmounts[token][identifier] =
              (cumulativeReceivedAmounts[token][identifier] ?? 0n) + amount
          }
        }
      }
    },
  )

  // Seaport transfers every offer item in the batch before it collects any
  // consideration, so what one entry pays the fulfiller can fund another: the
  // proceeds of a bid can pay for a listing, and an NFT bought from a listing
  // can be sold into a bid. Each entry is checked against the fulfiller's
  // balance plus everything the entries Seaport fills pay them. An entry Seaport
  // skips is not in that credit, so it is still credited its own offer.
  const fulfillerBalancesAfterBatchOffers = fulfillerBalancesAndApprovals.map(
    entry => ({
      ...entry,
      balance:
        entry.balance +
        (cumulativeReceivedAmounts[entry.token.toLowerCase()]?.[
          String(entry.identifierOrCriteria)
        ] ?? 0n),
    }),
  )

  ordersMetadataWithAdjustedFills.forEach(
    (
      {
        order,
        tips,
        offerCriteria,
        considerationCriteria,
        offererBalancesAndApprovals,
        offererOperator,
      },
      index,
    ) => {
      const considerationIncludingTips = [
        ...order.parameters.consideration,
        ...tips,
      ]

      const insufficientApprovals = validateStandardFulfillBalancesAndApprovals(
        {
          orderType: order.parameters.orderType,
          offer: order.parameters.offer,
          consideration: considerationIncludingTips,
          offerCriteria,
          considerationCriteria,
          offererBalancesAndApprovals,
          fulfillerBalancesAndApprovals: fulfillerBalancesAfterBatchOffers,
          timeBasedItemParams: {
            startTime: order.parameters.startTime,
            endTime: order.parameters.endTime,
            currentBlockTimestamp,
            ascendingAmountTimestampBuffer,
          },
          offererOperator,
          fulfillerOperator,
          offerItemsGoToFulfiller:
            offerItemsGoToFulfiller && !entriesSeaportFills[index],
        },
      )

      const offerCriteriaItems = order.parameters.offer.filter(({ itemType }) =>
        isCriteriaItem(itemType),
      )

      const considerationCriteriaItems = considerationIncludingTips.filter(
        ({ itemType }) => isCriteriaItem(itemType),
      )

      if (
        offerCriteriaItems.length !== offerCriteria.length ||
        considerationCriteriaItems.length !== considerationCriteria.length
      ) {
        throw new SeaportError(
          "MISSING_CRITERIA",
          "You must supply the appropriate criterias for criteria based items",
        )
      }

      addApprovalIfNeeded(insufficientApprovals)
    },
  )

  validateCumulativeOffererBalancesAndApprovals(offeredByOrder)

  validateCumulativeFulfillerBalances({
    requiredAmounts: cumulativeFulfillerAmounts,
    receivedAmounts: cumulativeReceivedAmounts,
    fulfillerBalancesAndApprovals,
  })

  // An allowance can cover every order on its own and still fall short of the
  // batch, and then no order above reports it.
  addApprovalIfNeeded(
    getInsufficientBalanceAndApprovalAmounts({
      balancesAndApprovals: fulfillerBalancesAndApprovals,
      tokenAndIdentifierAmounts: cumulativeFulfillerAmounts,
      operator: fulfillerOperator,
    }).insufficientApprovals,
  )

  // An approval is deduped to one action per token and operator, and with
  // exactApproval that action approves `requiredApprovedAmount`. Left as the
  // first order's share it under-approves the batch and the fulfillment reverts.
  // Raise it to the batch total, never lower it: an order whose allowance
  // already covers it contributes no entry here at all, so summing the entries
  // that are present would still undercount.
  const approvalsForBatch = totalInsufficientApprovals.map(approval => {
    const cumulative =
      cumulativeFulfillerAmounts[approval.token.toLowerCase()]?.[
        String(approval.identifierOrCriteria)
      ]
    return cumulative !== undefined &&
      cumulative > approval.requiredApprovedAmount
      ? { ...approval, requiredApprovedAmount: cumulative }
      : approval
  })

  const approvalActions = getApprovalActions(
    approvalsForBatch,
    exactApproval,
    clients,
    account,
  )

  const advancedOrdersWithTips: AdvancedOrder[] = sanitizedOrdersMetadata.map(
    ({ order, unitsToFill, tips, extraData }) => {
      const { numerator, denominator } = getAdvancedOrderNumeratorDenominator(
        order,
        unitsToFill,
      )

      const considerationIncludingTips = [
        ...order.parameters.consideration,
        ...tips,
      ]

      return {
        ...order,
        parameters: {
          ...order.parameters,
          consideration: considerationIncludingTips,
          totalOriginalConsiderationItems: BigInt(
            order.parameters.consideration.length,
          ),
        },
        numerator,
        denominator,
        extraData,
      }
    },
  )

  const { offerFulfillments, considerationFulfillments } =
    generateFulfillOrdersFulfillments(sanitizedOrdersMetadata)

  const exchangeAction = {
    type: "exchange",
    transactionMethods: getTransactionMethods({
      clients,
      account,
      address: seaportAddress,
      abi: seaportAbi,
      functionName: "fulfillAvailableAdvancedOrders",
      args: [
        advancedOrdersWithTips,
        hasCriteriaItems
          ? generateCriteriaResolvers({
              orders: sanitizedOrdersMetadata.map(({ order }) => order),
              offerCriterias: sanitizedOrdersMetadata.map(
                ({ offerCriteria }) => offerCriteria,
              ),
              considerationCriterias: sanitizedOrdersMetadata.map(
                ({ considerationCriteria }) => considerationCriteria,
              ),
            })
          : [],
        offerFulfillments,
        considerationFulfillments,
        conduitKey,
        recipientAddress,
        BigInt(advancedOrdersWithTips.length),
      ],
      domain,
      overrides: withNativeValue(overrides, totalNativeAmount),
    }),
  } as const

  const actions = [...approvalActions, exchangeAction] as const

  return {
    actions,
    executeAllActions: options =>
      executeAllActions(
        actions,
        clients.publicClient,
        options,
      ) as Promise<Hash>,
    executeApprovals: options =>
      executeApprovals(actions, clients.publicClient, options),
  }
}

export function generateFulfillOrdersFulfillments(
  ordersMetadata: FulfillOrdersMetadata,
): {
  offerFulfillments: FulfillmentComponent[][]
  considerationFulfillments: FulfillmentComponent[][]
} {
  const hashAggregateKey = ({
    sourceOrDestination,
    operator = "",
    token,
    identifier,
  }: {
    sourceOrDestination: Address
    operator?: Address | ""
    token: Address
    identifier: bigint
  }) =>
    `${sourceOrDestination.toLowerCase()}-${operator.toLowerCase()}-${token.toLowerCase()}-${identifier}`

  const offerAggregatedFulfillments: Record<string, FulfillmentComponent[]> = {}

  const considerationAggregatedFulfillments: Record<
    string,
    FulfillmentComponent[]
  > = {}

  ordersMetadata.forEach(
    ({ order, offererOperator, offerCriteria }, orderIndex) => {
      const itemToCriteria = getItemToCriteriaMap(
        order.parameters.offer,
        offerCriteria,
      )

      return order.parameters.offer.forEach((item, itemIndex) => {
        const aggregateKey = `${hashAggregateKey({
          sourceOrDestination: order.parameters.offerer,
          operator: offererOperator,
          token: item.token,
          identifier:
            itemToCriteria.get(item)?.identifier ?? item.identifierOrCriteria,
          // We tack on the index to ensure that erc721s can never be aggregated and instead must be in separate arrays
        })}${isErc721Item(item.itemType) ? `-${orderIndex}-${itemIndex}` : ""}`

        offerAggregatedFulfillments[aggregateKey] = [
          ...(offerAggregatedFulfillments[aggregateKey] ?? []),
          { orderIndex: BigInt(orderIndex), itemIndex: BigInt(itemIndex) },
        ]
      })
    },
  )

  ordersMetadata.forEach(
    ({ order, considerationCriteria, tips }, orderIndex) => {
      const itemToCriteria = getItemToCriteriaMap(
        order.parameters.consideration,
        considerationCriteria,
      )
      return [...order.parameters.consideration, ...tips].forEach(
        (item, itemIndex) => {
          const aggregateKey = `${hashAggregateKey({
            sourceOrDestination: item.recipient,
            token: item.token,
            identifier:
              itemToCriteria.get(item)?.identifier ?? item.identifierOrCriteria,
            // We tack on the index to ensure that erc721s can never be aggregated and instead must be in separate arrays
          })}${isErc721Item(item.itemType) ? `-${orderIndex}-${itemIndex}` : ""}`

          considerationAggregatedFulfillments[aggregateKey] = [
            ...(considerationAggregatedFulfillments[aggregateKey] ?? []),
            { orderIndex: BigInt(orderIndex), itemIndex: BigInt(itemIndex) },
          ]
        },
      )
    },
  )

  return {
    offerFulfillments: Object.values(offerAggregatedFulfillments),
    considerationFulfillments: Object.values(
      considerationAggregatedFulfillments,
    ),
  }
}

/**
 * Maps tips to consideration items. A tip that is zero for the whole order
 * pays nobody, and Seaport rejects it with MissingItemAmount, so it is dropped
 * the way createOrder drops a fee that rounds to zero.
 */
export const mapTipsToConsiderationItems = (
  tips: readonly TipInputItem[],
): ConsiderationItem[] =>
  tips
    .map(tip => ({ ...mapInputItemToOfferItem(tip), recipient: tip.recipient }))
    .filter(({ startAmount, endAmount }) => {
      if (
        typeof startAmount !== "bigint" ||
        typeof endAmount !== "bigint" ||
        startAmount < 0n ||
        endAmount < 0n
      ) {
        throw new SeaportError(
          "INVALID_AMOUNT",
          "Tip amounts must be bigints and cannot be negative",
        )
      }
      return startAmount !== 0n || endAmount !== 0n
    })

/**
 * Rejects an order that offers the native token. Seaport cannot pull it from
 * the offerer, so filling one reverts with InvalidNativeOfferItem, and in a
 * batch that takes every other order down too. matchOrders can fill one,
 * because its caller supplies the value. A contract order can offer it.
 */
export const assertNoNativeOffer = ({
  parameters: { offer, orderType },
}: Pick<Order, "parameters">) => {
  if (
    orderType !== OrderType.CONTRACT &&
    offer.some(({ itemType }) => itemType === ItemType.NATIVE)
  ) {
    throw new SeaportError(
      "NATIVE_OFFER_UNSUPPORTED",
      "An order that offers the native token can only be filled with matchOrders or matchAdvancedOrders. Offer a wrapped token such as WETH instead.",
    )
  }
}

/**
 * Rejects criteria-based tips.
 *
 * Tips are appended to the submitted order's consideration array, but criteria
 * resolvers are generated from the order alone, so a criteria-based tip is
 * counted when validating that enough criterias were supplied and then never
 * given a resolver. Seaport rejects the unresolved item with
 * `UnresolvedConsiderationCriteria`, and if the caller happened to list the
 * tip's criteria first, the order's own criteria item resolves against the
 * tip's identifier on the way there. Refuse it here rather than spending gas
 * to find out.
 */
export function assertNoCriteriaTips(tips: ConsiderationItem[]) {
  if (tips.some(({ itemType }) => isCriteriaItem(itemType))) {
    throw new SeaportError(
      "CRITERIA_TIP_UNSUPPORTED",
      "Criteria-based tips are not supported: a tip is appended to the order's " +
        "consideration but gets no criteria resolver, so Seaport cannot resolve it. " +
        "Pass a tip with an explicit identifier instead.",
    )
  }
}

/**
 * Rejects a fill that would move more than one token from a single ERC721
 * item.
 *
 * Seaport moves exactly one token per ERC721 transfer and reverts with
 * InvalidERC721TransferAmount otherwise, so an ERC721 item of amount N can only
 * be filled one token per fill. This runs on the amounts the fill would move
 * (scaled to the units asked for, or to what is left of the order), so
 * finishing the last token of a partly filled order still goes through.
 * Without it, the fill reaches the balance checks, which report that the
 * fulfiller lacks tokens they may well hold.
 *
 * Amounts that change over time are left alone. A contract order is skipped:
 * its consideration amounts are maximums the contract may lower when it
 * generates the order.
 */
export const assertOneTokenPerErc721Transfer = ({
  order,
  orderToFill,
  tips = [],
  tipsToFill = [],
}: {
  /** The order as signed. */
  order: Order
  /** The order scaled to what this fill moves. */
  orderToFill: Order
  /** The tips as given, as consideration items. */
  tips?: ConsiderationItem[]
  /** The tips scaled to what this fill moves. */
  tipsToFill?: ConsiderationItem[]
}) => {
  if (order.parameters.orderType === OrderType.CONTRACT) return

  const signedItems = [
    ...order.parameters.offer,
    ...order.parameters.consideration,
    ...tips,
  ]
  const itemsToFill = [
    ...orderToFill.parameters.offer,
    ...orderToFill.parameters.consideration,
    ...tipsToFill,
  ]

  itemsToFill.forEach(({ itemType, startAmount, endAmount }, index) => {
    if (
      !isErc721Item(itemType) ||
      startAmount !== endAmount ||
      startAmount === 1n
    ) {
      return
    }

    const nftAmount = signedItems[index].startAmount
    const maxUnits = getMaximumSizeForOrder(order)
    const allowsPartialFills =
      order.parameters.orderType === OrderType.PARTIAL_OPEN ||
      order.parameters.orderType === OrderType.PARTIAL_RESTRICTED

    if (allowsPartialFills && maxUnits === nftAmount) {
      throw new SeaportError(
        "INVALID_UNITS",
        `Cannot fill ${startAmount} NFTs from one ERC721 item at once: Seaport moves exactly one token per ERC721 transfer. This order splits into ${maxUnits} units of one NFT each, so fill one unit per NFT: pass \`unitsToFill: 1n\`.`,
      )
    }

    throw new SeaportError(
      "INVALID_UNITS",
      `This order cannot be filled through fulfillOrder or fulfillOrders: an ERC721 item asks for ${nftAmount} NFTs and Seaport moves exactly one token per ERC721 transfer, ${allowsPartialFills ? `but the order's amounts (fees included) only divide into ${maxUnits} unit(s), so no fill can move one NFT at a time` : `but the order does not allow partial fills, so it can only be filled whole, which moves all ${nftAmount} NFTs in one ERC721 transfer`}.`,
    )
  })
}

/**
 * Rejects a requested fill of zero or fewer units.
 *
 * Leaving `unitsToFill` out fills whatever is left of the order, and the fill
 * paths tell the two apart by whether it is truthy. A zero written as a number
 * or a bigint is falsy, so it was read as "not set" and filled the whole
 * order, while the same zero as a string reached the "must be greater than 0"
 * check in mapOrderAmountsFromUnitsToFill. Settle it before any of that runs.
 */
export const assertUnitsToFillIsPositive = (unitsToFill?: bigint) => {
  // An untyped caller can pass a number or a string, which only fails later
  // with a TypeError from mixing it with a bigint. Zero and below keep the
  // more specific message whatever their type.
  if (
    unitsToFill != null &&
    typeof unitsToFill !== "bigint" &&
    !(unitsToFill <= 0n)
  ) {
    throw new SeaportError("INVALID_UNITS", "Units to fill must be a bigint")
  }
  if (unitsToFill != null && unitsToFill <= 0n) {
    throw new SeaportError(
      "INVALID_UNITS",
      "Units to fill must be greater than 0",
    )
  }
}

/**
 * Caps a requested fill at what is left of a partially filled order.
 *
 * Seaport does this itself: asking for 8 of 10 units when only 4 remain
 * transfers 4 and closes the order. Deriving amounts from the raw request
 * instead describes a fill that will never happen -- the offer side is sized
 * for units the offerer no longer holds, so the balance check rejects an order
 * the contract would have settled.
 *
 * Only applies once an order is partially filled. A request larger than the
 * order was ever divisible into is a different thing entirely, and
 * getAdvancedOrderNumeratorDenominator still rejects it.
 */
export const clampUnitsToRemaining = (
  unitsToFill: bigint,
  { totalFilled, totalSize }: Pick<OrderStatus, "totalFilled" | "totalSize">,
): bigint => {
  if (totalFilled === 0n) {
    return unitsToFill
  }

  const remaining = totalSize - totalFilled

  return unitsToFill > remaining ? remaining : unitsToFill
}

/**
 * Whether Seaport fills each entry of a `fulfillAvailableAdvancedOrders` batch,
 * for an order passed more than once.
 *
 * Seaport sizes every entry against the order's status before the batch, then
 * skips an entry that would take the order past whole rather than shrinking it
 * to fit. So the same listing passed twice transfers once, while two entries for
 * separate units of a partially fillable order (a collection offer filled with a
 * different NFT for each unit) both transfer when both fit in what is left.
 */
export const getEntriesSeaportFills = (
  entries: {
    orderHash: Hex
    unitsToFill?: bigint
    orderStatus: Pick<OrderStatus, "totalFilled" | "totalSize">
  }[],
): boolean[] => {
  const filledInBatch = new Map<string, bigint>()

  return entries.map(
    ({ orderHash, unitsToFill, orderStatus: { totalFilled, totalSize } }) => {
      const filled = filledInBatch.get(orderHash) ?? totalFilled
      const units = unitsToFill ? unitsToFill : totalSize - totalFilled

      if (filled + units > totalSize) {
        return false
      }

      filledInBatch.set(orderHash, filled + units)
      return true
    },
  )
}

export const getAdvancedOrderNumeratorDenominator = (
  order: Pick<Order, "parameters">,
  unitsToFill?: bigint,
) => {
  // Used for advanced order cases
  const maxUnits = getMaximumSizeForOrder(order)

  // Reduce the numerator/denominator as optimization
  let numerator = 1n
  let denominator = 1n
  if (unitsToFill) {
    // maxUnits is the greatest common divisor of every item amount, i.e. the
    // number of units the order can be split into while keeping every fill
    // exact. When item amounts (e.g. once fees are added) share no common
    // divisor, maxUnits collapses to 1 and the order is effectively
    // non-partially-fillable. Requesting more units than that would produce a
    // numerator/denominator greater than 1 (an over-fill), which reverts
    // on-chain with an opaque error, so surface a clear error here instead.
    if (unitsToFill > maxUnits) {
      throw new SeaportError(
        "INVALID_UNITS",
        `Cannot fill ${unitsToFill} units: this order is only divisible into ${maxUnits} unit(s). ` +
          "This usually means the item amounts (including fees) share no common divisor, " +
          "making the order effectively non-partially-fillable.",
      )
    }

    // Seaport reverts any fill short of the whole order on a FULL order type
    // (OrderValidator._doesNotSupportPartialFills) with
    // PartialFillsNotEnabledForOrder, even inside fulfillAvailableAdvancedOrders,
    // so surface that here instead of building a transaction that reverts.
    if (
      unitsToFill < maxUnits &&
      (order.parameters.orderType === OrderType.FULL_OPEN ||
        order.parameters.orderType === OrderType.FULL_RESTRICTED)
    ) {
      throw new SeaportError(
        "INVALID_UNITS",
        `Cannot fill ${unitsToFill} of ${maxUnits} units: this order does not allow partial fills, so it can only be filled whole.`,
      )
    }

    const unitsGcd = gcd(unitsToFill, maxUnits)
    numerator = unitsToFill / unitsGcd
    denominator = maxUnits / unitsGcd
  }

  return { numerator, denominator }
}

export const scaleOrderStatusToMaxUnits = (
  order: OrderWithCounter,
  orderStatus: OrderStatus,
) => {
  const maxUnits = getMaximumSizeForOrder(order)
  if (orderStatus.totalSize === 0n) {
    // Seaport returns 0 for totalSize if the order has not been fulfilled before.
    orderStatus.totalSize = maxUnits
  } else {
    // Scale the total filled and total size to the max units,
    // so we can properly calculate the units to fill.
    orderStatus.totalFilled =
      (orderStatus.totalFilled * maxUnits) / orderStatus.totalSize
    orderStatus.totalSize = maxUnits
  }
  return orderStatus
}
