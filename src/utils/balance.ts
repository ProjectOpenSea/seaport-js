import { type Address, isAddressEqual } from "viem"
import { erc20Abi, erc721Abi, erc1155Abi } from "../abi/erc"
import { ItemType } from "../constants"
import type { InputCriteria, Item, SeaportConfig } from "../types"
import { isErc20Item, isErc721Item, isErc1155Item } from "./item"
import { type Reads, unwrap, withReads } from "./reads"

/**
 * Queues the read of `owner`'s balance of `item` on `reads`, synchronously, so
 * it goes out with the rest of the batch on the next `reads.flush()`.
 */
export const queueBalanceOf = (
  owner: Address,
  item: Item,
  reads: Reads,
  criteria?: InputCriteria,
): Promise<bigint> => {
  const ownsToken = (tokenId: bigint) =>
    reads
      .contract({
        address: item.token,
        abi: erc721Abi,
        functionName: "ownerOf",
        args: [tokenId],
      })
      .then(read => (isAddressEqual(unwrap(read), owner) ? 1n : 0n))

  if (isErc721Item(item.itemType)) {
    if (item.itemType === ItemType.ERC721_WITH_CRITERIA) {
      return criteria
        ? ownsToken(criteria.identifier)
        : reads
            .contract({
              address: item.token,
              abi: erc721Abi,
              functionName: "balanceOf",
              args: [owner],
            })
            .then(unwrap)
    }

    return ownsToken(item.identifierOrCriteria)
  }

  if (isErc1155Item(item.itemType)) {
    if (item.itemType === ItemType.ERC1155_WITH_CRITERIA && !criteria) {
      // We don't have a good way to determine the balance of an erc1155 criteria item unless explicit
      // identifiers are provided, so just assume the offerer has sufficient balance
      return Promise.resolve(
        // biome-ignore lint/complexity/useMathMinMax: Math.max does not take bigint
        item.startAmount > item.endAmount ? item.startAmount : item.endAmount,
      )
    }

    return reads
      .contract({
        address: item.token,
        abi: erc1155Abi,
        functionName: "balanceOf",
        args: [owner, criteria?.identifier ?? item.identifierOrCriteria],
      })
      .then(unwrap)
  }

  if (isErc20Item(item.itemType)) {
    return reads
      .contract({
        address: item.token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [owner],
      })
      .then(unwrap)
  }

  return reads.balance(owner).then(unwrap)
}

/** Reads `owner`'s balance of `item`. */
export const balanceOf = (
  owner: Address,
  item: Item,
  publicClient: SeaportConfig["publicClient"],
  criteria?: InputCriteria,
): Promise<bigint> =>
  withReads(publicClient, reads => queueBalanceOf(owner, item, reads, criteria))
