import {
  type Address,
  type Hex,
  isAddress,
  isHex,
  maxUint256,
  size,
} from "viem"
import { SeaportError } from "../errors"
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

// API responses are untrusted input: a value that only looks numeric (an
// empty string, a float, a JSON number past 2^53) would otherwise be coerced
// into a different order than the one the API sent, and the library's own
// balance, approval and value checks would run on it.
/** A short description of a bad value for an error message; never throws. */
const describe = (value: unknown): string => {
  if (typeof value === "bigint") return `${value}n`
  if (value === null || typeof value !== "object") {
    return String(JSON.stringify(value) ?? value)
  }
  return Array.isArray(value) ? "an array" : "an object"
}

const invalid = (field: string, value: unknown): never => {
  throw new SeaportError(
    "INVALID_ORDER_JSON",
    `Order JSON has an invalid ${field}: ${describe(value)}`,
  )
}

/** The value as a plain object, or an INVALID_ORDER_JSON error. */
const asObject = <T>(value: unknown, field: string): T =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as T)
    : invalid(field, value)

/** The value as an array of objects, or an INVALID_ORDER_JSON error. */
const asObjectArray = <T>(value: unknown, field: string): T[] =>
  Array.isArray(value)
    ? value.map((item, i) => asObject<T>(item, `${field}[${i}]`))
    : invalid(field, value)

const parseUint = (value: unknown, field: string): bigint => {
  if (typeof value === "bigint") {
    return value >= 0n && value <= maxUint256 ? value : invalid(field, value)
  }
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0
      ? BigInt(value)
      : invalid(field, value)
  }
  if (typeof value !== "string" || !/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) {
    return invalid(field, value)
  }
  const parsed = BigInt(value)
  return parsed <= maxUint256 ? parsed : invalid(field, value)
}

const parseEnum = (value: unknown, field: string, max: number): number => {
  const parsed = parseUint(value, field)
  return parsed <= BigInt(max) ? Number(parsed) : invalid(field, value)
}

// Strict, as viem encodes an address: lower case or a valid EIP-55 checksum.
// A mixed-case address with a bad checksum, or one in upper case, would pass a
// loose check here and then fail with InvalidAddressError at getOrderHash.
const parseAddress = (value: unknown, field: string): Address =>
  typeof value === "string" && isAddress(value) ? value : invalid(field, value)

const parseHex = (value: unknown, field: string, bytes?: number): Hex =>
  typeof value === "string" &&
  isHex(value, { strict: true }) &&
  // Whole bytes only: size() rounds an odd digit count up, so a 63-digit
  // value would otherwise pass as 32 bytes.
  value.length % 2 === 0 &&
  (bytes === undefined || size(value) === bytes)
    ? value
    : invalid(field, value)

const offerItemToJson = (item: OfferItem): OfferItemJson => ({
  itemType: item.itemType,
  token: item.token,
  identifierOrCriteria: item.identifierOrCriteria.toString(),
  startAmount: item.startAmount.toString(),
  endAmount: item.endAmount.toString(),
})

const offerItemFromJson = (item: OfferItemJsonInput): OfferItem => ({
  itemType: parseEnum(item.itemType, "itemType", 5),
  token: parseAddress(item.token, "token"),
  identifierOrCriteria: parseUint(
    item.identifierOrCriteria,
    "identifierOrCriteria",
  ),
  startAmount: parseUint(item.startAmount, "startAmount"),
  endAmount: parseUint(item.endAmount, "endAmount"),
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
 * form seaport-js takes. Numbers may be JSON numbers (safe integers only),
 * decimal or 0x-prefixed hex strings, or bigints. Only the order's own fields
 * are read; anything else on the object is left behind. A malformed value or
 * shape throws `SeaportError("INVALID_ORDER_JSON")` rather than being coerced.
 */
export const orderComponentsFromJson = (
  input: OrderComponentsJsonInput,
): OrderComponents => {
  const parameters = asObject<OrderComponentsJsonInput>(input, "parameters")
  return {
    offerer: parseAddress(parameters.offerer, "offerer"),
    zone: parseAddress(parameters.zone, "zone"),
    offer: asObjectArray<OfferItemJsonInput>(parameters.offer, "offer").map(
      offerItemFromJson,
    ),
    consideration: asObjectArray<ConsiderationItemJsonInput>(
      parameters.consideration,
      "consideration",
    ).map(
      (item): ConsiderationItem => ({
        ...offerItemFromJson(item),
        recipient: parseAddress(item.recipient, "recipient"),
      }),
    ),
    orderType: parseEnum(parameters.orderType, "orderType", 4),
    startTime: parseUint(parameters.startTime, "startTime"),
    endTime: parseUint(parameters.endTime, "endTime"),
    zoneHash: parseHex(parameters.zoneHash, "zoneHash", 32),
    salt: parseUint(parameters.salt, "salt"),
    conduitKey: parseHex(parameters.conduitKey, "conduitKey", 32),
    totalOriginalConsiderationItems: parseUint(
      parameters.totalOriginalConsiderationItems,
      "totalOriginalConsiderationItems",
    ),
    counter: parseUint(parameters.counter, "counter"),
  }
}

/** Converts an order to JSON values; see {@link orderComponentsToJson}. */
export const orderToJson = ({
  parameters,
  signature,
}: OrderWithCounter): OrderWithCounterJson => ({
  parameters: orderComponentsToJson(parameters),
  signature,
})

/** Converts an order from JSON values; see {@link orderComponentsFromJson}. */
export const orderFromJson = (
  input: OrderWithCounterJsonInput,
): OrderWithCounter => {
  const { parameters, signature } = asObject<OrderWithCounterJsonInput>(
    input,
    "order",
  )
  return {
    parameters: orderComponentsFromJson(parameters),
    signature: parseHex(signature, "signature"),
  }
}
