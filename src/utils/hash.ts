import {
  type AbiParameter,
  concat,
  encodeAbiParameters,
  type Hex,
  keccak256,
  stringToHex,
} from "viem"
import type { ConsiderationItem, OfferItem, OrderComponents } from "../types"

// EIP_712_ORDER_TYPE's encoded types. EIP-712 appends a struct's referenced
// types sorted by name. test/utils/hash.spec.ts checks these against viem's
// hashStruct over EIP_712_ORDER_TYPE.
const ORDER_COMPONENTS =
  "OrderComponents(address offerer,address zone,OfferItem[] offer,ConsiderationItem[] consideration,uint8 orderType,uint256 startTime,uint256 endTime,bytes32 zoneHash,uint256 salt,bytes32 conduitKey,uint256 counter)"
const CONSIDERATION_ITEM =
  "ConsiderationItem(uint8 itemType,address token,uint256 identifierOrCriteria,uint256 startAmount,uint256 endAmount,address recipient)"
const OFFER_ITEM =
  "OfferItem(uint8 itemType,address token,uint256 identifierOrCriteria,uint256 startAmount,uint256 endAmount)"

const OFFER_ITEM_TYPEHASH = keccak256(stringToHex(OFFER_ITEM))
const CONSIDERATION_ITEM_TYPEHASH = keccak256(stringToHex(CONSIDERATION_ITEM))
const ORDER_COMPONENTS_TYPEHASH = keccak256(
  stringToHex(`${ORDER_COMPONENTS}${CONSIDERATION_ITEM}${OFFER_ITEM}`),
)

const params = (...types: string[]): AbiParameter[] =>
  types.map(type => ({ type }))
const OFFER_ITEM_PARAMS = params(
  "bytes32",
  "uint8",
  "address",
  "uint256",
  "uint256",
  "uint256",
)
const CONSIDERATION_ITEM_PARAMS = params(
  ...OFFER_ITEM_PARAMS.map(p => p.type),
  "address",
)
const ORDER_COMPONENTS_PARAMS = params(
  "bytes32",
  "address",
  "address",
  "bytes32",
  "bytes32",
  "uint8",
  "uint256",
  "uint256",
  "bytes32",
  "uint256",
  "bytes32",
  "uint256",
)

const hashOfferItem = (item: OfferItem) =>
  keccak256(
    encodeAbiParameters(OFFER_ITEM_PARAMS, [
      OFFER_ITEM_TYPEHASH,
      item.itemType,
      item.token,
      item.identifierOrCriteria,
      item.startAmount,
      item.endAmount,
    ]),
  )

const hashConsiderationItem = (item: ConsiderationItem) =>
  keccak256(
    encodeAbiParameters(CONSIDERATION_ITEM_PARAMS, [
      CONSIDERATION_ITEM_TYPEHASH,
      item.itemType,
      item.token,
      item.identifierOrCriteria,
      item.startAmount,
      item.endAmount,
      item.recipient,
    ]),
  )

/**
 * The order hash Seaport derives for these components: the EIP-712 struct
 * hash of `OrderComponents`. Computed locally, so it needs no RPC call.
 *
 * The same value as viem's `hashStruct` over `EIP_712_ORDER_TYPE`, built from
 * viem's ABI encoder with the type hashes computed once: `hashStruct` derives
 * and hashes every type string again on each call, which is about half the
 * cost of hashing an order.
 */
export const getOrderHash = (orderComponents: OrderComponents): Hex =>
  keccak256(
    encodeAbiParameters(ORDER_COMPONENTS_PARAMS, [
      ORDER_COMPONENTS_TYPEHASH,
      orderComponents.offerer,
      orderComponents.zone,
      keccak256(concat(orderComponents.offer.map(hashOfferItem))),
      keccak256(
        concat(orderComponents.consideration.map(hashConsiderationItem)),
      ),
      orderComponents.orderType,
      orderComponents.startTime,
      orderComponents.endTime,
      orderComponents.zoneHash,
      orderComponents.salt,
      orderComponents.conduitKey,
      orderComponents.counter,
    ]),
  )

const bulkOrderTypeHashes: Hex[] = []

/**
 * The struct hash of the `BulkOrder` of `height` whose tree has `root`:
 * `keccak256(typeHash ‖ root)`. viem's `hashStruct` of the `BulkOrder` gets
 * the same value by re-encoding and re-hashing every order in the tree.
 */
export const getBulkOrderHash = (height: number, root: Hex): Hex => {
  // The referenced types sort by name, so OrderComponents comes last here.
  bulkOrderTypeHashes[height] ??= keccak256(
    stringToHex(
      `BulkOrder(OrderComponents${"[2]".repeat(height)} tree)${CONSIDERATION_ITEM}${OFFER_ITEM}${ORDER_COMPONENTS}`,
    ),
  )
  return keccak256(concat([bulkOrderTypeHashes[height], root]))
}

/**
 * The EIP-712 digest, `keccak256(0x1901 ‖ domainSeparator ‖ structHash)`, as
 * viem's `hashTypedData` builds it, from an already computed struct hash.
 */
export const getTypedDataDigest = (
  domainSeparator: Hex,
  structHash: Hex,
): Hex => keccak256(concat(["0x1901", domainSeparator, structHash]))

/**
 * The order components with only the fields `EIP_712_ORDER_TYPE` declares.
 * viem passes a typed-data message to JSON-RPC wallets as given, so anything
 * else on the object (`totalOriginalConsiderationItems`, which Seaport does not
 * sign, or extra keys from an API response read with `orderFromJson`) would
 * reach the wallet as an untyped field. ethers dropped them.
 */
export const toTypedOrderComponents = ({
  offerer,
  zone,
  offer,
  consideration,
  orderType,
  startTime,
  endTime,
  zoneHash,
  salt,
  conduitKey,
  counter,
}: OrderComponents): TypedOrderComponents => ({
  offerer,
  zone,
  offer: offer.map(
    ({ itemType, token, identifierOrCriteria, startAmount, endAmount }) => ({
      itemType,
      token,
      identifierOrCriteria,
      startAmount,
      endAmount,
    }),
  ),
  consideration: consideration.map(
    ({
      itemType,
      token,
      identifierOrCriteria,
      startAmount,
      endAmount,
      recipient,
    }) => ({
      itemType,
      token,
      identifierOrCriteria,
      startAmount,
      endAmount,
      recipient,
    }),
  ),
  orderType,
  startTime,
  endTime,
  zoneHash,
  salt,
  conduitKey,
  counter,
})

/** `OrderComponents` as the EIP-712 type declares it. */
export type TypedOrderComponents = Omit<
  OrderComponents,
  "totalOriginalConsiderationItems"
>
