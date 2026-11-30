import { getBulkOrderTypes } from "../../constants"
import type { OrderComponents } from "../../types"
import { getDefaultValue } from "./defaults"
import { Eip712MerkleTree } from "./Eip712MerkleTree"
import { fillArray } from "./utils"

export function getBulkOrderTreeHeight(length: number): number {
  return Math.max(Math.ceil(Math.log2(length)), 1)
}

export function getBulkOrderTree(
  orderComponents: readonly OrderComponents[],
  startIndex = 0,
  height = getBulkOrderTreeHeight(orderComponents.length + startIndex),
) {
  const types = getBulkOrderTypes(height)
  let elements = [...orderComponents]

  if (startIndex > 0) {
    elements = [
      ...fillArray(
        [] as OrderComponents[],
        startIndex,
        getDefaultValue(types, "OrderComponents"),
      ),
      ...orderComponents,
    ]
  }

  return new Eip712MerkleTree<OrderComponents>(
    types,
    "BulkOrder",
    "OrderComponents",
    elements,
    height,
  )
}
