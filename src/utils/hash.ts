import { type Hex, hashStruct } from "viem"
import { EIP_712_ORDER_TYPE } from "../constants"
import type { OrderComponents } from "../types"

/**
 * The order hash Seaport derives for these components: the EIP-712 struct
 * hash of `OrderComponents`. Computed locally, so it needs no RPC call.
 */
export const getOrderHash = (orderComponents: OrderComponents): Hex =>
  hashStruct({
    data: orderComponents,
    primaryType: "OrderComponents",
    types: EIP_712_ORDER_TYPE,
  })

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
