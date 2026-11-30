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
 * viem passes a typed-data message to JSON-RPC wallets as given, so without
 * this `totalOriginalConsiderationItems` (which Seaport does not sign) would
 * reach the wallet as an untyped field. ethers dropped it.
 */
export const toTypedOrderComponents = (
  orderComponents: OrderComponents,
): OrderComponents => {
  const { totalOriginalConsiderationItems: _, ...typed } = orderComponents
  return {
    ...typed,
    offer: typed.offer.map(
      ({ itemType, token, identifierOrCriteria, startAmount, endAmount }) => ({
        itemType,
        token,
        identifierOrCriteria,
        startAmount,
        endAmount,
      }),
    ),
    consideration: typed.consideration.map(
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
  } as OrderComponents
}
