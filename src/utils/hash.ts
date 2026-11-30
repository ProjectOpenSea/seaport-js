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
