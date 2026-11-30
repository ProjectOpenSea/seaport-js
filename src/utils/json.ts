import type {
  ConsiderationItem,
  ConsiderationItemJson,
  ConsiderationItemJsonInput,
  OfferItem,
  OfferItemJson,
  OfferItemJsonInput,
  OrderComponents,
  OrderComponentsJson,
  OrderComponentsJsonInput,
  OrderWithCounter,
  OrderWithCounterJson,
  OrderWithCounterJsonInput,
} from "../types"

const offerItemToJson = (item: OfferItem): OfferItemJson => ({
  itemType: item.itemType,
  token: item.token,
  identifierOrCriteria: item.identifierOrCriteria.toString(),
  startAmount: item.startAmount.toString(),
  endAmount: item.endAmount.toString(),
})

const offerItemFromJson = (item: OfferItemJsonInput): OfferItem => ({
  itemType: Number(item.itemType),
  token: item.token,
  identifierOrCriteria: BigInt(item.identifierOrCriteria),
  startAmount: BigInt(item.startAmount),
  endAmount: BigInt(item.endAmount),
})

/**
 * Converts order components to plain JSON values: every number becomes a
 * decimal string, so the result can go through `JSON.stringify` (which rejects
 * bigint) and be posted to an API.
 */
export const orderComponentsToJson = (
  parameters: OrderComponents,
): OrderComponentsJson => ({
  offerer: parameters.offerer,
  zone: parameters.zone,
  offer: parameters.offer.map(offerItemToJson),
  consideration: parameters.consideration.map(
    (item): ConsiderationItemJson => ({
      ...offerItemToJson(item),
      recipient: item.recipient,
    }),
  ),
  orderType: parameters.orderType,
  startTime: parameters.startTime.toString(),
  endTime: parameters.endTime.toString(),
  zoneHash: parameters.zoneHash,
  salt: parameters.salt.toString(),
  conduitKey: parameters.conduitKey,
  totalOriginalConsiderationItems:
    parameters.totalOriginalConsiderationItems.toString(),
  counter: parameters.counter.toString(),
})

/**
 * Converts order components from JSON, as an API returns them, to the bigint
 * form seaport-js takes. Numbers may be JSON numbers or decimal or 0x-prefixed
 * hex strings. Only the order's own fields are read; anything else on the
 * object is left behind.
 */
export const orderComponentsFromJson = (
  parameters: OrderComponentsJsonInput,
): OrderComponents => ({
  offerer: parameters.offerer,
  zone: parameters.zone,
  offer: parameters.offer.map(offerItemFromJson),
  consideration: parameters.consideration.map(
    (item: ConsiderationItemJsonInput): ConsiderationItem => ({
      ...offerItemFromJson(item),
      recipient: item.recipient,
    }),
  ),
  orderType: Number(parameters.orderType),
  startTime: BigInt(parameters.startTime),
  endTime: BigInt(parameters.endTime),
  zoneHash: parameters.zoneHash,
  salt: BigInt(parameters.salt),
  conduitKey: parameters.conduitKey,
  totalOriginalConsiderationItems: BigInt(
    parameters.totalOriginalConsiderationItems,
  ),
  counter: BigInt(parameters.counter),
})

/** Converts an order to JSON values; see {@link orderComponentsToJson}. */
export const orderToJson = ({
  parameters,
  signature,
}: OrderWithCounter): OrderWithCounterJson => ({
  parameters: orderComponentsToJson(parameters),
  signature,
})

/** Converts an order from JSON values; see {@link orderComponentsFromJson}. */
export const orderFromJson = ({
  parameters,
  signature,
}: OrderWithCounterJsonInput): OrderWithCounter => ({
  parameters: orderComponentsFromJson(parameters),
  signature,
})
