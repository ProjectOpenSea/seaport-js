import type {
  ConsiderationItem,
  ConsiderationItemJson,
  OfferItem,
  OfferItemJson,
  OrderWithCounter,
  OrderWithCounterJson,
} from "../types"

const offerItemToJson = (item: OfferItem): OfferItemJson => ({
  ...item,
  identifierOrCriteria: item.identifierOrCriteria.toString(),
  startAmount: item.startAmount.toString(),
  endAmount: item.endAmount.toString(),
})

const offerItemFromJson = (item: OfferItemJson): OfferItem => ({
  ...item,
  itemType: Number(item.itemType),
  identifierOrCriteria: BigInt(item.identifierOrCriteria),
  startAmount: BigInt(item.startAmount),
  endAmount: BigInt(item.endAmount),
})

/**
 * Converts an order to plain JSON values: every number becomes a decimal
 * string, so the result can go through `JSON.stringify` (which rejects bigint)
 * and be posted to an API.
 */
export const orderToJson = ({
  parameters,
  signature,
}: OrderWithCounter): OrderWithCounterJson => ({
  parameters: {
    ...parameters,
    offer: parameters.offer.map(offerItemToJson),
    consideration: parameters.consideration.map(
      (item): ConsiderationItemJson => ({
        ...offerItemToJson(item),
        recipient: item.recipient,
      }),
    ),
    startTime: parameters.startTime.toString(),
    endTime: parameters.endTime.toString(),
    salt: parameters.salt.toString(),
    totalOriginalConsiderationItems:
      parameters.totalOriginalConsiderationItems.toString(),
    counter: parameters.counter.toString(),
  },
  signature,
})

/**
 * Converts an order from its JSON form, as an API returns it, to the bigint
 * form seaport-js takes. Numbers may be decimal or 0x-prefixed hex strings, or
 * JSON numbers.
 */
export const orderFromJson = ({
  parameters,
  signature,
}: OrderWithCounterJson): OrderWithCounter => ({
  parameters: {
    ...parameters,
    orderType: Number(parameters.orderType),
    offer: parameters.offer.map(offerItemFromJson),
    consideration: parameters.consideration.map(
      (item): ConsiderationItem => ({
        ...offerItemFromJson(item),
        recipient: item.recipient,
      }),
    ),
    startTime: BigInt(parameters.startTime),
    endTime: BigInt(parameters.endTime),
    salt: BigInt(parameters.salt),
    totalOriginalConsiderationItems: BigInt(
      parameters.totalOriginalConsiderationItems,
    ),
    counter: BigInt(parameters.counter),
  },
  signature,
})
